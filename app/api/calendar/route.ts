import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { readOsBlock, writeOsBlock } from '@/app/lib/osBlocks';
import { melbNowDate } from '@/app/lib/melbTime';
import { setChecked } from '@/app/lib/checkedState';

// Google Calendar → Calendar widget + Daily To Do.
//
// POST (Apps Script, apps-script/CalendarToTasks.js, Bearer CRON_SECRET):
//   { events: CalEvent[], dryRun?: boolean } — Jonathan's own calendars, ~3 months back to a year ahead.
//   1. Stores the events in the `calendar_feed` OS block for the widget (month / year views).
//   2. Every event in the next TASK_DAYS days becomes a task on its day (via /api/add-task, which sorts it into a heading the
//      same way as a typed task), with time · place as a one-line subtask.
//   3. Remembers eventKey → task blockId. An event that moves day has its old task deleted and
//      a new one added; an event cancelled before it happens has its task deleted. A task you
//      delete yourself is never re-added (the key stays remembered).
// GET (dashboard, session): { events, lastSync } for the widget.

export const maxDuration = 60;

type CalEvent = {
  id: string;          // Google event id (shared by every occurrence of a recurring event)
  title: string;
  date: string;        // YYYY-MM-DD (Melbourne) the event starts on
  start?: string;      // HH:mm, absent for all-day events
  end?: string;        // HH:mm
  allDay?: boolean;
  location?: string;
  calendar?: string;
  taskId?: string;     // GET only: the Daily To Do task this event created (if any)
  holiday?: boolean;   // public holiday / special day — shown in the widget, never its own To Do task
  prep?: boolean;      // special day (Mother's Day, Father's Day, AFL Grand Final): "plan specials" task PREP_DAYS before
};
type Linked = { blockId: string; date: string; title: string; calendar?: string; done?: boolean };
type FeedState = { events: CalEvent[]; lastSync?: string; tasks?: Record<string, Linked> };

const TASK_DAYS = 14;          // only events this close get a Daily To Do task
const MAX_EVENTS = 900;
const MAX_BYTES = 170_000;     // OS block holds ~190 KB (100 chunks × 1900 chars)
const SUMMARY_MAX = 70;
const PREP_DAYS = 14;          // "Plan specials for Mother's Day" lands this many days before the day
const DONE_AFTER_MIN = 30;     // an event's task is ticked off this long after the event ends (keep in step with CalendarCard)

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const keyOf = (e: CalEvent) => `${e.id}|${e.date}`;

