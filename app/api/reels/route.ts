import { NextRequest, NextResponse, after } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { requireSession } from '@/app/lib/auth';
import { readOsBlock, writeOsBlock } from '@/app/lib/osBlocks';

// Socials → Reels: save an Instagram reel and turn it into a build plan for G'Day Tiger.
//
//   POST { url }        — save a reel link. Answers at once; then, after the response:
//                         1. Apify "Instagram Reel Scraper" (apify~instagram-reel-scraper) reads the
//                            reel: caption, hashtags, audio, length, views/likes, latest comments,
//                            thumbnail, and a transcript of what's said (includeTranscript).
//                         2. Claude (claude-opus-5-5, structured outputs) looks at the thumbnail
//                            and all of that, and writes a shot-by-shot plan to recreate the idea
//                            at the café.
//   POST { id, retry }  — run a failed one again.
//   DELETE ?id=         — remove one.
//   GET                 — the saved reels, newest first.
// Stored in the `reel_plans` OS block (last MAX_KEPT, text trimmed so the block stays under Notion's size cap). Needs APIFY_TOKEN and ANTHROPIC_API_KEY.
// Claude can't watch the video: the plan comes from the transcript, thumbnail, caption, audio
// and comments, so on-screen action it can't see is inferred and marked as such.

export const maxDuration = 300;

const MAX_KEPT = 12;   // one Notion block holds ~190KB; each reel is ~5–8KB
const ACTOR = 'apify~instagram-reel-scraper';
const MODEL = 'claude-opus-5-5';
const REEL_URL = /^https?:\/\/(www\.)?instagram\.com\/(reel|reels|p)\/([A-Za-z0-9_-]+)/i;

type Scraped = {
  owner: string; caption: string; hashtags: string[]; duration: number | null; views: number | null; likes: number | null;
  comments: number | null; audio: string; originalAudio: boolean; transcript: string; topComments: string[]; thumb: string; posted: string;
};
type Shot = { n: number; seconds: string; shot: string; onScreenText: string; notes: string };
type Plan = {
  summary: string; whyItWorks: string; hook: string; format: string; length: string; audio: string;
  shots: Shot[]; voiceover: string; caption: string; hashtags: string[]; menuItems: string[];
  props: string[]; difficulty: 'Easy' | 'Medium' | 'Hard'; timeToMake: string; assumptions: string;
};
type Reel = {
  id: string; url: string; added: string; status: 'scraping' | 'planning' | 'ready' | 'error';
  error?: string; scraped?: Scraped; plan?: Plan; updated?: string;
};
type State = { reels: Reel[] };

const load = async (): Promise<State> => (await readOsBlock<State>('reel_plans')) || { reels: [] };
// Read-modify-write on the latest copy, so two reels finishing close together don't drop each other.
async function update(id: string, patch: Partial<Reel>) {
  const s = await load();
  s.reels = s.reels.map(r => (r.id === id ? { ...r, ...patch, updated: new Date().toISOString() } : r));
  await writeOsBlock('reel_plans', s as unknown as Record<string, unknown>);
}

