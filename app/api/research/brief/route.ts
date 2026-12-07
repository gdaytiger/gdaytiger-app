import { NextRequest, NextResponse, after } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { getRole } from '@/app/lib/auth';
import { readOsBlock, readOsBlocks, writeOsBlock } from '@/app/lib/osBlocks';
import { melbNowDate } from '@/app/lib/melbTime';

// Research stage 3 — Trend Radar + "This week's post ideas" (Socials → Research).
//
//   1. Trend Radar: Claude searches the web for what's trending in Australian cafés right now
//      (drinks, food, social formats) and what's on around Phillip Island in the next fortnight.
//      → `research_trends` block (trends + source links).
//   2. Brief: Claude reads the trends AND the other agents' latest results (Sales Movers,
//      Review Miner, Search Terms, calendar) and writes 5 post ideas for the week.
//      → `research_brief` block.
//
// POST — Apps Script Scheduler (apps-script/ResearchBrief.js, Mondays 6:30am, Bearer CRON_SECRET)
//        or the "Run now" button (owner session). Answers 202 straight away and does the work
//        after the response (web search can take a few minutes; the caller can't wait that long).
// If a run fails, the last good results stay and the blocks get `error` + `failedAt`.

export const maxDuration = 300;

const MODEL = 'claude-opus-5-5';
const DAY = 86_400_000;

type Trend = { title: string; why: string; forUs: string; source: string };
type Idea = { day: string; format: string; title: string; hook: string; caption: string; why: string };

const ymd = (d: Date) => d.toISOString().slice(0, 10);

// ─── 1. Trend Radar ─────────────────────────────────────────────────────────────
async function trendRadar(client: Anthropic, today: string): Promise<{ notes: string; sources: { title: string; url: string }[] }> {
  const prompt = [
    `Today is ${today}. You're researching for G'Day Tiger, a busy specialty café in Cowes, Phillip Island (Victoria, Australia).`,
    'It serves specialty coffee (lots of iced coffee in summer), toasties, sangas, breakfast (bacon & egg rolls) and baked goods,',
    'and posts daily Instagram stories.',
    '',
    'Search the web and find:',
    '1. What is trending RIGHT NOW (the last few weeks) in Australian cafés and coffee: drinks, food, flavours, menu ideas.',
    '2. Social media formats and content ideas that are working for cafés on Instagram / TikTok at the moment.',
    '3. What is on in and around Phillip Island / Cowes / Bass Coast in the next two weeks (events, festivals, school holidays,',
    '   the summer season) that would bring people in.',
    '',
    'Report 6–8 findings as short plain notes. For each: what it is, the evidence (where you saw it, how recent),',
    'and how G\'Day Tiger could use it. Skip anything you could only find older than ~2 months. Use Australian English.',
  ].join('\n');

  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: prompt }];
  let res: Anthropic.Message | null = null;
  for (let i = 0; i < 4; i++) {                       // pause_turn: send the turn back unchanged to resume
    res = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 8,
        user_location: { type: 'approximate', city: 'Cowes', region: 'Victoria', country: 'AU', timezone: 'Australia/Melbourne' } }],
      messages,
    });
    if (res.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: res.content });
  }
  if (!res || res.stop_reason !== 'end_turn') throw new Error(`Trend search stopped early (${res?.stop_reason ?? 'no reply'})`);

  // The notes are the last text Claude wrote; sources come from its citations.
  const all = messages.slice(1).flatMap(m => (Array.isArray(m.content) ? m.content : [])).concat(res.content as never[]) as Anthropic.ContentBlock[];
  const notes = all.filter((b): b is Anthropic.TextBlock => b.type === 'text').map(b => b.text).join('').trim();
  const seen = new Set<string>(), sources: { title: string; url: string }[] = [];
  for (const b of all) {
    if (b.type !== 'text') continue;
    for (const c of b.citations || []) {
      if (c.type === 'web_search_result_location' && !seen.has(c.url)) { seen.add(c.url); sources.push({ title: c.title || c.url, url: c.url }); }
    }
  }
  if (!notes) throw new Error('Trend search returned no notes');
  return { notes, sources };
}

