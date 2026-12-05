'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, CalendarClock, X } from 'lucide-react';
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
};
export type CalendarData = { events: CalendarEvent[]; lastSync: string | null; error?: string } | null;
type DayTask = { id: string; text: string; checked?: boolean; isHeader?: boolean };
export type DayTaskRow = { id: string; text: string; checked: boolean; category: string; isEvent?: boolean };
export type RenderTask = (task: DayTaskRow, actions: { onChange: (id: string, checked: boolean) => void; onDelete: (id: string) => void }) => React.ReactNode;

const PANEL: React.CSSProperties = { background: 'rgba(255,255,255,0.55)', border: '1px solid rgba(255,255,255,0.8)' };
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
function longDate(date: string) {
  const d = new Date(date + 'T00:00:00Z');
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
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
function synced(iso: string | null) {
  if (!iso) return 'Not synced yet';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return mins < 1 ? 'Synced just now' : mins < 60 ? `Synced ${mins} min ago` : `Synced ${Math.round(mins / 60)} hr ago`;
}

export default function CalendarCard({ data, today, checked, renderTask, onToggleTask, onDeleteTask, onTasksChanged, onEventsChanged }: {
  data: CalendarData;
  today: string;
  checked: Record<string, string[]>;          // date → ticked task ids (same server state the To Do uses)
  renderTask: RenderTask;                      // the dashboard's CheckItem, so rows match the Daily To Do
  onToggleTask: (date: string, id: string, checked: boolean) => void;
  onDeleteTask: (date: string, id: string) => void;
  onTasksChanged: (date: string) => void;     // refresh the dashboard after an add
  onEventsChanged: (data: CalendarData) => void; // fresh feed after "+ ADD EVENT"
}) {
  const [ty, tm] = today ? today.split('-').map(Number) : [new Date().getFullYear(), new Date().getMonth() + 1];
  const [view, setView] = useState<'month' | 'year'>('month');
  const [year, setYear] = useState(ty);
  const [month, setMonth] = useState(tm - 1);
  const [selected, setSelected] = useState<string | null>(null);

  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of data?.events || []) m.set(e.date, [...(m.get(e.date) || []), e]);
    return m;
  }, [data]);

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

  const header = (
    <div className="flex items-center gap-2 mb-3">
      <button aria-label={view === 'month' ? 'Previous month' : 'Previous year'} onClick={() => (view === 'month' ? stepMonth(-1) : setYear(y => y - 1))}
        className="p-1 rounded-full" style={{ color: 'var(--color-ink-label)' }}><ChevronLeft size={18} /></button>
      <button onClick={() => setView(v => (v === 'month' ? 'year' : 'month'))} className="text-sm tabular-nums" style={{ ...LABEL, letterSpacing: '0.04em' }}
        title={view === 'month' ? 'Zoom out to the year' : 'Back to the month'}>
        {view === 'month' ? `${MONTHS[month].toUpperCase()} ${year}` : year}
      </button>
      <button aria-label={view === 'month' ? 'Next month' : 'Next year'} onClick={() => (view === 'month' ? stepMonth(1) : setYear(y => y + 1))}
        className="p-1 rounded-full" style={{ color: 'var(--color-ink-label)' }}><ChevronRight size={18} /></button>
      <div className="ml-auto flex items-center gap-2">
        <button onClick={goToday} style={glassButtonStyle}>TODAY</button>
        <button onClick={() => setView(v => (v === 'month' ? 'year' : 'month'))} style={glassButtonStyle}>{view === 'month' ? 'YEAR' : 'MONTH'}</button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-4" onTouchStart={onTouchStart} onTouchMove={onTouchMove}>
      <div>
        {header}
        {view === 'month' ? (
          <MonthGrid year={year} month={month} today={today} selected={selected} byDay={byDay}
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

      {view === 'month' && selected && (
        <DayPanel key={selected} date={selected} today={today} events={byDay.get(selected) || []} checked={checked[selected] || []}
          renderTask={renderTask} onToggleTask={onToggleTask} onDeleteTask={onDeleteTask} onTasksChanged={onTasksChanged}
          onEventsChanged={onEventsChanged} />
      )}

      <div className="flex items-center gap-1 text-[10px] uppercase" style={{ color: 'var(--color-ink-muted)' }}>
        <Clock size={10} aria-hidden /> {synced(data.lastSync).toUpperCase()} · GOOGLE CALENDAR · EVENTS IN THE NEXT 14 DAYS ARE ADDED TO THAT DAY’S TO DO
      </div>
    </div>
  );
}

function MonthGrid({ year, month, today, selected, byDay, onPick }: {
  year: number; month: number; today: string; selected: string | null;
  byDay: Map<string, CalendarEvent[]>; onPick: (date: string) => void;
}) {
  return (
    <div>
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
          return (
            <button key={i} onClick={() => onPick(date)} aria-label={`${longDate(date)}${evs.length ? `, ${evs.length} event${evs.length > 1 ? 's' : ''}` : ''}`}
              className="rounded-xl flex flex-col items-center md:items-stretch gap-0.5 px-0.5 py-1 overflow-hidden text-left"
              style={{ ...PANEL, minHeight: '56px', opacity: past && !isSel ? 0.6 : 1, ...(isSel ? glassSelectedStyle : {}) }}>
              <span className="text-xs tabular-nums font-semibold rounded-full flex items-center justify-center self-center md:self-start md:ml-1"
                style={{ width: '22px', height: '22px', color: 'var(--color-ink-label)', background: isToday ? 'var(--color-brand-peach)' : undefined }}>{d}</span>
              {/* Phone: dots. Wider screens: the first two titles, then "+n". */}
              <span className="flex gap-0.5 md:hidden">
                {evs.slice(0, 3).map((e, j) => <span key={j} style={{ width: '5px', height: '5px', borderRadius: '50%', background: 'var(--color-ink-label)' }} />)}
              </span>
              <span className="hidden md:flex flex-col gap-0.5 w-full">
                {evs.slice(0, 2).map((e, j) => (
                  <span key={j} className="text-[9px] leading-tight truncate rounded px-1 uppercase" style={{ background: 'rgba(0,0,0,0.05)', color: 'var(--color-ink-label)' }}>
                    {(e.allDay ? '' : clock(e.start) + ' ') + e.title.toUpperCase()}
                  </span>
                ))}
                {evs.length > 2 && <span className="text-[9px] px-1" style={{ color: 'var(--color-ink-muted)' }}>+{evs.length - 2} MORE</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// The day panel looks exactly like the Daily To Do: events as fixed-height glass tiles
// (title, then time · place as the grey label line), tasks rendered by the dashboard's
// own CheckItem via renderTask, and "+ ADD TASK" / "+ ADD EVENT" tiles. Everything in capitals.
function DayPanel({ date, today, events, checked, renderTask, onToggleTask, onDeleteTask, onTasksChanged, onEventsChanged }: {
  date: string; today: string; events: CalendarEvent[]; checked: string[];
  renderTask: RenderTask;
  onToggleTask: (date: string, id: string, checked: boolean) => void;
  onDeleteTask: (date: string, id: string) => void;
  onTasksChanged: (date: string) => void;
  onEventsChanged: (data: CalendarData) => void;
}) {
  const [tasks, setTasks] = useState<DayTask[] | null>(null);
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
  for (const r of rows) { const e = eventByTask.get(r.id); if (e) { r.isEvent = true; r.category = eventWhen(e); r.checked = r.checked || eventOver(e, nowMs); } }
  const rank = (r: DayTaskRow) => (r.checked ? 2 : r.isEvent ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (a.isEvent && b.isEvent ? eventOrder(eventByTask.get(a.id)!, eventByTask.get(b.id)!) : 0));
  const listed = new Set(rows.map(r => r.id));
  const eventTiles = events.filter(e => !(e.taskId && listed.has(e.taskId)));
  const actions = {
    onChange: (id: string, c: boolean) => { if (!id.startsWith('pending-')) onToggleTask(date, id, c); },
    onDelete: (id: string) => { setTasks(prev => (prev || []).filter(t => t.id !== id)); onDeleteTask(date, id); },
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-bold tracking-widest uppercase mb-1" style={LABEL}>
        {date === today ? 'TODAY · ' : ''}{longDate(date).toUpperCase()}
        <span className="ml-2 text-gray-400 font-normal">{rows.filter(r => r.checked).length}/{rows.length} DONE</span>
      </div>

      {eventTiles.map(e => (
        <div key={e.id + e.date} className="rounded-2xl flex items-center gap-3 px-3" style={TILE}>
          <CalendarClock size={16} strokeWidth={2} aria-hidden style={{ flexShrink: 0, color: 'var(--color-ink-label)' }} />
          <div className="flex-1 min-w-0">
            <div className="text-sm leading-snug truncate font-semibold text-gray-800">{e.title.toUpperCase()}</div>
            <p className="text-xs mt-0.5 uppercase truncate text-gray-400">
              {eventWhen(e)}
            </p>
          </div>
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
          onAdded={cal => { setAddingEvent(false); onEventsChanged(cal); load(); onTasksChanged(date); }} />
      ) : (
        <div onClick={() => setAddingEvent(true)} role="button" className="rounded-2xl cursor-pointer flex items-center gap-3 px-3" style={TILE}>
          <span className="text-sm text-gray-400 uppercase">+ ADD EVENT</span>
          <span className="text-xs text-gray-400 uppercase ml-auto">GOOGLE CALENDAR</span>
        </div>
      ))}
      {!past && !addingEvent && (adding ? (
        <div className="rounded-2xl flex items-center gap-2 px-3" style={TILE}>
          <input value={text} onChange={e => setText(e.target.value.toUpperCase())} autoFocus
            onKeyDown={e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') { setAdding(false); setText(''); } }}
            placeholder="NEW TASK" aria-label="New task"
            className="flex-1 min-w-0 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all"
            style={{ background: 'rgba(255,255,255,0.8)', border: '1px solid rgba(0,0,0,0.08)' }} />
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

// "+ ADD EVENT": name, all day or start–end, place → a Google Calendar event on this day.
// Typed as-is (so it reads normally on the phone); shown in capitals here.
function EventForm({ date, onCancel, onAdded }: {
  date: string; onCancel: () => void; onAdded: (cal: CalendarData) => void;
}) {
  const [title, setTitle] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('10:00');
  const [location, setLocation] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const timesOk = allDay || (Boolean(start) && Boolean(end) && end > start);

  const save = async () => {
    if (!title.trim() || !timesOk || saving) return;
    setSaving(true); setError('');
    try {
      const r = await fetch('/api/calendar/add-event', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, title: title.trim(), allDay, start: allDay ? undefined : start, end: allDay ? undefined : end, location: location.trim() || undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Couldn’t add the event');
      onAdded(j.calendar);
    } catch (e) {
      // It may still have been made if Google was just slow — say so, so it isn't added twice.
      setError(`${(e as Error).message}. Check Google Calendar before trying again.`);
      setSaving(false);
    }
  };

  const field: React.CSSProperties = { background: 'rgba(255,255,255,0.8)', border: '1px solid rgba(0,0,0,0.08)' };
  const fieldCls = 'min-w-0 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all';
  return (
    <div className="rounded-2xl flex flex-col gap-2 p-3" style={{ ...glassTileStyle }}>
      <div className="flex items-center gap-2">
        <input value={title} onChange={e => setTitle(e.target.value)} autoFocus disabled={saving}
          onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') onCancel(); }}
          placeholder="EVENT NAME" aria-label="Event name" className={`flex-1 ${fieldCls}`} style={field} />
        <button onClick={onCancel} aria-label="Cancel" disabled={saving} className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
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
        {saving && <span className="text-xs text-gray-400 uppercase">SAVING TO GOOGLE CALENDAR — A FEW SECONDS</span>}
      </div>
    </div>
  );
}
