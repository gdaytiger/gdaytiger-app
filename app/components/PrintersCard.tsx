'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check, X, RotateCcw, Pencil, Trash2, Plus, Clock, Printer as PrinterIcon, Hourglass, TriangleAlert } from 'lucide-react';
import { glassButtonStyle, glassButtonPrimaryStyle, glassSelectedStyle } from '@/app/lib/theme';

// Printers widget — send a message to the docket printers, and manage timed
// reminders / staff jobs (e.g. ROTATE PANINIS 10:00 + 12:00, packdown lists).
// Writes to Supabase via /api/printers; the print service on tiger-srv does the printing.

type PrinterKey = 'front' | 'kitchen' | 'both';
type Job = { id: string; created_at: string; printer: PrinterKey; title: string | null; message: string; source: 'manual' | 'schedule'; status: 'queued' | 'printed' | 'failed'; error: string | null; attempts: number };
type Schedule = { id?: string; title: string; body: string | null; printer: PrinterKey; times: string[]; days: number[]; big: boolean; active: boolean };
type Heartbeat = { at: string; printers?: Record<string, { ok: boolean; at: string; error?: string }> } | null;

const PRINTER_LABEL: Record<PrinterKey, string> = { front: 'Front', kitchen: 'Kitchen', both: 'Both' };
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const label: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: '10px', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--color-ink-label)' };
const box: React.CSSProperties = { background: 'var(--surface-inset)', borderRadius: '16px', padding: '12px 14px' };
const field: React.CSSProperties = { background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)', borderRadius: '12px', padding: '10px 12px', width: '100%', fontSize: '15px' };
const btnPrimary: React.CSSProperties = { ...glassButtonStyle, ...glassButtonPrimaryStyle };
const chip = (on: boolean): React.CSSProperties => (on ? { ...glassButtonStyle, ...glassSelectedStyle } : glassButtonStyle);
const iconBtn: React.CSSProperties = { background: 'none', border: 0, padding: 4, color: 'var(--color-ink-muted)', cursor: 'pointer' };

const fmtTime = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
};
const fmtDays = (d: number[]) => {
  const s = [...d].sort().join(',');
  if (s === '0,1,2,3,4,5,6') return 'Every day';
  if (s === '1,2,3,4,5') return 'Mon–Fri';
  if (s === '0,6') return 'Weekends';
  return [...d].sort().map(i => DAY_NAMES[i]).join(' ');
};
const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
};
const blank = (): Schedule => ({ title: '', body: '', printer: 'front', times: ['10:00'], days: [0, 1, 2, 3, 4, 5, 6], big: true, active: true });

async function api(body: object) {
  const r = await fetch('/api/printers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Failed');
  return j;
}

function PrinterChips({ value, onChange }: { value: PrinterKey; onChange: (p: PrinterKey) => void }) {
  return (
    <div className="flex gap-2">
      {(['front', 'kitchen', 'both'] as const).map(p => (
        <button key={p} type="button" style={{ ...chip(value === p), flex: 1 }} onClick={() => onChange(p)}>{PRINTER_LABEL[p]}</button>
      ))}
    </div>
  );
}