// ─── 2. Brief (structured) ─────────────────────────────────────────────────────
const STR = { type: 'string' } as const;
const BRIEF_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['headline', 'trends', 'ideas'],
  properties: {
    headline: { type: 'string', description: 'one sentence: the single most useful thing to know this week' },
    trends: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'why', 'forUs', 'source'],
      properties: { title: STR, why: { type: 'string', description: 'evidence it is trending, one sentence' },
        forUs: { type: 'string', description: "how G'Day Tiger could use it, one sentence" },
        source: { type: 'string', description: 'URL of the best source from the notes, or empty' } } } },
    ideas: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['day', 'format', 'title', 'hook', 'caption', 'why'],
      properties: { day: { type: 'string', enum: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] },
        format: { type: 'string', enum: ['Story', 'Reel', 'Post'] }, title: STR,
        hook: { type: 'string', description: 'what to film / photograph, one sentence' },
        caption: { type: 'string', description: 'ready-to-post caption, short, Australian English, at most 2 emoji' },
        why: { type: 'string', description: 'which finding it comes from: sales, reviews, searches, calendar or a trend' } } } },
  },
};

async function writeBrief(client: Anthropic, today: string, trendNotes: string) {
  const b = await readOsBlocks(['research_sales', 'research_reviews', 'research_search']);
  const feed = await readOsBlock<{ events?: { title: string; date: string; allDay?: boolean }[] }>('calendar_feed');
  const end = ymd(new Date(Date.parse(today) + 14 * DAY));
  const events = (feed?.events || []).filter(e => e.date >= today && e.date <= end).map(e => `${e.date} ${e.title}`).slice(0, 40);
  const brief = (x: unknown) => JSON.stringify(x ?? 'not run yet').slice(0, 6000);
  const prompt = [
    `Today is ${today}. Write this week's social media brief for G'Day Tiger, a specialty café in Cowes, Phillip Island.`,
    'Use the research below. Pick the 3–5 trends that matter most to this café (with the best source URL from the notes),',
    'and plan 5 posts for the coming 7 days. Ground every idea in something specific below (a rising item, a review quote,',
    'a search term, a local event or a trend) and say which in "why". Prefer Stories (the café posts a daily story).',
    'Calendar entries can be personal: only use public events, holidays and the season.',
    '',
    '## Sales Movers (last week vs the 4 before, Square)', brief(b.research_sales),
    '## Review Miner (recent Google reviews)', brief(b.research_reviews),
    '## Search Terms (what people searched on Google to find the café)', brief(b.research_search),
    '## Calendar, next 14 days', events.join('\n') || 'nothing',
    '## Trend Radar notes (web search this morning)', trendNotes.slice(0, 12000),
  ].join('\n');
  const res = await client.messages.create({
    model: MODEL, max_tokens: 12000,
    output_config: { format: { type: 'json_schema', schema: BRIEF_SCHEMA } },
    messages: [{ role: 'user', content: prompt }],
  });
  if (res.stop_reason !== 'end_turn') throw new Error(`Brief stopped early (${res.stop_reason})`);
  const text = res.content.filter((x): x is Anthropic.TextBlock => x.type === 'text').map(x => x.text).join('');
  return JSON.parse(text) as { headline: string; trends: Trend[]; ideas: Idea[] };
}

async function run() {
  const started = new Date().toISOString();
  const today = ymd(melbNowDate());
  const client = new Anthropic();   // ANTHROPIC_API_KEY
  try {
    const radar = await trendRadar(client, today);
    const out = await writeBrief(client, today, radar.notes);
    await writeOsBlock('research_trends', { updated: new Date().toISOString(), error: null, trends: out.trends, sources: radar.sources.slice(0, 12) });
    await writeOsBlock('research_brief', { updated: new Date().toISOString(), error: null, weekOf: today, headline: out.headline, ideas: out.ideas });
  } catch (e) {
    const error = String(e instanceof Error ? e.message : e).slice(0, 400);
    console.error('research brief failed:', error);
    // Keep the last good results; just flag the failure.
    for (const t of ['research_trends', 'research_brief']) {
      const prev = await readOsBlock<Record<string, unknown>>(t).catch(() => null);
      await writeOsBlock(t, { ...(prev || {}), error, failedAt: started }).catch(() => {});
    }
  }
}

export async function POST(req: NextRequest) {
  const cron = !!process.env.CRON_SECRET && req.headers.get('authorization') === `Bearer ${process.env.CRON_SECRET}`;
  if (!cron && getRole(req) !== 'owner') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!process.env.ANTHROPIC_API_KEY) return NextResponse.json({ error: 'ANTHROPIC_API_KEY not set' }, { status: 500 });
  after(run);
  return NextResponse.json({ started: true, note: 'Trend Radar + brief running — about 2–4 minutes.' }, { status: 202 });
}
