import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { readOsBlock } from '@/app/lib/osBlocks';
import { melbNowDate } from '@/app/lib/melbTime';

// "+ ADD EVENT" in the Calendar widget → a new event in Jonathan's Google Calendar.
//
// Goes through the existing Apps Script web app (AddProduct.js doPost, action 'calendarEvent'
// → ctAddEventAction_ in CalendarToTasks.js), which creates the event and then runs the
// calendar sync straight away — so the event is already in calendar_feed (and, if it's in the
// next 14 days, on the Daily To Do) by the time this returns. We send back the fresh feed.
//
// Env: ADD_PRODUCT_WEBAPP_URL + ADD_PRODUCT_SECRET (same web app as Add Product).

export const maxDuration = 120; // the web app may wait for a sync already running

const HM = /^\d{1,2}:\d{2}$/;

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const url = process.env.ADD_PRODUCT_WEBAPP_URL;
  const secret = process.env.ADD_PRODUCT_SECRET;
  if (!url || !secret) return NextResponse.json({ ok: false, error: 'Calendar web app not configured' }, { status: 500 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return NextResponse.json({ ok: false, error: 'invalid JSON' }, { status: 400 }); }
  const title = typeof b?.title === 'string' ? b.title.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  const date = typeof b?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : '';
  const allDay = Boolean(b?.allDay) || !HM.test(b?.start || '');
  const start = allDay ? undefined : b.start as string;
  const end = allDay ? undefined : (HM.test(b?.end || '') ? b.end as string : undefined);
  const location = typeof b?.location === 'string' ? b.location.trim().slice(0, 200) || undefined : undefined;
  if (!title) return NextResponse.json({ ok: false, error: 'Give the event a name' }, { status: 400 });
  if (!date) return NextResponse.json({ ok: false, error: 'date required' }, { status: 400 });
  if (start && end && end.padStart(5, '0') <= start.padStart(5, '0')) return NextResponse.json({ ok: false, error: 'End time must be after the start' }, { status: 400 });

  const r = await fetch(`${url}?secret=${encodeURIComponent(secret)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'follow',
    body: JSON.stringify({ action: 'calendarEvent', title, date, allDay, start, end, location }),
  }).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  if (!j?.ok) {
    return NextResponse.json({ ok: false, error: j?.error || `Google Calendar didn’t respond (${r?.status ?? 'network'})` }, { status: 502 });
  }

  const state = await readOsBlock<{ events?: unknown[]; lastSync?: string }>('calendar_feed');
  const d = melbNowDate();
  const today = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  return NextResponse.json({ ok: true, id: j.id, calendar: { events: state?.events || [], lastSync: state?.lastSync || null, today } });
}
