import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { requireSession } from '@/app/lib/auth';
import { melbNowDate } from '@/app/lib/melbTime';

// "+ ADD EVENT" → type it in plain English ("Coffee with supplier Tue 2pm at the café")
// → { title, date, allDay, start, end, location } to fill in the event form. Nothing is
// saved here; the form still goes through /api/calendar/add-event when you tap ADD.

export const maxDuration = 60;

const EventSchema = z.object({
  title: z.string().describe('Short event name, without the date, time or place'),
  date: z.string().describe('YYYY-MM-DD'),
  allDay: z.boolean(),
  start: z.string().nullable().describe('HH:mm, 24-hour; null when all day'),
  end: z.string().nullable().describe('HH:mm, 24-hour; null when all day'),
  location: z.string().nullable().describe('Place, or null if none given'),
});

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const HM = /^\d{2}:\d{2}$/;

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  let b: { text?: unknown; date?: unknown };
  try { b = await req.json(); } catch { return NextResponse.json({ ok: false, error: 'invalid JSON' }, { status: 400 }); }
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, 300) : '';
  if (!text) return NextResponse.json({ ok: false, error: 'Type the event first' }, { status: 400 });
  // The day you opened, used when the sentence doesn't name one.
  const dayOpen = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : null;

  const now = melbNowDate();
  const today = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const todayLong = `${DAYS[now.getUTCDay()]} ${now.getUTCDate()} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()}`;

  const client = new Anthropic();
  try {
    const response = await client.beta.messages.parse({
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaZodOutputFormat(EventSchema) },
      system: [
        `You turn one sentence into a calendar event for a café owner in Melbourne, Australia.`,
        `Today is ${todayLong} (${today}).${dayOpen ? ` If the sentence names no day, use ${dayOpen}.` : ' If the sentence names no day, use today.'}`,
        `A weekday name means the next one on or after today ("Tue" on a Tuesday means today). "Next <weekday>" means the one in the following week.`,
        `Dates are Australian (day before month: 3/4 is 3 April).`,
        `Times are 24-hour HH:mm. "2pm" → 14:00, "noon" → 12:00. With a start but no end or length, end one hour after the start.`,
        `With no time at all, it is all day: allDay true, start and end null.`,
        `Title: short and natural, in the user's words, without the day, time or place (e.g. "Coffee with supplier").`,
        `Location: just the place as written (e.g. "the café"), or null.`,
      ].join('\n'),
      messages: [{ role: 'user', content: text }],
    });
    if (response.stop_reason === 'refusal' || !response.parsed_output) {
      return NextResponse.json({ ok: false, error: 'Couldn’t read that — fill the event in below' }, { status: 422 });
    }
    const e = response.parsed_output;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : (dayOpen || today);
    const allDay = e.allDay || !e.start || !HM.test(e.start);
    return NextResponse.json({
      ok: true,
      event: {
        title: e.title.trim().slice(0, 120),
        date,
        allDay,
        start: allDay ? null : e.start,
        end: allDay ? null : (e.end && HM.test(e.end) ? e.end : null),
        location: e.location?.trim().slice(0, 200) || null,
      },
    });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return NextResponse.json({ ok: false, error: 'Busy — try again in a moment' }, { status: 429 });
    if (err instanceof Anthropic.APIError) return NextResponse.json({ ok: false, error: `Couldn’t read that (${err.status ?? 'error'})` }, { status: 502 });
    return NextResponse.json({ ok: false, error: 'Couldn’t read that — fill the event in below' }, { status: 502 });
  }
}
