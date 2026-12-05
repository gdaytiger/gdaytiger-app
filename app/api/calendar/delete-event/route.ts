import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { readOsBlock } from '@/app/lib/osBlocks';
import { melbNowDate } from '@/app/lib/melbTime';

// Deleting a calendar event in TigerOS (Daily To Do or Calendar widget) → deletes it from
// Google Calendar too (that day's occurrence only, for repeating events).
//
// Goes through the Apps Script web app (AddProduct.js doPost, action 'calendarDelete'
// → ctDeleteEventAction_ in CalendarToTasks.js), which deletes the event and runs the sync
// straight away, so its To Do task is removed too. We send back the fresh feed.
// Shared iCloud events (ids "ics:…") can't be deleted — answered with { shared: true }.
//
// Env: ADD_PRODUCT_WEBAPP_URL + ADD_PRODUCT_SECRET (same web app as Add Product).

export const maxDuration = 120; // the web app may wait for a sync already running

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const url = process.env.ADD_PRODUCT_WEBAPP_URL;
  const secret = process.env.ADD_PRODUCT_SECRET;
  if (!url || !secret) return NextResponse.json({ ok: false, error: 'Calendar web app not configured' }, { status: 500 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return NextResponse.json({ ok: false, error: 'invalid JSON' }, { status: 400 }); }
  const id = typeof b?.id === 'string' ? b.id.slice(0, 200) : '';
  const date = typeof b?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : '';
  if (!id || !date) return NextResponse.json({ ok: false, error: 'id and date required' }, { status: 400 });
  if (id.startsWith('hol:')) return NextResponse.json({ ok: false, error: 'Public holidays can’t be deleted' }, { status: 400 });
  if (id.startsWith('ics:')) return NextResponse.json({ ok: false, shared: true, error: 'Shared calendar events can only be removed by whoever shared them' }, { status: 400 });

  const r = await fetch(`${url}?secret=${encodeURIComponent(secret)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'follow',
    body: JSON.stringify({ action: 'calendarDelete', id, date }),
  }).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  if (!j?.ok) {
    return NextResponse.json({ ok: false, error: j?.error || `Google Calendar didn’t respond (${r?.status ?? 'network'})` }, { status: 502 });
  }

  const state = await readOsBlock<{ events?: unknown[]; lastSync?: string }>('calendar_feed');
  const d = melbNowDate();
  const today = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  return NextResponse.json({ ok: true, deleted: j.deleted, calendar: { events: state?.events || [], lastSync: state?.lastSync || null, today } });
}
