'use client';

import React from 'react';
import { Clock, MapPin } from 'lucide-react';

// Body of the dashboard "Calendar" widget. Fed by GET /api/calendar, which holds the
// next 14 days synced from Google Calendar by apps-script/CalendarToTasks.js (every
// 30 min). Each event is also added to the Daily To Do on its day by that sync.

export type CalendarEvent = {
  id: string; title: string; date: string;
  start?: string; end?: string; allDay?: boolean; location?: string; calendar?: string;
};
export type CalendarData = { events: CalendarEvent[]; lastSync: string | null; error?: string } | null;

const PANEL: React.CSSProperties = { background: 'rgba(255,255,255,0.55)', border: '1px solid rgba(255,255,255,0.8)' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const clock = (hhmm?: string) => {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
};
const addDays = (s: string, n: number) => {
  const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
function dayLabel(date: string, today: string) {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  const d = new Date(date + 'T00:00:00Z');
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
function synced(iso: string | null) {
  if (!iso) return 'Not synced yet';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return mins < 1 ? 'Synced just now' : mins < 60 ? `Synced ${mins} min ago` : `Synced ${Math.round(mins / 60)} hr ago`;
}

export default function CalendarCard({ data, today }: { data: CalendarData; today: string }) {
  if (!data) return <div className="text-xs text-gray-400 py-6 text-center">Loading…</div>;
  if (data.error) return <div className="text-xs text-gray-400 py-6 text-center">Couldn’t load the calendar — try again shortly.</div>;

  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of data.events) byDay.set(e.date, [...(byDay.get(e.date) || []), e]);
  if (!byDay.has(today)) byDay.set(today, []);
  const days = [...byDay.keys()].sort();

  return (
    <div className="flex flex-col gap-4">
      {days.map(date => (
        <div key={date}>
          <div className="text-[10px] font-bold uppercase tracking-widest mb-2"
            style={{ fontFamily: 'var(--font-display)', color: date === today ? 'var(--color-ink-label)' : 'var(--color-ink-muted)' }}>
            {dayLabel(date, today)}
          </div>
          {byDay.get(date)!.length === 0 ? (
            <div className="rounded-2xl px-4 py-3 text-xs text-gray-400" style={PANEL}>Nothing booked.</div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {byDay.get(date)!.map(e => (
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
        </div>
      ))}
      <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--color-ink-muted)' }}>
        <Clock size={10} aria-hidden /> {synced(data.lastSync)} · Google Calendar, next 14 days · each event is also on its day’s To Do
      </div>
    </div>
  );
}
