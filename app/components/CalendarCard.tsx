'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CalendarClock, X, Search, Sparkles, Users, TriangleAlert } from 'lucide-react';
import { money, pctColor, type RosterCheckData, type RosterCheckDay } from './RosterCheckCard';
import { glassButtonStyle, glassButtonPrimaryStyle, glassSelectedStyle, glassTileStyle } from '@/app/lib/theme';

// Body of the dashboard "Calendar" widget — a normal calendar app:
//   Month view (default) — Mon–Sun grid, event dots, today ringed. Tap a day to open it.
//   Year view            — 12 mini months; tap one to zoom back in. "Year" button or pinch.
//   Day panel            — that day's events plus its Daily To Do tasks, with an add-task box.
// Events come from GET /api/calendar (Google Calendar, synced on every change by
// apps-script/CalendarToTasks.js, ~3 months back to a year ahead). Events in the next
// 14 days are also added to the Daily To Do by that sync.
// "+ ADD EVENT" (only here) creates a Google Calendar event via /api/calendar/add-event.

export type CalendarEvent = {
  id: string; title: string; date: string;
  start?: string; end?: string; allDay?: boolean; location?: string; calendar?: string;
  taskId?: string; // the Daily To Do task this event created, if any
  holiday?: boolean; // public holiday (national + Victoria) — read-only, no To Do task
};
export type CalendarData = { events: CalendarEvent[]; lastSync: string | null; error?: string } | null;
type DayTask = { id: string; text: string; checked?: boolean; isHeader?: boolean };
export type DayTaskRow = { id: string; text: string; checked: boolean; category: string; isEvent?: boolean; color?: string; movable?: boolean; event?: CalendarEvent };

// Dragging an event out of the Calendar (month grid label, event tile, or the calendar icon on an
// event's task) carries it as EVENT_MIME; a To Do task dropped on adds it as a subtask.
export const EVENT_MIME = 'application/x-tigeros-event';
export function startEventDrag(ev: React.DragEvent, e: CalendarEvent) {
  const data: AddedEvent = { title: e.title, date: e.date, allDay: Boolean(e.allDay) || !e.start, start: e.start, end: e.end };
  ev.dataTransfer.setData(EVENT_MIME, JSON.stringify(data));
  ev.dataTransfer.setData('text/plain', e.id);
  ev.dataTransfer.effectAllowed = 'copyMove';
}
export type RenderTask = (task: DayTaskRow, actions: { onChange: (id: string, checked: boolean) => void; onDelete: (id: string) => void; onMove: (id: string) => void }) => React.ReactNode;

// Events that can be moved (drag on the month grid, or tap the calendar icon → "Move to"):
// not holidays / special days, and not read-only shared (iCloud) calendars.
const canMove = (e: CalendarEvent) => !/^(ics|hol|special):/.test(e.id) && !e.holiday;