// ─── 1. Apify ─────────────────────────────────────────────────────────────────
async function scrape(url: string): Promise<Scraped> {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error('APIFY_TOKEN is not set on Vercel');
  const res = await fetch(`https://api.apify.com/v2/acts/${ACTOR}/run-sync-get-dataset-items?timeout=240&maxItems=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ username: [url], resultsLimit: 1, includeTranscript: true }),
    signal: AbortSignal.timeout(270_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Apify ${res.status}: ${text.slice(0, 200)}`);
  const items = JSON.parse(text) as Record<string, unknown>[];
  const r = items[0];
  if (!r) throw new Error('Apify found nothing at that link (private account, or not a reel?)');
  if (r.error) throw new Error(`Apify: ${String(r.errorDescription || r.error).slice(0, 200)}`);
  // The transcript's field name isn't documented: take any string field named like "transcript".
  const tKey = Object.keys(r).find(k => /transcri/i.test(k));
  const tVal = tKey ? r[tKey] : '';
  const transcript = typeof tVal === 'string' ? tVal
    : Array.isArray(tVal) ? tVal.map(x => (typeof x === 'string' ? x : (x as { text?: string })?.text || '')).join(' ') : '';
  const music = (r.musicInfo || {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    owner: String(r.ownerUsername || ''), caption: String(r.caption || '').slice(0, 1200),
    hashtags: Array.isArray(r.hashtags) ? (r.hashtags as string[]).slice(0, 30) : [],
    duration: num(r.videoDuration), views: num(r.videoPlayCount) ?? num(r.videoViewCount), likes: num(r.likesCount), comments: num(r.commentsCount),
    audio: [music.song_name, music.artist_name].filter(Boolean).join(' — '), originalAudio: !!music.uses_original_audio,
    transcript: transcript.slice(0, 3000),
    topComments: Array.isArray(r.latestComments) ? (r.latestComments as { text?: string }[]).map(c => String(c.text || '')).filter(Boolean).slice(0, 10) : [],
    thumb: String(r.displayUrl || ''), posted: String(r.timestamp || '').slice(0, 10),
  };
}

// ─── 2. Claude build plan ──────────────────────────────────────────────────────
const S = { type: 'string' } as const;
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['summary', 'whyItWorks', 'hook', 'format', 'length', 'audio', 'shots', 'voiceover', 'caption', 'hashtags', 'menuItems', 'props', 'difficulty', 'timeToMake', 'assumptions'],
  properties: {
    summary: { type: 'string', description: 'what the original reel is, in one or two sentences' },
    whyItWorks: { type: 'string', description: 'why it performs: the mechanic, not praise' },
    hook: { type: 'string', description: 'our first 1–3 seconds: exactly what is on screen and said' },
    format: S, length: { type: 'string', description: 'target length, e.g. 12–15s' },
    audio: { type: 'string', description: 'which audio to use (the original trending track by name, or voiceover) and how to find it in Instagram' },
    shots: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'seconds', 'shot', 'onScreenText', 'notes'],
      properties: { n: { type: 'integer' }, seconds: { type: 'string', description: 'e.g. 0–2s' },
        shot: { type: 'string', description: 'what to film, framing and movement' },
        onScreenText: { type: 'string', description: 'text overlay, or empty' }, notes: S } } },
    voiceover: { type: 'string', description: 'script to say, or empty if none' },
    caption: { type: 'string', description: 'ready-to-post caption, Australian English, at most 2 emoji' },
    hashtags: { type: 'array', items: S },
    menuItems: { type: 'array', items: S, description: "G'Day Tiger items to feature" },
    props: { type: 'array', items: S, description: 'what to have ready: cups, ingredients, phone tripod…' },
    difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard'] },
    timeToMake: { type: 'string', description: 'realistic time to film and edit, e.g. 20 min' },
    assumptions: { type: 'string', description: "what was inferred because the video itself couldn't be watched" },
  },
};

async function thumbBlock(url: string): Promise<Anthropic.ImageBlockParam | null> {
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return null;
    const data = Buffer.from(await r.arrayBuffer()).toString('base64');
    return { type: 'image', source: { type: 'base64', media_type: type as 'image/jpeg', data } };
  } catch { return null; }
}

