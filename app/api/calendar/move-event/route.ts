import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';

// Dragging an event to another day in the Calendar widget → moves it in Google Calendar,
// keeping its times. Goes through the Apps Script web app (AddProduct.js doPost, action
// 'calendarMove' → ctMoveEventAction_ in CalendarToTasks.js), which moves the event and runs
// the sync, so its Daily To Do task moves too. The widget reloads /api/calendar afterwards.
// Not movable here: shared iCloud events ("ics:…"), public holidays / special days
// ("hol:…", "special:…") and repeating events (answered with { recurring: true }).
//
// Env: ADD_PRODUCT_WEBAPP_URL + ADD_PRODUCT_SECRET (same web app as Add Product).

export const maxDuration = 120; // the web app may wait for a sync already running

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const url = process.env.ADD_PRODUCT_WEBAPP_URL;
  const secret = process.env.ADD_PRODUCT_SECRET;
  if (!url || !secret) return NextResponse.json({ ok: false, error: 'Calendar web app not configured' }, { status: 500 });

  let b: { id?: unknown; date?: unknown; to?: unknown };
  try { b = await req.json(); } catch { return NextResponse.json({ ok: false, error: 'invalid JSON' }, { status: 400 }); }
  const id = typeof b.id === 'string' ? b.id.slice(0, 200) : '';
  const date = typeof b.date === 'string' && DAY.test(b.date) ? b.date : '';
  const to = typeof b.to === 'string' && DAY.test(b.to) ? b.to : '';
  if (!id || !date || !to) return NextResponse.json({ ok: false, error: 'id, date and to required' }, { status: 400 });
  if (id.startsWith('hol:') || id.startsWith('special:')) return NextResponse.json({ ok: false, error: 'Holidays can’t be moved' }, { status: 400 });
  if (id.startsWith('ics:')) return NextResponse.json({ ok: false, shared: true, error: 'Shared calendar events can only be moved by whoever shared them' }, { status: 400 });

  const r = await fetch(`${url}?secret=${encodeURIComponent(secret)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'follow',
    body: JSON.stringify({ action: 'calendarMove', id, date, to }),
  }).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  if (!j?.ok) {
    return NextResponse.json({ ok: false, recurring: !!j?.recurring, error: j?.error || `Google Calendar didn’t respond (${r?.status ?? 'network'})` }, { status: 502 });
  }
  return NextResponse.json({ ok: true, moved: !!j.moved });
}