// "9:30am" from "09:30"
function clock(hhmm?: string): string {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + pad(m) : ''}${h < 12 ? 'am' : 'pm'}`;
}

const prepTitle = (e: CalEvent) => `Plan specials for ${e.title}`;

function summaryLine(e: CalEvent): string {
  const when = e.allDay || !e.start ? 'All day' : `${clock(e.start)}${e.end ? '–' + clock(e.end) : ''}`;
  const where = (e.location || '').split(',')[0].trim();
  const s = [when, where].filter(Boolean).join(' · ').replace(/\s+/g, ' ');
  return s.length > SUMMARY_MAX ? s.slice(0, SUMMARY_MAX - 1).trimEnd() + '…' : s;
}

function clean(raw: unknown): CalEvent | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e = raw as any;
  if (!e || typeof e.id !== 'string' || typeof e.title !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) return null;
  const title = e.title.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!title) return null;
  const hm = (v: unknown) => (typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v) ? v : undefined);
  return {
    id: e.id.slice(0, 200), title, date: e.date,
    start: e.allDay ? undefined : hm(e.start), end: e.allDay ? undefined : hm(e.end),
    allDay: Boolean(e.allDay) || !hm(e.start),
    location: typeof e.location === 'string' ? e.location.trim().slice(0, 120) || undefined : undefined,
    holiday: e.holiday === true || e.id.startsWith('hol:') || e.id.startsWith('special:') || undefined,
    prep: e.prep === true || undefined,
    calendar: typeof e.calendar === 'string' ? e.calendar.slice(0, 60) : undefined,
  };
}

const byTime = (a: CalEvent, b: CalEvent) =>
  a.date.localeCompare(b.date) || (a.allDay === b.allDay ? (a.start || '').localeCompare(b.start || '') : a.allDay ? -1 : 1);

export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const state = await readOsBlock<FeedState>('calendar_feed');
  const today = ymd(melbNowDate());
  const tasks = state?.tasks || {};
  const events = (state?.events || []).sort(byTime).map(e => {
    const l = tasks[keyOf(e)];
    return l ? { ...e, taskId: l.blockId } : e;
  });
  return NextResponse.json({ events, lastSync: state?.lastSync || null, today });
}

export async function POST(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  let body: { events?: unknown[]; failedCalendars?: unknown[]; dryRun?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }); }
  if (!Array.isArray(body.events)) return NextResponse.json({ error: 'events[] required' }, { status: 400 });

  const now = melbNowDate();
  const today = ymd(now);
  const lastTaskDay = ymd(new Date(now.getTime() + (TASK_DAYS - 1) * 86_400_000));
  const state = (await readOsBlock<FeedState>('calendar_feed')) || { events: [] };
  // A shared calendar whose link couldn't be read this run: keep its last-known events and
  // tasks as they are, so a network hiccup never deletes (and later re-adds) its tasks.
  const failed = new Set((body.failedCalendars || []).filter((c): c is string => typeof c === 'string'));
  const events = [
    ...body.events.map(clean).filter((e): e is CalEvent => !!e && !failed.has(e.calendar || '')),
    ...(state.events || []).filter(e => failed.has(e.calendar || '')),
  ].sort(byTime);
  // Keep the feed inside the OS block: trim the oldest past events first, then the furthest future.
  while (events.length > MAX_EVENTS || JSON.stringify(events).length > MAX_BYTES) {
    if (events.length && events[0].date < today) events.shift(); else events.pop();
  }
  const linked: Record<string, Linked> = { ...(state.tasks || {}) };

  const current = new Set(events.map(keyOf));
  // Special days → a "plan specials" task two weeks out (key "prep:<event key>", dated PREP_DAYS before).
  const minusDays = (d: string, n: number) => ymd(new Date(Date.parse(d + 'T00:00:00Z') - n * 86_400_000));
  const prep = events.filter(e => e.prep).map(e => ({ e, key: `prep:${keyOf(e)}`, date: minusDays(e.date, PREP_DAYS) }));
  for (const p of prep) current.add(p.key);
  const prepToAdd = prep.filter(p => p.date >= today && p.date <= lastTaskDay && !linked[p.key]);
  const toAdd = events.filter(e => !e.holiday && e.date >= today && e.date <= lastTaskDay && !linked[keyOf(e)]);
  // Linked tasks whose event has moved day or been cancelled — only for days not yet passed
  // (past "once" tasks clear themselves; deleting them would just be noise).
  const toRemove = Object.entries(linked).filter(([k, l]) => !current.has(k) && l.date >= today && !failed.has(l.calendar || ''));

  if (body.dryRun) {
    return NextResponse.json({
      dryRun: true, events: events.length,
      wouldAdd: [...toAdd.map(e => ({ date: e.date, text: e.title, subtask: summaryLine(e) })),
        ...prepToAdd.map(p => ({ date: p.date, text: prepTitle(p.e), subtask: `2 weeks until ${p.e.title}` }))],
      wouldRemove: toRemove.map(([, l]) => ({ date: l.date, text: l.title })),
    });
  }

  const origin = req.nextUrl.origin;
  const headers = { 'content-type': 'application/json', cookie: `gdt_session=${process.env.SESSION_TOKEN}` };
  const added: { date: string; text: string }[] = [];
  const removed: { date: string; text: string }[] = [];
  const errors: string[] = [];

  for (const [k, l] of toRemove) {
    const r = await fetch(`${origin}/api/delete-task`, { method: 'DELETE', headers, body: JSON.stringify({ blockId: l.blockId }) }).catch(() => null);
    // 404-ish failures mean the task is already gone (ticked off and cleared, or deleted by hand).
    if (r && (r.ok || r.status === 404)) { delete linked[k]; removed.push({ date: l.date, text: l.title }); }
    else if (r && r.status >= 400 && r.status < 500) delete linked[k];
    else errors.push(`${l.title}: old task not removed (${r?.status ?? 'network'})`);
  }

  for (const e of toAdd) {
    const r = await fetch(`${origin}/api/add-task`, {
      method: 'POST', headers,
      // No category: add-task sorts it like a typed task (supplier name → ORDER, else classified).
      body: JSON.stringify({ date: e.date, text: e.title, recurrence: 'once',
        context: `Calendar${e.calendar ? ` (${e.calendar})` : ''}: ${summaryLine(e)}${e.location ? `\n${e.location}` : ''}` }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok || !j.success || !j.blockId) { errors.push(`${e.title}: ${j.error || r?.status || 'network'}`); continue; }
    linked[keyOf(e)] = { blockId: j.blockId, date: e.date, title: e.title, calendar: e.calendar };
    added.push({ date: e.date, text: e.title });
    const s = await fetch(`${origin}/api/add-project-action`, { method: 'POST', headers,
      body: JSON.stringify({ projectId: j.blockId, text: summaryLine(e) }) }).catch(() => null);
    if (!s?.ok) errors.push(`${e.title}: time subtask not added (${s?.status ?? 'network'})`);
  }

  // Events that are over (30 min after they end; all-day once the day has passed) get their
  // task ticked off — they're not tickable by hand. Recorded so it's only written once.
  const nowStamp = (() => { const d = new Date(now.getTime() - DONE_AFTER_MIN * 60_000); return `${ymd(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; })();
  const byKey = new Map(events.map(e => [keyOf(e), e]));
  const finished: Record<string, string[]> = {};
  for (const [k, l] of Object.entries(linked)) {
    const e = byKey.get(k);
    if (l.done || !e) continue;
    const s = (t?: string) => (t ? t.padStart(5, '0') : '');
    const end = e.allDay || !e.end || s(e.end) <= s(e.start) ? '24:00' : s(e.end);
    if (nowStamp >= `${e.date} ${end}`) (finished[l.date] ||= []).push(k);
  }
  for (const [date, keys] of Object.entries(finished)) {
    const r = await setChecked(date, keys.map(k => linked[k].blockId), true).catch(() => null);
    if (r?.success) for (const k of keys) linked[k].done = true;
    else errors.push(`couldn't tick off finished events on ${date}`);
  }

  for (const p of prepToAdd) {
    const r = await fetch(`${origin}/api/add-task`, {
      method: 'POST', headers,
      body: JSON.stringify({ date: p.date, text: prepTitle(p.e), recurrence: 'once', context: `Calendar: 2 weeks until ${p.e.title} (${p.e.date})` }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok || !j.success || !j.blockId) { errors.push(`${prepTitle(p.e)}: ${j.error || r?.status || 'network'}`); continue; }
    linked[p.key] = { blockId: j.blockId, date: p.date, title: prepTitle(p.e), calendar: p.e.calendar };
    added.push({ date: p.date, text: prepTitle(p.e) });
  }

  // Forget links for days that have passed so the block stays small.
  for (const [k, l] of Object.entries(linked)) if (l.date < today) delete linked[k];

  await writeOsBlock('calendar_feed', { events, lastSync: new Date().toISOString(), tasks: linked });
  return NextResponse.json({ events: events.length, added, removed, errors });
}
