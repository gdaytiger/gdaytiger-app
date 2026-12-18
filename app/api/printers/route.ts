import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { sb } from '@/app/lib/taskStore';

// Docket printers (Front 192.168.1.103, Kitchen 192.168.1.114) — via the print
// service on tiger-srv (CT 102, /opt/stacks/printer). TigerOS can't reach the café
// network, so it only writes to Supabase: print_jobs is the queue the server polls
// every 3s, print_schedules are the timed reminders/staff jobs the server fires.
// The server writes app_data 'printer_heartbeat' every minute (online indicator).

const PRINTERS = ['front', 'kitchen', 'both'] as const;
type Printer = typeof PRINTERS[number];
const isPrinter = (p: unknown): p is Printer => typeof p === 'string' && (PRINTERS as readonly string[]).includes(p);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  try {
    const [jobs, schedules, beat] = await Promise.all([
      sb('print_jobs?select=id,created_at,printer,title,message,big,source,status,error,printed_at,attempts&order=created_at.desc&limit=15'),
      sb('print_schedules?select=*&order=sort_order,created_at'),
      sb('app_data?key=eq.printer_heartbeat&select=data'),
    ]);
    return NextResponse.json({ jobs, schedules, heartbeat: beat?.[0]?.data ?? null });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const b = await req.json().catch(() => ({}));
  try {
    switch (b.action) {
      case 'send': {
        const message = String(b.message || '').trim().slice(0, 1000);
        if (!message || !isPrinter(b.printer)) return NextResponse.json({ error: 'Message and printer required' }, { status: 400 });
        const [job] = await sb('print_jobs', { method: 'POST', body: {
          printer: b.printer, message, big: !!b.big, source: 'manual',
          title: String(b.title || '').trim().slice(0, 22) || null,
          sender: String(b.sender || '').trim().slice(0, 30) || null,
        } });
        return NextResponse.json({ job });
      }
      case 'retry': {
        await sb(`print_jobs?id=eq.${encodeURIComponent(String(b.id))}`, { method: 'PATCH', prefer: 'return=minimal',
          body: { status: 'queued', attempts: 0, error: null, not_before: new Date().toISOString(), created_at: new Date().toISOString() } });
        return NextResponse.json({ ok: true });
      }
      case 'printNow': {
        // Print a reminder immediately (test / one-off) — same docket as the timed one.
        const [s] = await sb(`print_schedules?id=eq.${encodeURIComponent(String(b.id))}&select=*`);
        if (!s) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        const body = (s.body || '').trim();
        await sb('print_jobs', { method: 'POST', prefer: 'return=minimal', body: {
          printer: s.printer, source: 'schedule', schedule_id: s.id,
          title: body ? s.title : 'REMINDER', message: body || s.title, big: body ? false : s.big,
        } });
        return NextResponse.json({ ok: true });
      }
      case 'saveSchedule': {
        const s = b.schedule || {};
        const title = String(s.title || '').trim().toUpperCase().slice(0, 60);
        const times = (Array.isArray(s.times) ? s.times : []).map(String).filter((t: string) => TIME_RE.test(t));
        const days = (Array.isArray(s.days) ? s.days : []).map(Number).filter((d: number) => d >= 0 && d <= 6);
        if (!title || !times.length || !days.length || !isPrinter(s.printer))
          return NextResponse.json({ error: 'Needs a title, at least one time, at least one day and a printer' }, { status: 400 });
        const row = {
          title, times: [...new Set(times)].sort(), days: [...new Set(days)].sort(),
          body: String(s.body || '').trim().slice(0, 1500) || null,
          printer: s.printer, big: !!s.big, active: s.active !== false, updated_at: new Date().toISOString(),
        };
        const [saved] = s.id
          ? await sb(`print_schedules?id=eq.${encodeURIComponent(String(s.id))}`, { method: 'PATCH', body: row })
          : await sb('print_schedules', { method: 'POST', body: row });
        return NextResponse.json({ schedule: saved });
      }
      case 'toggleSchedule': {
        await sb(`print_schedules?id=eq.${encodeURIComponent(String(b.id))}`, { method: 'PATCH', prefer: 'return=minimal',
          body: { active: !!b.active, updated_at: new Date().toISOString() } });
        return NextResponse.json({ ok: true });
      }
      case 'deleteSchedule': {
        await sb(`print_schedules?id=eq.${encodeURIComponent(String(b.id))}`, { method: 'DELETE', prefer: 'return=minimal' });
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 });
  }
}