const PANEL: React.CSSProperties = { background: 'var(--surface-inset)', border: '1px solid var(--line-light)' };
const TILE: React.CSSProperties = { minHeight: '62px', ...glassTileStyle }; // Daily To Do tile
const LABEL: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const clock = (hhmm?: string) => {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + pad(m) : ''}${h < 12 ? 'am' : 'pm'}`;
};
// Monday-first grid for a month: leading blanks then 1..n.
function monthCells(y: number, m: number): (number | null)[] {
  const first = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7;
  const n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return [...Array(first).fill(null), ...Array.from({ length: n }, (_, i) => i + 1)];
}
// Busy weeks (shaded in the month view) come from /api/busy-weeks: over the last 3 years of
// Square sales, the same week traded on average 25%+ above a typical week for that year.
const BUSY_BG = 'color-mix(in srgb, var(--color-warning) 14%, var(--surface-inset))';
const addDay = (date: string, n: number) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

function longDate(date: string) {
  const d = new Date(date + 'T00:00:00Z');
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
// One colour per calendar: your own Google calendars first (alphabetical), then shared
// ones (Maddi's iCloud etc., ids "ics:…"), then public holidays. Up to five; then they repeat.
const CAL_COLOURS = ['var(--color-cal-1)', 'var(--color-cal-2)', 'var(--color-cal-3)', 'var(--color-cal-4)', 'var(--color-cal-5)'];
export function calendarColours(events: CalendarEvent[]): Map<string, string> {
  const rank = new Map<string, number>();
  for (const e of events) rank.set(e.calendar || '', e.holiday ? 2 : e.id.startsWith('ics:') ? 1 : 0);
  const names = [...rank.keys()].sort((a, b) => rank.get(a)! - rank.get(b)! || a.localeCompare(b));
  return new Map(names.map((n, i) => [n, CAL_COLOURS[i % CAL_COLOURS.length]]));
}
// Legend name: your own (an email address) shows as "YOU".
export const calendarLabel = (name: string) => (name.includes('@') || !name ? 'YOU' : name.toUpperCase());

// "9AM–10AM · PLACE" — the grey line under an event (here and on the Daily To Do).
export function eventWhen(e: CalendarEvent): string {
  return [e.allDay ? 'ALL DAY' : `${clock(e.start)}${e.end ? '–' + clock(e.end) : ''}`, e.location?.split(',')[0].trim()]
    .filter(Boolean).join(' · ').toUpperCase();
}
// Melbourne "YYYY-MM-DD HH:mm" for a moment in time.
function melbStamp(ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
export const EVENT_DONE_AFTER_MIN = 30;
// An event is crossed off half an hour after it ends (all-day: once its day is over).
export function eventOver(e: CalendarEvent, nowMs: number): boolean {
  const s = (t?: string) => (t ? t.padStart(5, '0') : '');
  const end = e.allDay || !e.end || s(e.end) <= s(e.start) ? '24:00' : s(e.end);
  return melbStamp(nowMs - EVENT_DONE_AFTER_MIN * 60_000) >= `${e.date} ${end}`;
}
// All-day first, then by start time.
export const eventOrder = (a: CalendarEvent, b: CalendarEvent) =>
  a.allDay === b.allDay ? (a.start || '').padStart(5, '0').localeCompare((b.start || '').padStart(5, '0')) : a.allDay ? -1 : 1;

export default function CalendarCard({ data, today, checked, renderTask, onToggleTask, onDeleteTask, onTasksChanged, onEventsChanged, onDeleteEvent, onMoveEvent, rosterCheck }: {
  data: CalendarData;
  rosterCheck: RosterCheckData;               // the Roster Check widget's data (next 7 days) for roster mode's summary tiles
  today: string;
  checked: Record<string, string[]>;          // date → ticked task ids (same server state the To Do uses)
  renderTask: RenderTask;                      // the dashboard's CheckItem, so rows match the Daily To Do
  onToggleTask: (date: string, id: string, checked: boolean) => void;
  onDeleteTask: (date: string, id: string) => void;
  onTasksChanged: (date: string) => void;     // refresh the dashboard after an add
  onEventsChanged: () => void;                 // reload the feed after "+ ADD EVENT"
  onDeleteEvent: (e: CalendarEvent) => void;   // delete from Google Calendar (and its task)
  onMoveEvent: (e: CalendarEvent, to: string) => Promise<{ ok: boolean; error?: string }>; // drag to another day
}) {
  const [moveNote, setMoveNote] = useState('');   // why a drag didn't work (e.g. repeating event)
  const moveEvent = (e: CalendarEvent, to: string) => {
    setMoveNote('');
    onMoveEvent(e, to).then(r => { if (!r.ok) setMoveNote((r.error || 'Couldn’t move that event').toUpperCase()); });
  };
  const [ty, tm] = today ? today.split('-').map(Number) : [new Date().getFullYear(), new Date().getMonth() + 1];
  const [view, setView] = useState<'month' | 'year'>('month');
  const [year, setYear] = useState(ty);
  const [month, setMonth] = useState(tm - 1);
  const [selected, setSelected] = useState<string | null>(today || null); // opens on today's day panel
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  // Roster mode: the month grid shows each day's projected labour % (hover / tap a day for
  // its detail) and the day panel is replaced by the Roster Check summary tiles.
  const [rosterMode, setRosterMode] = useState(false);
  const [rosterMonths, setRosterMonths] = useState<Record<string, Record<string, RosterCheckDay> | 'error'>>({});
  const monthKey = `${year}-${pad(month + 1)}`;
  const rosterAsked = useRef(new Set<string>()); // months already fetched (or in flight)
  useEffect(() => {
    if (view !== 'month' || rosterAsked.current.has(monthKey)) return; // both modes: busy weeks use it too
    rosterAsked.current.add(monthKey);
    const key = monthKey;
    const n = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    // /api/roster-check takes up to 28 days, so a long month is two calls.
    const calls = [fetch(`/api/roster-check?start=${ymd(year, month, 1)}&days=${Math.min(28, n)}`)];
    if (n > 28) calls.push(fetch(`/api/roster-check?start=${ymd(year, month, 29)}&days=${n - 28}`));
    Promise.all(calls.map(c => c.then(r => r.json())))
      .then(parts => {
        if (parts.some(p => !p || p.error)) throw new Error('deputy');
        const byDate: Record<string, RosterCheckDay> = {};
        for (const p of parts as NonNullable<RosterCheckData>[]) for (const d of p.days || []) byDate[d.date] = d;
        setRosterMonths(m => ({ ...m, [key]: byDate }));
      })
      .catch(() => { rosterAsked.current.delete(key); setRosterMonths(m => ({ ...m, [key]: 'error' })); });
  }, [view, monthKey, year, month]);
  const rosterMonth = rosterMonths[monthKey];

  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of data?.events || []) m.set(e.date, [...(m.get(e.date) || []), e]);
    return m;
  }, [data]);
  const colours = useMemo(() => calendarColours(data?.events || []), [data]);
  // Busy weeks: scores per Monday from /api/busy-weeks, fetched once per month shown.
  const [busyScores, setBusyScores] = useState<Record<string, { score: number | null; threshold: number }>>({});
  const busyAsked = useRef(new Set<string>());
  useEffect(() => {
    if (view !== 'month' || busyAsked.current.has(monthKey)) return;
    busyAsked.current.add(monthKey);
    const n = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    fetch(`/api/busy-weeks?from=${ymd(year, month, 1)}&to=${ymd(year, month, n)}`)
      .then(r => r.json())
      .then((j: { threshold?: number; weeks?: Record<string, { score: number | null }> }) => {
        if (!j.weeks || !j.threshold) throw new Error('busy');
        const add: Record<string, { score: number | null; threshold: number }> = {};
        for (const [m, w] of Object.entries(j.weeks)) add[m] = { score: w.score, threshold: j.threshold };
        setBusyScores(prev => ({ ...prev, ...add }));
      })
      .catch(() => { busyAsked.current.delete(monthKey); });
  }, [view, monthKey, year, month]);
  const busyTitle = 'Over the last 3 years in Square, this week traded 25%+ above a normal week';
  const busy = useMemo(() => {
    const out = new Set<string>();
    const cells = monthCells(year, month);
    for (let r = 0; r * 7 < cells.length; r++) {
      const monday = new Date(Date.UTC(year, month, 1 - ((new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7) + r * 7)).toISOString().slice(0, 10);
      const w = busyScores[monday];
      if (w?.score != null && w.score >= w.threshold) for (let i = 0; i < 7; i++) out.add(addDay(monday, i));
    }
    return out;
  }, [busyScores, year, month]);
  // Search every event the widget has (about 3 months back to a year ahead) by name or place.
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return (data?.events || []).filter(e => e.title.toLowerCase().includes(q) || (e.location || '').toLowerCase().includes(q)).slice(0, 60);
  }, [data, query]);
  const openDay = (date: string) => {
    const [y, m] = date.split('-').map(Number);
    setYear(y); setMonth(m - 1); setView('month'); setSelected(date);
    setSearching(false); setQuery('');
  };

  const stepMonth = (dir: 1 | -1) => {
    const t = month + dir;
    setYear(y => y + Math.floor(t / 12));
    setMonth(((t % 12) + 12) % 12);
  };
  const goToday = () => { setYear(ty); setMonth(tm - 1); setView('month'); setSelected(today); };

  // Pinch out of a month → year; pinch into the year → back to the month.
  const pinch = useRef<number | null>(null);
  const dist = (t: React.TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const onTouchStart = (e: React.TouchEvent) => { pinch.current = e.touches.length === 2 ? dist(e.touches) : null; };
  const onTouchMove = (e: React.TouchEvent) => {
    if (pinch.current == null || e.touches.length !== 2) return;
    const r = dist(e.touches) / pinch.current;
    if (view === 'month' && r < 0.7) { setView('year'); pinch.current = null; }
    else if (view === 'year' && r > 1.4) { setView('month'); pinch.current = null; }
  };

  if (!data) return <div className="text-xs text-gray-400 py-6 text-center uppercase">LOADING…</div>;
  if (data.error) return <div className="text-xs text-gray-400 py-6 text-center">COULDN’T LOAD THE CALENDAR — TRY AGAIN SHORTLY.</div>;

  // Two lines: the buttons, then the month selector on its own line above the grid.
  const header = (
    <div className="flex flex-col gap-2 mb-3">
      <div className="flex items-center gap-2">
        <button onClick={() => { setSearching(s => !s); setQuery(''); }} aria-label="Search events" title="Search events"
          style={{ ...glassButtonStyle, ...(searching ? glassSelectedStyle : {}), display: 'flex', alignItems: 'center' }}><Search size={14} strokeWidth={2.25} aria-hidden /></button>
        <button onClick={goToday} style={glassButtonStyle}>TODAY</button>
        <button onClick={() => setView(v => (v === 'month' ? 'year' : 'month'))} style={glassButtonStyle}>{view === 'month' ? 'YEAR' : 'MONTH'}</button>
        <button onClick={() => { setRosterMode(r => !r); setView('month'); }} aria-label="Roster check" aria-pressed={rosterMode} title="Roster check"
          style={{ ...glassButtonStyle, ...(rosterMode ? glassSelectedStyle : {}), display: 'flex', alignItems: 'center' }}><Users size={14} strokeWidth={2.25} aria-hidden /></button>
      </div>
      <div className="flex items-center gap-2">
        <button aria-label={view === 'month' ? 'Previous month' : 'Previous year'} onClick={() => (view === 'month' ? stepMonth(-1) : setYear(y => y - 1))}
          className="p-1 rounded-full" style={{ color: 'var(--color-ink-label)' }}><ChevronLeft size={18} /></button>
        <button onClick={() => setView(v => (v === 'month' ? 'year' : 'month'))} className="text-sm tabular-nums" style={{ ...LABEL, letterSpacing: '0.04em' }}
          title={view === 'month' ? 'Zoom out to the year' : 'Back to the month'}>
          {view === 'month' ? `${MONTHS[month].toUpperCase()} ${year}` : year}
        </button>
        <button aria-label={view === 'month' ? 'Next month' : 'Next year'} onClick={() => (view === 'month' ? stepMonth(1) : setYear(y => y + 1))}
          className="p-1 rounded-full" style={{ color: 'var(--color-ink-label)' }}><ChevronRight size={18} /></button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-4" onTouchStart={onTouchStart} onTouchMove={onTouchMove}>
      <div>
        {header}
        {searching && (
          <div className="flex flex-col gap-2 mb-3">
            <input value={query} onChange={e => setQuery(e.target.value)} autoFocus placeholder="SEARCH EVENTS BY NAME OR PLACE" aria-label="Search events"
              onKeyDown={e => { if (e.key === 'Escape') { setSearching(false); setQuery(''); } }}
              className="w-full text-sm px-3 py-2 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all"
              style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
            {query.trim().length >= 2 && (results.length === 0 ? (
              <div className="text-xs text-gray-400 uppercase px-1">NO EVENTS MATCH</div>
            ) : results.map(e => (
              <button key={e.id + e.date} onClick={() => openDay(e.date)} className="rounded-2xl flex items-center gap-3 px-3 text-left"
                style={{ ...TILE, opacity: e.date < today ? 0.6 : 1 }}>
                <CalendarClock size={16} strokeWidth={2} aria-hidden style={{ flexShrink: 0, color: colours.get(e.calendar || '') }} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm leading-snug truncate font-semibold text-gray-800">{e.title.toUpperCase()}</div>
                  <p className="text-xs mt-0.5 uppercase truncate text-gray-400">{longDate(e.date).toUpperCase()} · {eventWhen(e)}</p>
                </div>
              </button>
            )))}
          </div>
        )}
        {view === 'month' ? (
          <MonthGrid year={year} month={month} today={today} selected={rosterMode ? null : selected} byDay={byDay} colours={colours} busy={busy} onMove={moveEvent}
            roster={rosterMode ? (rosterMonth && typeof rosterMonth === 'object' ? rosterMonth : {}) : null}
            onPick={d => setSelected(s => (s === d ? null : d))} />
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            {MONTHS.map((name, m) => (
              <button key={name} onClick={() => { setMonth(m); setView('month'); }}
                className="rounded-2xl p-2 text-left" style={{ ...PANEL, ...(year === ty && m === tm - 1 ? glassSelectedStyle : {}) }}>
                <div className="text-[10px] uppercase tracking-widest mb-1" style={LABEL}>{name.slice(0, 3).toUpperCase()}</div>
                <div className="grid grid-cols-7 gap-y-0.5 text-center">
                  {monthCells(year, m).map((d, i) => {
                    if (!d) return <span key={i} />;
                    const date = ymd(year, m, d);
                    const isToday = date === today;
                    const has = byDay.has(date);
                    return (
                      <span key={i} className="text-[8px] leading-[14px] tabular-nums rounded-full mx-auto"
                        style={{ width: '14px', height: '14px', fontWeight: has || isToday ? 700 : 400,
                          color: has ? 'var(--color-ink-label)' : 'var(--color-ink-muted)',
                          background: isToday ? 'var(--color-brand-peach)' : undefined }}>{d}</span>
                    );
                  })}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {rosterMode && view === 'month' && rosterMonth === undefined && (
        <div className="text-[10px] uppercase -mt-2" style={{ color: 'var(--color-ink-muted)' }}>LOADING THE ROSTER FROM DEPUTY…</div>
      )}
      {rosterMode && rosterMonth === 'error' && (
        <div className="text-[10px] uppercase -mt-2" style={{ color: 'var(--color-ink-muted)' }}>COULDN’T REACH DEPUTY — TRY AGAIN SHORTLY</div>
      )}
      {rosterMode && <RosterTiles data={rosterCheck} />}

      {moveNote && (
        <div className="text-[10px] uppercase -mt-2 flex items-center gap-2" style={{ color: 'var(--color-warning)' }}>
          {moveNote}
          <button onClick={() => setMoveNote('')} aria-label="Dismiss" style={{ color: 'var(--color-ink-muted)' }}><X size={12} /></button>
        </div>
      )}
      {!rosterMode && view === 'month' && (colours.size > 1 || busy.size > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 -mt-2">
          {colours.size > 1 && [...colours].map(([name, c]) => (
            <span key={name} className="flex items-center gap-1 text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-label)' }}>
              <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: c }} />{calendarLabel(name)}
            </span>
          ))}
          {busy.size > 0 && (
            <span className="flex items-center gap-1 text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-label)' }}
              title={busyTitle}>
              <span style={{ width: '12px', height: '8px', borderRadius: '3px', background: BUSY_BG, border: '1px solid var(--line-neutral)' }} />BUSY WEEK
            </span>
          )}
        </div>
      )}

      {!rosterMode && view === 'month' && selected && (
        <DayPanel key={selected} date={selected} today={today} events={byDay.get(selected) || []} checked={checked[selected] || []} colours={colours}
          renderTask={renderTask} onToggleTask={onToggleTask} onDeleteTask={onDeleteTask} onTasksChanged={onTasksChanged}
          onEventsChanged={onEventsChanged} onDeleteEvent={onDeleteEvent} onMoveEvent={moveEvent} />
      )}
    </div>
  );
}

function MonthGrid({ year, month, today, selected, byDay, colours, busy, roster, onPick, onMove }: {
  year: number; month: number; today: string; selected: string | null;
  byDay: Map<string, CalendarEvent[]>; colours: Map<string, string>; busy: Set<string>;
  onMove: (e: CalendarEvent, to: string) => void;  // drag an event label onto another day (desktop)
  roster: Record<string, RosterCheckDay> | null;   // roster mode: that month's days from /api/roster-check
  onPick: (date: string) => void;
}) {
  const [peek, setPeek] = useState<string | null>(null); // roster mode: day whose detail is showing (hover / tap)
  const [dragging, setDragging] = useState<CalendarEvent | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const movable = canMove;
  // Labels vs dots follows the CALENDAR's width (container query), not the window's: event
  // labels (draggable) whenever each day square has room, dots only when it's narrow.
  return (
    <div className="@container">
      <div className="grid grid-cols-7 text-center text-[10px] mb-1" style={{ color: 'var(--color-ink-muted)', fontFamily: 'var(--font-display)' }}>
        {WEEKDAYS.map((w, i) => <span key={i}>{w}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {monthCells(year, month).map((d, i) => {
          if (!d) return <span key={i} />;
          const date = ymd(year, month, d);
          const evs = byDay.get(date) || [];
          const isToday = date === today;
          const isSel = date === selected;
          const past = date < today;
          if (roster) {
            const r = roster[date];
            const col = i % 7;
            return (
              <div key={i} className="relative" onMouseEnter={() => setPeek(date)} onMouseLeave={() => setPeek(p => (p === date ? null : p))}>
                <button onClick={() => setPeek(p => (p === date ? null : date))} aria-label={`${longDate(date)} roster`}
                  className="w-full rounded-xl flex flex-col items-center @sm:items-stretch gap-0.5 px-0.5 py-1 overflow-hidden text-left"
                  style={{ ...PANEL, minHeight: '56px', opacity: past && peek !== date ? 0.6 : 1, ...(peek === date ? glassSelectedStyle : {}) }}>
                  {/* Same layout as the normal month view: date top-left, one label line below. */}
                  <span className="text-xs tabular-nums font-semibold rounded-full flex items-center justify-center self-center @sm:self-start @sm:ml-1"
                    style={{ width: '22px', height: '22px', color: 'var(--color-ink-label)', background: isToday ? 'var(--color-brand-peach)' : undefined }}>{d}</span>
                  {r && !r.rosterPending ? (
                    <span className="text-[9px] @sm:text-[10px] leading-tight tabular-nums @sm:px-1 flex flex-col @sm:flex-row @sm:gap-1.5 items-center @sm:items-baseline">
                      <span className="font-bold" style={{ color: pctColor(r.verdict) }}>{r.projectedPct != null ? `${Math.round(r.projectedPct)}%` : '—'}</span>
                      <span style={{ color: 'var(--color-ink-muted)' }}>{r.rostered.hours}H</span>
                    </span>
                  ) : r ? <span className="text-[9px] @sm:px-1 leading-tight" style={{ color: 'var(--color-ink-muted)' }}>—</span> : null}
                </button>
                {peek === date && r && <RosterPeek day={r} align={col === 0 ? 'left' : col === 6 ? 'right' : 'center'} />}
              </div>
            );
          }
          return (
            // A div, not a <button>: Safari and Firefox won't start a drag from inside a button.
            <div key={i} role="button" tabIndex={0} onClick={() => onPick(date)}
              onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onPick(date); } }}
              onDragOver={ev => { if (!dragging || !movable(dragging)) return; ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; if (dropOn !== date) setDropOn(date); }}
              onDragLeave={() => setDropOn(d => (d === date ? null : d))}
              onDrop={ev => { ev.preventDefault(); const e = dragging; setDragging(null); setDropOn(null); if (e && movable(e) && e.date !== date) onMove(e, date); }} aria-label={`${longDate(date)}${evs.length ? `, ${evs.length} event${evs.length > 1 ? 's' : ''}` : ''}`}
              className="rounded-xl flex flex-col items-center @sm:items-stretch gap-0.5 px-0.5 py-1 overflow-hidden text-left cursor-pointer"
              style={{ ...PANEL, ...(busy.has(date) ? { background: BUSY_BG } : {}), minHeight: '56px', opacity: past && !isSel ? 0.6 : 1, ...(isSel || dropOn === date ? glassSelectedStyle : {}) }}>
              <span className="text-xs tabular-nums font-semibold rounded-full flex items-center justify-center self-center @sm:self-start @sm:ml-1"
                style={{ width: '22px', height: '22px', color: 'var(--color-ink-label)', background: isToday ? 'var(--color-brand-peach)' : undefined }}>{d}</span>
              {/* Phone: dots. Wider screens: the first two titles, then "+n". */}
              <span className="flex gap-0.5 @sm:hidden">
                {evs.slice(0, 3).map((e, j) => <span key={j} style={{ width: '5px', height: '5px', borderRadius: '50%', background: colours.get(e.calendar || '') || 'var(--color-ink-label)' }} />)}
              </span>
              <span className="hidden @sm:flex flex-col gap-0.5 w-full">
                {evs.slice(0, 2).map((e, j) => (
                  <span key={j} className="block text-[9px] leading-tight truncate rounded px-1 uppercase"
                    draggable title={movable(e) ? 'Drag to another day to move it, or onto a To Do task to add it as a subtask' : 'Drag onto a To Do task to add it as a subtask'}
                    onDragStart={ev => { ev.stopPropagation(); startEventDrag(ev, e); setDragging(e); }}
                    onDragEnd={() => { setDragging(null); setDropOn(null); }}
                    style={{ background: 'var(--tint-neutral)', color: 'var(--color-ink-label)', borderLeft: `2px solid ${colours.get(e.calendar || '') || 'var(--color-ink-label)'}`, cursor: 'grab', opacity: dragging === e ? 0.4 : 1 }}>
                    {(e.allDay ? '' : clock(e.start) + ' ') + e.title.toUpperCase()}
                  </span>
                ))}
                {evs.length > 2 && <span className="text-[9px] px-1" style={{ color: 'var(--color-ink-muted)' }}>+{evs.length - 2} MORE</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// The day panel looks exactly like the Daily To Do: events as fixed-height glass tiles
// (title, then time · place as the grey label line), tasks rendered by the dashboard's
// own CheckItem via renderTask, and "+ ADD TASK" / "+ ADD EVENT" tiles. Everything in capitals.
function DayPanel({ date, today, events, checked, colours, renderTask, onToggleTask, onDeleteTask, onTasksChanged, onEventsChanged, onDeleteEvent, onMoveEvent }: {
  date: string; today: string; events: CalendarEvent[]; checked: string[]; colours: Map<string, string>;
  renderTask: RenderTask;
  onToggleTask: (date: string, id: string, checked: boolean) => void;
  onDeleteTask: (date: string, id: string) => void;
  onTasksChanged: (date: string) => void;
  onEventsChanged: () => void;
  onDeleteEvent: (e: CalendarEvent) => void;
  onMoveEvent: (e: CalendarEvent, to: string) => void;
}) {
  const [tasks, setTasks] = useState<DayTask[] | null>(null);
  const [moving, setMoving] = useState<CalendarEvent | null>(null); // "Move to" bar open for this event
  const [adding, setAdding] = useState(false);
  const [addingEvent, setAddingEvent] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNowMs(Date.now()), 60_000); return () => clearInterval(t); }, []);
  const [text, setText] = useState('');
  const past = date < today;

  const load = useCallback(() => {
    fetch(`/api/week-tasks?date=${date}&t=${Date.now()}`)
      .then(r => r.json())
      .then(d => setTasks(d.days?.[date]?.tasks || []))
      .catch(() => setTasks([]));
  }, [date]);
  useEffect(() => { load(); }, [load]); // keyed by date, so state starts fresh per day

  const add = async () => {
    const t = text.trim().toUpperCase();
    if (!t) return;
    setText(''); setAdding(false);
    setTasks(prev => [...(prev || []), { id: `pending-${Date.now()}`, text: t }]);
    await fetch('/api/add-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, text: t, recurrence: 'once' }) }).catch(() => {});
    load();
    onTasksChanged(date);
  };

  // Category from the header above each task (Shopping List left out — it has its own tile).
  const ticked = new Set(checked);
  const rows: DayTaskRow[] = [];
  let cat = '', inShop = false;
  for (const t of tasks || []) {
    if (t.isHeader) { const c = t.text.toUpperCase(); inShop = c.includes('SHOPPING'); if (!inShop) cat = c; continue; }
    if (!inShop) rows.push({ id: t.id, text: t.text, checked: ticked.has(t.id) || Boolean(t.checked), category: cat });
  }
  // An event whose To Do task is listed shows once — as that task, with the calendar icon,
  // at the top in time order. It can't be ticked: it crosses itself off after it's over.
  const eventByTask = new Map(events.filter(e => e.taskId).map(e => [e.taskId!, e]));
  for (const r of rows) { const e = eventByTask.get(r.id); if (e) { r.isEvent = true; r.event = e; r.movable = canMove(e); r.category = eventWhen(e); r.color = colours.get(e.calendar || ''); r.checked = r.checked || eventOver(e, nowMs); } }
  const rank = (r: DayTaskRow) => (r.checked ? 2 : r.isEvent ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (a.isEvent && b.isEvent ? eventOrder(eventByTask.get(a.id)!, eventByTask.get(b.id)!) : 0));
  const listed = new Set(rows.map(r => r.id));
  const eventTiles = events.filter(e => !(e.taskId && listed.has(e.taskId)));
  const actions = {
    onChange: (id: string, c: boolean) => { if (!id.startsWith('pending-')) onToggleTask(date, id, c); },
    onDelete: (id: string) => { setTasks(prev => (prev || []).filter(t => t.id !== id)); onDeleteTask(date, id); },
    onMove: (id: string) => { const e = eventByTask.get(id); if (e) setMoving(e); },
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-bold tracking-widest uppercase mb-1" style={LABEL}>
        {date === today ? 'TODAY · ' : ''}{longDate(date).toUpperCase()}
        <span className="ml-2 text-gray-400 font-normal">{rows.filter(r => r.checked).length}/{rows.length} DONE</span>
      </div>

      {moving && (
        <MoveBar key={moving.id} event={moving} onCancel={() => setMoving(null)}
          onMove={to => { setMoving(null); if (to !== moving.date) onMoveEvent(moving, to); }} />
      )}

      {eventTiles.map(e => (
        <div key={e.id + e.date} className="rounded-2xl flex items-center gap-3 px-3" style={{ ...TILE, cursor: 'grab' }}
          draggable onDragStart={ev => startEventDrag(ev, e)} title="Drag onto a To Do task to add it as a subtask">
          {canMove(e) ? (
            <button onClick={() => setMoving(e)} aria-label="Move to another day" title="Move to another day" className="shrink-0 p-1 -m-1">
              <CalendarClock size={16} strokeWidth={2} aria-hidden style={{ display: 'block', color: colours.get(e.calendar || '') || 'var(--color-ink-label)' }} />
            </button>
          ) : (
            <CalendarClock size={16} strokeWidth={2} aria-hidden style={{ flexShrink: 0, color: colours.get(e.calendar || '') || 'var(--color-ink-label)' }} />
          )}
          <div className="flex-1 min-w-0">
            <div className="text-sm leading-snug truncate font-semibold text-gray-800">{e.title.toUpperCase()}</div>
            <p className="text-xs mt-0.5 uppercase truncate text-gray-400">
              {eventWhen(e)}
            </p>
          </div>
          {!e.id.startsWith('ics:') && !e.holiday && (
            <button onClick={() => onDeleteEvent(e)} aria-label="Delete event from Google Calendar" title="Delete from Google Calendar"
              className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
          )}
        </div>
      ))}

      {tasks === null ? (
        <div className="text-xs text-gray-400 uppercase py-2">LOADING…</div>
      ) : (
        rows.map(r => <React.Fragment key={r.id}>{renderTask(r, actions)}</React.Fragment>)
      )}
      {tasks !== null && rows.length === 0 && eventTiles.length === 0 && (
        <div className="rounded-2xl flex items-center px-3" style={TILE}><span className="text-sm text-gray-400 uppercase">NOTHING ON THIS DAY</span></div>
      )}

      {!past && !adding && (addingEvent ? (
        <EventForm date={date} onCancel={() => setAddingEvent(false)}
          onAdded={() => { setAddingEvent(false); onEventsChanged(); load(); onTasksChanged(date); }} />
      ) : (
        <div onClick={() => setAddingEvent(true)} role="button" className="rounded-2xl cursor-pointer flex items-center gap-3 px-3" style={TILE}>
          <span className="text-sm text-gray-400 uppercase">+ ADD EVENT</span>
        </div>
      ))}
      {!past && !addingEvent && (adding ? (
        <div className="rounded-2xl flex items-center gap-2 px-3" style={TILE}>
          <input value={text} onChange={e => setText(e.target.value.toUpperCase())} autoFocus
            onKeyDown={e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') { setAdding(false); setText(''); } }}
            placeholder="NEW TASK" aria-label="New task"
            className="flex-1 min-w-0 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all"
            style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
          <button onClick={add} disabled={!text.trim()} className="disabled:opacity-40" style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}>ADD</button>
          <button onClick={() => { setAdding(false); setText(''); }} aria-label="Cancel" className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
        </div>
      ) : (
        <div onClick={() => setAdding(true)} role="button" className="rounded-2xl cursor-pointer flex items-center px-3" style={TILE}>
          <span className="text-sm text-gray-400 uppercase">+ ADD TASK</span>
        </div>
      ))}
    </div>
  );
}

// "+ ADD EVENT": name, day, all day or start–end, place → a Google Calendar event.
// Or type it in plain English at the top ("Coffee with supplier Tue 2pm at the café") and
// FILL IN completes the fields (/api/calendar/parse-event) for you to check before adding.
// Typed as-is (so it reads normally on the phone); shown in capitals here.
// "Move to": the phone-friendly way to move an event (dragging is mouse-only). Keeps the
// event's times; a multi-day event keeps its length. Opened by tapping the calendar icon.
function MoveBar({ event, onMove, onCancel }: { event: CalendarEvent; onMove: (to: string) => void; onCancel: () => void }) {
  const [to, setTo] = useState(event.date);
  const field: React.CSSProperties = { background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' };
  return (
    <div className="rounded-2xl flex flex-col gap-2 p-3" style={{ ...glassTileStyle }}>
      <div className="flex items-center gap-2">
        <span className="flex-1 min-w-0 text-xs font-bold uppercase tracking-wide truncate" style={{ color: 'var(--color-ink-label)' }}>
          MOVE {event.title.toUpperCase()} TO
        </span>
        <button onClick={onCancel} aria-label="Cancel" className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
      </div>
      <div className="flex items-center gap-2">
        <input type="date" value={to} autoFocus aria-label="New day" onChange={e => { if (e.target.value) setTo(e.target.value); }}
          onKeyDown={e => { if (e.key === 'Enter') onMove(to); if (e.key === 'Escape') onCancel(); }}
          className="min-w-0 flex-1 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all" style={field} />
        <button onClick={() => onMove(to)} disabled={to === event.date} className="disabled:opacity-40 shrink-0" style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}>MOVE</button>
      </div>
    </div>
  );
}

export type AddedEvent = { title: string; date: string; allDay: boolean; start?: string; end?: string };
// One look for every field in the add pop-ups (task and event): same height, padding, text size
// (16px on phones so iPhone doesn't zoom, 14px from sm up), same edge and focus ring.
export const FIELD_CLS = 'min-w-0 h-[34px] px-3 rounded-lg uppercase text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all';
export const FIELD_STYLE: React.CSSProperties = { background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' };
// Also used under a To Do task ("+ ADD EVENT" in its subtasks) — see AddSubtaskRow in page.tsx.
export function EventForm({ date: dayOpen, onCancel, onAdded, bare }: {
  date: string; onCancel: () => void; onAdded: (e: AddedEvent) => void;
  bare?: boolean; // inside a pop-up: no tile of its own and no ✕ (the pop-up has them)
}) {
  const [sentence, setSentence] = useState('');
  const [reading, setReading] = useState(false);
  const [date, setDate] = useState(dayOpen);
  const [title, setTitle] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('10:00');
  const [location, setLocation] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const timesOk = allDay || (Boolean(start) && Boolean(end) && end > start);

  const fillIn = async () => {
    if (!sentence.trim() || reading || saving) return;
    setReading(true); setError('');
    try {
      const r = await fetch('/api/calendar/parse-event', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sentence.trim(), date: dayOpen }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Couldn’t read that — fill the event in below');
      const e = j.event as { title: string; date: string; allDay: boolean; start: string | null; end: string | null; location: string | null };
      setTitle(e.title); setDate(e.date); setAllDay(e.allDay); setLocation(e.location || '');
      if (!e.allDay && e.start) {
        setStart(e.start);
        const [h, m] = e.start.split(':').map(Number);
        setEnd(e.end && e.end > e.start ? e.end : `${pad(Math.min(h + 1, 23))}:${pad(h >= 23 ? 59 : m)}`);
      }
      setSentence('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    if (!title.trim() || !timesOk || saving) return;
    setSaving(true); setError('');
    try {
      const r = await fetch('/api/calendar/add-event', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, title: title.trim(), allDay, start: allDay ? undefined : start, end: allDay ? undefined : end, location: location.trim() || undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Couldn’t add the event');
      onAdded({ title: title.trim(), date, allDay, start: allDay ? undefined : start, end: allDay ? undefined : end });
    } catch (e) {
      // It may still have been made if Google was just slow — say so, so it isn't added twice.
      setError(`${(e as Error).message}. Check Google Calendar before trying again.`);
      setSaving(false);
    }
  };

  const field = FIELD_STYLE;
  const fieldCls = FIELD_CLS;
  return (
    <div className={bare ? 'flex flex-col gap-2' : 'rounded-2xl flex flex-col gap-2 p-3'} style={bare ? undefined : { ...glassTileStyle }}>
      <div className="flex items-center gap-2">
        <input value={sentence} onChange={e => setSentence(e.target.value)} autoFocus disabled={saving || reading}
          onKeyDown={e => { if (e.key === 'Enter') fillIn(); if (e.key === 'Escape') onCancel(); }}
          placeholder="DESCRIBE THE EVENT" aria-label="Describe the event in plain English" className={`flex-1 ${fieldCls}`} style={field} />
        <button onClick={fillIn} disabled={!sentence.trim() || reading || saving} className="disabled:opacity-40 shrink-0"
          style={{ ...glassButtonStyle, display: 'flex', alignItems: 'center', gap: '4px' }}>
          <Sparkles size={13} strokeWidth={2.25} aria-hidden />{reading ? 'READING…' : 'FILL IN'}
        </button>
        {!bare && <button onClick={onCancel} aria-label="Cancel" disabled={saving} className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>}
      </div>
      <div className="flex items-center gap-2">
        <input value={title} onChange={e => setTitle(e.target.value)} disabled={saving}
          onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') onCancel(); }}
          placeholder="EVENT NAME" aria-label="Event name" className={`flex-1 ${fieldCls}`} style={field} />
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <input type="date" value={date} disabled={saving} aria-label="Day" className={fieldCls} style={field}
          onChange={e => { if (e.target.value) setDate(e.target.value); }} />
        <button onClick={() => setAllDay(a => !a)} disabled={saving} style={{ ...glassButtonStyle, ...(allDay ? glassSelectedStyle : {}) }}>ALL DAY</button>
        {!allDay && (<>
          <input type="time" value={start} disabled={saving} aria-label="Start time" className={fieldCls} style={field}
            onChange={e => { const v = e.target.value; setStart(v);
              // Keep the length when the start moves (default an hour).
              if (v && (!end || end <= v)) { const [h, m] = v.split(':').map(Number); setEnd(`${pad(Math.min(h + 1, 23))}:${pad(h >= 23 ? 59 : m)}`); } }} />
          <span className="text-xs text-gray-400">TO</span>
          <input type="time" value={end} disabled={saving} aria-label="End time" className={fieldCls} style={field} onChange={e => setEnd(e.target.value)} />
        </>)}
      </div>
      <input value={location} onChange={e => setLocation(e.target.value)} disabled={saving}
        onKeyDown={e => { if (e.key === 'Enter') save(); }}
        placeholder="PLACE (OPTIONAL)" aria-label="Place" className={fieldCls} style={field} />
      {!timesOk && <div className="text-xs uppercase" style={{ color: 'var(--color-ink-muted)' }}>END TIME MUST BE AFTER THE START</div>}
      {error && <div className="text-xs uppercase" style={{ color: 'var(--color-ink-label)' }}>{error.toUpperCase()}</div>}
      <div className="flex items-center gap-2">
        <button onClick={save} disabled={!title.trim() || !timesOk || saving} className="disabled:opacity-40" style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}>
          {saving ? 'ADDING…' : 'ADD TO CALENDAR'}
        </button>
      </div>
    </div>
  );
}

// Roster mode: a day's detail (the Roster Check "by day" row), shown over the grid.
function RosterPeek({ day: d, align }: { day: RosterCheckDay; align: 'left' | 'center' | 'right' }) {
  const pos: React.CSSProperties = align === 'left' ? { left: 0 } : align === 'right' ? { right: 0 } : { left: '50%', transform: 'translateX(-50%)' };
  const delta = Math.round((d.rostered.hours - d.lastYear.hours) * 10) / 10;
  const row = (label: string, now: React.ReactNode, then: React.ReactNode) => (
    <div className="flex justify-between gap-3"><span style={{ color: 'var(--color-ink-muted)' }}>{label}</span>
      <span className="tabular-nums" style={{ color: 'var(--color-ink-label)' }}>{now} <span style={{ color: 'var(--color-ink-muted)' }}>/ {then}</span></span></div>
  );
  return (
    <div className="absolute z-20 mt-1 rounded-xl px-3 py-2 text-[11px] uppercase flex flex-col gap-1 pointer-events-none"
      style={{ ...glassTileStyle, background: 'var(--surface-solid)', width: '190px', top: '100%', ...pos }}>
      <div className="font-bold tracking-wide" style={LABEL}>{longDate(d.date).toUpperCase()}</div>
      {d.rosterPending ? (
        <div style={{ color: 'var(--color-ink-muted)' }}>NOT ROSTERED YET · LY {d.lastYear.hours} HRS</div>
      ) : (<>
        {row('HOURS', <>{d.rostered.hours}{Math.abs(delta) >= 0.5 && <span style={{ color: delta > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}> {delta > 0 ? '+' : '−'}{Math.abs(delta)}</span>}</>, d.lastYear.hours)}
        {row('ON AT 10AM', d.rostered.atPeak, d.lastYear.atPeak)}
        {row('ON AT 1PM', d.rostered.atAfter, d.lastYear.atAfter)}
        <div className="flex justify-between gap-3"><span style={{ color: 'var(--color-ink-muted)' }}>PROJECTED</span>
          <span className="font-bold tabular-nums" style={{ color: pctColor(d.verdict) }}>{d.projectedPct != null ? `${Math.round(d.projectedPct)}%` : '—'}</span></div>
        {(d.rostered.open > 0 || d.rostered.unpublished > 0) && (
          <div style={{ color: 'var(--color-warning)' }}>{[d.rostered.open && `${d.rostered.open} OPEN`, d.rostered.unpublished && `${d.rostered.unpublished} UNPUBLISHED`].filter(Boolean).join(' · ')}</div>
        )}
      </>)}
      <div className="pt-1 mt-0.5 tabular-nums" style={{ borderTop: '1px solid var(--line-neutral)', color: 'var(--color-ink-muted)' }}>
        LY {d.lastYear.date.slice(8)}/{d.lastYear.date.slice(5, 7)}: {money(d.lastYear.sales)} SALES{d.lastYear.pct != null ? ` · ${Math.round(d.lastYear.pct)}%` : ''}
      </div>
    </div>
  );
}

// Roster mode: the Roster Check widget's summary (next 7 days) as two tiles under the calendar.
function RosterTiles({ data }: { data: RosterCheckData }) {
  if (!data) return <div className="rounded-2xl flex items-center px-3 text-sm text-gray-400 uppercase" style={TILE}>LOADING…</div>;
  if (data.error) return <div className="rounded-2xl flex items-center px-3 text-sm text-gray-400 uppercase" style={TILE}>COULDN’T REACH DEPUTY</div>;
  const t = data.totals;
  const [lo, hi] = data.zone;
  const first = data.days[0], last = data.days[data.days.length - 1];
  const range = first && last ? `${first.weekday} ${Number(first.date.slice(8))} – ${last.weekday} ${Number(last.date.slice(8))}`.toUpperCase() : '';
  // Same 62px tile as the Daily To Do: big figure on the left, heading + grey line beside it.
  const tile: React.CSSProperties = { ...glassTileStyle, height: '62px' };
  const big = (v: React.ReactNode, color: string) => (
    <span className="font-bold tabular-nums leading-none shrink-0" style={{ fontSize: '26px', color }}>{v}</span>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-bold tracking-widest uppercase mb-1" style={LABEL}>ROSTER CHECK · NEXT 7 DAYS <span className="ml-1 text-gray-400 font-normal">{range}</span></div>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-2xl flex items-center gap-3 px-3 overflow-hidden" style={tile}
          title={`Zone ${lo}–${hi}%${t.verdict === 'above' && t.projectedPct != null ? ` · ${Math.round(t.projectedPct - hi)} pts over` : ''}`}>
          {big(<>{t.projectedPct != null ? Math.round(t.projectedPct) : '—'}<span style={{ fontSize: '14px' }}>%</span></>, pctColor(t.verdict))}
          <div className="min-w-0">
            <div className="text-sm font-semibold uppercase truncate" style={{ color: 'var(--color-ink-label)' }}>PROJECTED LABOUR</div>
            <div className="text-xs uppercase tabular-nums truncate" style={{ color: 'var(--color-ink-muted)' }}>
              LAST YEAR {t.lyPct != null ? `${Math.round(t.lyPct)}%` : '—'} · ZONE {lo}–{hi}%
            </div>
          </div>
        </div>
        <div className="rounded-2xl flex items-center gap-3 px-3 overflow-hidden" style={tile} title={`${money(t.cost)} wages`}>
          {big(Math.round(t.hours), 'var(--color-ink-label)')}
          <div className="min-w-0">
            <div className="text-sm font-semibold uppercase truncate" style={{ color: 'var(--color-ink-label)' }}>
              HOURS ROSTERED{' '}
              <span className="text-xs tabular-nums" style={{ color: Math.round(t.hoursVsLy) === 0 ? 'var(--color-ink-muted)' : t.hoursVsLy > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}>
                {Math.round(t.hoursVsLy) === 0 ? 'SAME AS LY' : `${t.hoursVsLy > 0 ? '+' : '−'}${Math.abs(Math.round(t.hoursVsLy))} VS LY`}
              </span>
            </div>
            <div className="text-xs uppercase tabular-nums truncate" style={{ color: 'var(--color-ink-muted)' }}>LY SALES {money(t.lySales)}</div>
          </div>
        </div>
      </div>
      {(t.open > 0 || t.unpublished > 0) && (
        <div className="rounded-2xl flex items-center gap-2 px-3 text-xs uppercase" style={tile}>
          <TriangleAlert size={14} aria-hidden style={{ color: 'var(--color-warning)', flexShrink: 0 }} />
          <span style={{ color: 'var(--color-ink-label)' }}>
            {[t.open > 0 && `${t.open} OPEN SHIFT${t.open > 1 ? 'S' : ''} TO FILL`, t.unpublished > 0 && `${t.unpublished} UNPUBLISHED`].filter(Boolean).join(' · ')}
          </span>
        </div>
      )}
    </div>
  );
}
