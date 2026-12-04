'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, MapPin, Plus, Check } from 'lucide-react';
import { glassButtonStyle, glassButtonPrimaryStyle, glassSelectedStyle } from '@/app/lib/theme';

// Body of the dashboard "Calendar" widget — a normal calendar app:
//   Month view (default) — Mon–Sun grid, event dots, today ringed. Tap a day to open it.
//   Year view            — 12 mini months; tap one to zoom back in. "Year" button or pinch.
//   Day panel            — that day's events plus its Daily To Do tasks, with an add-task box.
// Events come from GET /api/calendar (Google Calendar, synced every 30 min by
// apps-script/CalendarToTasks.js, ~3 months back to a year ahead). Events in the next
// 14 days are also added to the Daily To Do by that sync.

export type CalendarEvent = {
  id: string; title: string; date: string;
  start?: string; end?: string; allDay?: boolean; location?: string; calendar?: string;
};
export type CalendarData = { events: CalendarEvent[]; lastSync: string | null; error?: string } | null;
type DayTask = { id: string; text: string; checked?: boolean; isHeader?: boolean };

const PANEL: React.CSSProperties = { background: 'rgba(255,255,255,0.55)', border: '1px solid rgba(255,255,255,0.8)' };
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
function synced(iso: string | null) {
  if (!iso) return 'Not synced yet';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return mins < 1 ? 'Synced just now' : mins < 60 ? `Synced ${mins} min ago` : `Synced ${Math.round(mins / 60)} hr ago`;
}

export default function CalendarCard({ data, today, checked, onTasksChanged }: {
  data: CalendarData;
  today: string;
  checked: Record<string, string[]>;          // date → ticked task ids (same server state the To Do uses)
  onTasksChanged: (date: string) => void;     // refresh the dashboard after an add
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

  if (!data) return <div className="text-xs text-gray-400 py-6 text-center">Loading…</div>;
  if (data.error) return <div className="text-xs text-gray-400 py-6 text-center">Couldn’t load the calendar — try again shortly.</div>;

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
                <div className="text-[10px] uppercase tracking-widest mb-1" style={LABEL}>{name.slice(0, 3)}</div>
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
        <DayPanel key={selected} date={selected} today={today} events={byDay.get(selected) || []} checked={checked[selected] || []} onTasksChanged={onTasksChanged} />
      )}

      <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--color-ink-muted)' }}>
        <Clock size={10} aria-hidden /> {synced(data.lastSync)} · Google Calendar · events in the next 14 days are added to that day’s To Do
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
                  <span key={j} className="text-[9px] leading-tight truncate rounded px-1" style={{ background: 'rgba(0,0,0,0.05)', color: 'var(--color-ink-label)' }}>
                    {e.allDay ? '' : clock(e.start) + ' '}{e.title}
                  </span>
                ))}
                {evs.length > 2 && <span className="text-[9px] px-1" style={{ color: 'var(--color-ink-muted)' }}>+{evs.length - 2} more</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DayPanel({ date, today, events, checked, onTasksChanged }: {
  date: string; today: string; events: CalendarEvent[]; checked: string[]; onTasksChanged: (date: string) => void;
}) {
  const [tasks, setTasks] = useState<DayTask[] | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const past = date < today;

  const load = useCallback(() => {
    fetch(`/api/week-tasks?date=${date}&t=${Date.now()}`)
      .then(r => r.json())
      .then(d => setTasks(d.days?.[date]?.tasks || []))
      .catch(() => setTasks([]));
  }, [date]);
  useEffect(() => { load(); }, [load]); // keyed by date, so state starts fresh per day

  const add = async () => {
    const t = text.trim();
    if (!t || saving) return;
    setSaving(true);
    setTasks(prev => [...(prev || []), { id: `pending-${Date.now()}`, text: t }]);
    setText('');
    await fetch('/api/add-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, text: t, recurrence: 'once' }) }).catch(() => {});
    setSaving(false);
    load();
    onTasksChanged(date);
  };

  const ticked = new Set(checked);
  const realTasks = (tasks || []).filter(t => !t.isHeader);

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[10px] font-bold uppercase tracking-widest" style={{ fontFamily: 'var(--font-display)', color: 'var(--color-ink-label)' }}>
        {date === today ? 'Today · ' : ''}{longDate(date)}
      </div>

      {events.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {events.map(e => (
            <div key={e.id + e.date} className="rounded-2xl px-4 py-2.5 flex items-center gap-3" style={PANEL}>
              <div className="shrink-0 w-14 text-[11px] font-semibold tabular-nums leading-tight" style={{ color: 'var(--color-ink-label)' }}>
                {e.allDay ? 'All day' : <>{clock(e.start)}{e.end && <div className="font-normal" style={{ color: 'var(--color-ink-muted)' }}>{clock(e.end)}</div>}</>}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-gray-800 truncate">{e.title}</div>
                {e.location && (
                  <div className="flex items-center gap-1 text-[11px] truncate" style={{ color: 'var(--color-ink-muted)' }}>
                    <MapPin size={11} aria-hidden style={{ flexShrink: 0 }} /><span className="truncate">{e.location}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div>
        <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ fontFamily: 'var(--font-display)', color: 'var(--color-ink-muted)' }}>To Do</div>
        {tasks === null ? (
          <div className="text-xs text-gray-400 py-2">Loading…</div>
        ) : realTasks.length === 0 && events.length === 0 ? (
          <div className="rounded-2xl px-4 py-3 text-xs text-gray-400" style={PANEL}>Nothing on this day.</div>
        ) : (
          <div className="flex flex-col gap-1">
            {realTasks.map(t => {
              const done = ticked.has(t.id) || Boolean(t.checked);
              return (
                <div key={t.id} className="flex items-center gap-2 rounded-xl px-3 py-2" style={PANEL}>
                  <span className="shrink-0 w-4 h-4 rounded flex items-center justify-center"
                    style={{ background: done ? 'var(--color-brand-peach)' : 'rgba(255,255,255,0.6)', border: done ? '1.5px solid var(--color-brand-peach)' : '1.5px solid rgba(0,0,0,0.15)' }}>
                    {done && <Check size={10} strokeWidth={3} aria-hidden />}
                  </span>
                  <span className={`text-sm truncate ${done ? 'line-through text-gray-400' : 'text-gray-800'} ${t.id.startsWith('pending-') ? 'opacity-60' : ''}`}>{t.text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {!past && (
        <div className="flex items-center gap-2">
          <input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }}
            placeholder={`ADD TASK FOR ${longDate(date).toUpperCase()}`} aria-label="New task"
            className="flex-1 min-w-0 text-sm px-3 py-2 rounded-xl focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)]"
            style={{ background: 'rgba(255,255,255,0.8)', border: '1px solid rgba(0,0,0,0.08)' }} />
          <button onClick={add} disabled={!text.trim() || saving} className="disabled:opacity-40 flex items-center gap-1"
            style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}><Plus size={14} aria-hidden /> ADD</button>
        </div>
      )}
    </div>
  );
}