async function plan(s: Scraped): Promise<Plan> {
  const client = new Anthropic();
  const facts = [
    `Account: @${s.owner}${s.posted ? ` · posted ${s.posted}` : ''}`,
    `Length: ${s.duration ? Math.round(s.duration) + 's' : 'unknown'} · views ${s.views ?? '?'} · likes ${s.likes ?? '?'} · comments ${s.comments ?? '?'}`,
    `Audio: ${s.audio || 'unknown'}${s.originalAudio ? ' (original audio / voice)' : ''}`,
    `Caption: ${s.caption || '(none)'}`,
    `Hashtags: ${s.hashtags.join(' ') || '(none)'}`,
    `Transcript of what's said: ${s.transcript || '(none — no speech, or not available)'}`,
    `Latest comments:\n${s.topComments.map(c => '- ' + c).join('\n') || '(none)'}`,
  ].join('\n');
  const ask = [
    "You plan Instagram Reels for G'Day Tiger, a busy specialty café in Cowes, Phillip Island (Victoria). It serves",
    'specialty coffee (lots of iced lattes, iced filter and iced long blacks in summer), toasties, sangas (the chicken',
    'schnitzel sanga is a favourite), bacon & egg rolls, porchetta, muffins and baked goods. Staff film on a phone during service.',
    '',
    "Below is a reel someone saved because they liked it, with its thumbnail. Work out what makes it work, then write a",
    "practical plan to make OUR version at the café — adapt the idea, don't copy it. Keep it shootable in under",
    'an hour by one person with a phone. You cannot watch the video: infer the visuals from the thumbnail, transcript,',
    'caption and comments, and say what you inferred in "assumptions". Use Australian English.',
    '',
    facts,
  ].join('\n');
  const send = async (withImage: boolean) => {
    const img = withImage ? await thumbBlock(s.thumb) : null;
    const content: Anthropic.ContentBlockParam[] = img ? [img, { type: 'text', text: ask }] : [{ type: 'text', text: ask }];
    return client.messages.create({
      model: MODEL, max_tokens: 12000,
      output_config: { format: { type: 'json_schema', schema: PLAN_SCHEMA } },
      messages: [{ role: 'user', content }],
    });
  };
  let res: Anthropic.Message;
  try { res = await send(true); } catch { res = await send(false); }   // a bad thumbnail shouldn't sink the plan
  if (res.stop_reason !== 'end_turn') throw new Error(`Claude stopped early (${res.stop_reason})`);
  return JSON.parse(res.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map(b => b.text).join('')) as Plan;
}

async function runReel(id: string, url: string) {
  try {
    const scraped = await scrape(url);
    await update(id, { status: 'planning', scraped });
    await update(id, { status: 'ready', plan: await plan(scraped), error: undefined });
  } catch (e) {
    await update(id, { status: 'error', error: String(e instanceof Error ? e.message : e).slice(0, 300) }).catch(() => {});
  }
}

export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  return NextResponse.json(await load(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  let body: { url?: string; id?: string; retry?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }); }
  const s = await load();

  if (body.retry && body.id) {
    const r = s.reels.find(x => x.id === body.id);
    if (!r) return NextResponse.json({ error: 'not found' }, { status: 404 });
    await update(r.id, { status: 'scraping', error: undefined });
    after(() => runReel(r.id, r.url));
    return NextResponse.json({ ok: true }, { status: 202 });
  }

  // Accept a pasted share text too: find the instagram.com/reel/... link inside it.
  const m = String(body.url || '').match(/https?:\/\/(www\.)?instagram\.com\/(reel|reels|p)\/[A-Za-z0-9_-]+/i);
  if (!m || !REEL_URL.test(m[0])) return NextResponse.json({ error: 'That isn’t an Instagram reel link' }, { status: 400 });
  const url = `https://www.instagram.com/reel/${m[0].match(REEL_URL)![3]}/`;
  const dupe = s.reels.find(r => r.url === url);
  if (dupe) return NextResponse.json({ ok: true, id: dupe.id, duplicate: true });

  const reel: Reel = { id: Date.now().toString(36), url, added: new Date().toISOString(), status: 'scraping' };
  s.reels = [reel, ...s.reels].slice(0, MAX_KEPT);
  await writeOsBlock('reel_plans', s as unknown as Record<string, unknown>);
  after(() => runReel(reel.id, url));
  return NextResponse.json({ ok: true, id: reel.id }, { status: 202 });
}

export async function DELETE(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = req.nextUrl.searchParams.get('id');
  const s = await load();
  s.reels = s.reels.filter(r => r.id !== id);
  await writeOsBlock('reel_plans', s as unknown as Record<string, unknown>);
  return NextResponse.json({ ok: true });
}