export default function PrintersCard({ active, onStatus }: { active: boolean; onStatus?: (s: { offline: boolean; failed: number }) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [beat, setBeat] = useState<Heartbeat>(null);
  const [loaded, setLoaded] = useState(false);
  const [health, setHealth] = useState({ offline: false, failed: 0 });
  const [msg, setMsg] = useState('');
  const [printer, setPrinter] = useState<PrinterKey>('both');
  const [big, setBig] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [newTime, setNewTime] = useState('');

  const load = useCallback(() => {
    fetch('/api/printers').then(r => r.json()).then(d => {
      if (d.error) return;
      const now = Date.now();
      const hb: Heartbeat = d.heartbeat || null;
      const js: Job[] = d.jobs || [];
      setJobs(js); setSchedules(d.schedules || []); setBeat(hb); setLoaded(true);
      setHealth({
        offline: !hb?.at || now - new Date(hb.at).getTime() > 3 * 60 * 1000,
        failed: js.filter(j => j.status === 'failed' && now - new Date(j.created_at).getTime() < 12 * 3600 * 1000).length,
      });
    }).catch(() => {});
  }, []);

  useEffect(() => { load(); }, [load]);
  // Poll faster while something is waiting to print, slower otherwise; only while open.
  const waiting = jobs.some(j => j.status === 'queued');
  useEffect(() => {
    if (!active) return;
    const t = setInterval(load, waiting ? 2500 : 20000);
    return () => clearInterval(t);
  }, [active, waiting, load]);

  const offline = loaded && health.offline;
  useEffect(() => { if (loaded) onStatus?.(health); }, [loaded, health, onStatus]);

  async function send() {
    if (!msg.trim()) return;
    setSending(true); setNote(null);
    try {
      await api({ action: 'send', message: msg, printer, big });
      setMsg(''); setNote(offline ? 'Queued — the server looks offline, it’ll print when it’s back (within 30 min)' : 'Sent ✓');
      load();
    } catch (e) { setNote(`Couldn’t send (${e instanceof Error ? e.message : 'error'})`); }
    setSending(false);
  }

  async function saveSchedule() {
    if (!editing) return;
    try {
      await api({ action: 'saveSchedule', schedule: editing });
      setEditing(null); setNote('Reminder saved ✓'); load();
    } catch (e) { setNote(e instanceof Error ? e.message : 'Couldn’t save'); }
  }

  const act = async (body: object, ok: string) => {
    try { await api(body); setNote(ok); load(); } catch (e) { setNote(e instanceof Error ? e.message : 'Failed'); }
  };

  return (
    <div className="flex flex-col gap-3" style={{ padding: '4px 2px 12px' }}>
      {/* Server status */}
      {loaded && (
        <div className="text-xs flex items-center gap-1.5" style={{ color: offline ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
          {offline ? <TriangleAlert size={13} strokeWidth={2.25} aria-hidden /> : <Check size={13} strokeWidth={2.5} aria-hidden />}
          {offline ? `Print server offline${beat?.at ? ` (last seen ${ago(beat.at)})` : ''} — messages will wait` : 'Print server online'}
        </div>
      )}

      {/* Send a message */}
      <div style={box} className="flex flex-col gap-2.5">
        <div style={label}>Send a message</div>
        <textarea value={msg} onChange={e => setMsg(e.target.value)} rows={3} maxLength={1000} placeholder="e.g. 86 banana bread"
          style={{ ...field, resize: 'vertical' }}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} />
        <PrinterChips value={printer} onChange={setPrinter} />
        <div className="flex items-center gap-2">
          <button type="button" style={chip(big)} onClick={() => setBig(!big)}>Large text</button>
          <button type="button" style={{ ...btnPrimary, marginLeft: 'auto', minWidth: 96 }} disabled={sending || !msg.trim()} onClick={send}
            className="disabled:opacity-40 inline-flex items-center justify-center gap-1.5">
            <PrinterIcon size={15} strokeWidth={2.25} aria-hidden />{sending ? 'Sending…' : 'Print'}
          </button>
        </div>
      </div>

      {note && <div className="text-sm font-semibold" style={{ color: 'var(--color-ink-label)' }}>{note}</div>}

      {/* Reminders / staff jobs */}
      <div style={box} className="flex flex-col gap-2">
        <div className="flex items-center">
          <div style={label}>Reminders &amp; staff jobs</div>
          {!editing && (
            <button type="button" style={{ ...glassButtonStyle, marginLeft: 'auto' }} className="inline-flex items-center gap-1" onClick={() => { setEditing(blank()); setNewTime(''); }}>
              <Plus size={14} strokeWidth={2.25} aria-hidden />Add
            </button>
          )}
        </div>

        {schedules.length === 0 && !editing && <div className="text-sm" style={{ color: 'var(--color-ink-muted)' }}>No reminders yet.</div>}

        {schedules.map(s => (
          <div key={s.id} className="flex items-start gap-2 py-1.5" style={{ borderTop: '1px solid var(--line-neutral)', opacity: s.active ? 1 : 0.5 }}>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold truncate">{s.title}</div>
              <div className="text-xs flex items-center gap-1" style={{ color: 'var(--color-ink-muted)' }}>
                <Clock size={11} strokeWidth={2.25} aria-hidden />
                {s.times.map(fmtTime).join(', ')} · {fmtDays(s.days)} · {PRINTER_LABEL[s.printer]}{s.body ? ` · ${s.body.split('\n').filter(Boolean).length} lines` : ''}
              </div>
            </div>
            <button type="button" style={chip(s.active)} onClick={() => act({ action: 'toggleSchedule', id: s.id, active: !s.active }, s.active ? 'Paused' : 'On ✓')}>{s.active ? 'On' : 'Off'}</button>
            <button type="button" style={iconBtn} title="Print now" aria-label="Print now" onClick={() => act({ action: 'printNow', id: s.id }, 'Printing now ✓')}><PrinterIcon size={16} strokeWidth={2} /></button>
            <button type="button" style={iconBtn} title="Edit" aria-label="Edit" onClick={() => { setEditing({ ...s, body: s.body || '' }); setNewTime(''); }}><Pencil size={16} strokeWidth={2} /></button>
          </div>
        ))}

        {editing && (
          <div className="flex flex-col gap-2.5 pt-2" style={{ borderTop: '1px solid var(--line-neutral)' }}>
            <input value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value.toUpperCase() })} placeholder="TITLE — e.g. ROTATE PANINIS" style={{ ...field, textTransform: 'uppercase' }} autoFocus />
            <textarea value={editing.body || ''} onChange={e => setEditing({ ...editing, body: e.target.value })} rows={3}
              placeholder={'Optional list — one job per line, start with "- " for a tick box\n- Wipe benches\n- Empty bins'} style={{ ...field, resize: 'vertical' }} />
            <div>
              <div style={{ ...label, marginBottom: 6 }}>Times</div>
              <div className="flex flex-wrap items-center gap-2">
                {editing.times.map(t => (
                  <span key={t} style={glassButtonStyle} className="inline-flex items-center gap-1">
                    {fmtTime(t)}
                    <button type="button" aria-label={`Remove ${t}`} style={{ ...iconBtn, padding: 0 }} onClick={() => setEditing({ ...editing, times: editing.times.filter(x => x !== t) })}><X size={13} strokeWidth={2.5} /></button>
                  </span>
                ))}
                <input type="time" value={newTime} onChange={e => setNewTime(e.target.value)} style={{ ...field, width: 'auto', padding: '6px 8px' }} aria-label="Add a time" />
                <button type="button" style={glassButtonStyle} disabled={!newTime} className="disabled:opacity-40"
                  onClick={() => { if (newTime && !editing.times.includes(newTime)) setEditing({ ...editing, times: [...editing.times, newTime].sort() }); setNewTime(''); }}>Add time</button>
              </div>
            </div>
            <div>
              <div style={{ ...label, marginBottom: 6 }}>Days</div>
              <div className="flex gap-1.5">
                {DAYS.map((d, i) => {
                  const on = editing.days.includes(i);
                  return <button key={i} type="button" aria-label={DAY_NAMES[i]} aria-pressed={on} style={{ ...chip(on), flex: 1, paddingLeft: 0, paddingRight: 0 }}
                    onClick={() => setEditing({ ...editing, days: on ? editing.days.filter(x => x !== i) : [...editing.days, i] })}>{d}</button>;
                })}
              </div>
            </div>
            <PrinterChips value={editing.printer} onChange={p => setEditing({ ...editing, printer: p })} />
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" style={chip(editing.big)} onClick={() => setEditing({ ...editing, big: !editing.big })} title="Large text when there's no list">Large text</button>
              {editing.id && (
                <button type="button" style={iconBtn} aria-label="Delete reminder" title="Delete"
                  onClick={() => { if (confirm(`Delete “${editing.title}”?`)) { act({ action: 'deleteSchedule', id: editing.id }, 'Deleted'); setEditing(null); } }}>
                  <Trash2 size={16} strokeWidth={2} />
                </button>
              )}
              <button type="button" style={{ ...glassButtonStyle, marginLeft: 'auto' }} onClick={() => setEditing(null)}>Cancel</button>
              <button type="button" style={btnPrimary} disabled={!editing.title.trim() || !editing.times.length || !editing.days.length} className="disabled:opacity-40" onClick={saveSchedule}>Save</button>
            </div>
          </div>
        )}
      </div>

      {/* Recent prints */}
      {jobs.length > 0 && (
        <div style={box} className="flex flex-col gap-1">
          <div style={{ ...label, marginBottom: 4 }}>Recent</div>
          {jobs.slice(0, 10).map(j => (
            <div key={j.id} className="flex items-center gap-2 text-sm py-0.5">
              <span style={{ flexShrink: 0, color: j.status === 'failed' ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
                {j.status === 'printed' ? <Check size={14} strokeWidth={2.5} aria-label="Printed" /> : j.status === 'failed' ? <X size={14} strokeWidth={2.5} aria-label="Failed" /> : <Hourglass size={14} strokeWidth={2.25} aria-label="Waiting" />}
              </span>
              <span className="flex-1 min-w-0 truncate" title={j.error || undefined}>
                {j.source === 'schedule' && j.title && j.title !== 'REMINDER' ? j.title : j.message.split('\n')[0]}
              </span>
              <span className="text-xs shrink-0" style={{ color: 'var(--color-ink-muted)' }}>{PRINTER_LABEL[j.printer]} · {ago(j.created_at)}</span>
              {j.status === 'failed' && (
                <button type="button" style={iconBtn} title={`Retry — ${j.error || 'failed'}`} aria-label="Retry" onClick={() => act({ action: 'retry', id: j.id }, 'Retrying…')}><RotateCcw size={14} strokeWidth={2.25} /></button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
