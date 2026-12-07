import { NextRequest, NextResponse, after } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { requireSession } from '@/app/lib/auth';
import { readOsBlock, writeOsBlock } from '@/app/lib/osBlocks';

// Socials → Reels: save an Instagram reel and turn WHAT IT SHOWS into something to act on —
// a recipe to try, an idea to improve the café, or a feature to build into TigerOS.
//
//   POST { url }        — save a reel or post link. Answers at once; then, after the response:
//                         1. Apify reads it.
//                            Reel (/reel/): "Instagram Reel Scraper" (apify~instagram-reel-scraper):
//                            caption, hashtags, audio, length, views/likes, latest comments,
//                            thumbnail, and a transcript of what's said (includeTranscript).
//                            Post (/p/): "Instagram Scraper" (apify~instagram-scraper): caption,
//                            comments and every image of a carousel (recipes are often on the slides).
//                            A reel link the reel scraper can't read falls back to the post scraper.
//                         2. Claude (claude-opus-5-5, structured outputs) works out what the reel is
//                            about (Recipe / Café idea / TigerOS idea / Other) and writes it up so it
//                            can be done: full recipe + how it fits our menu, a step-by-step plan,
//                            what's needed, and for TigerOS ideas a request to paste into Claude Code.
//   POST { id, retry }  — run a failed one again.
//   DELETE ?id=         — remove one.
//   GET                 — the saved reels, newest first.
// Stored in the `reel_plans` OS block (last MAX_KEPT, text trimmed so the block stays under Notion's size cap). Needs APIFY_TOKEN and ANTHROPIC_API_KEY.
// Claude can't watch the video: it works from the transcript, thumbnail, caption and comments,
// and lists anything it had to guess (e.g. quantities the reel didn't say) in "gaps".

export const maxDuration = 300;

const MAX_KEPT = 12;   // one Notion block holds ~190KB; each reel is ~5–8KB
const REEL_ACTOR = 'apify~instagram-reel-scraper';
const POST_ACTOR = 'apify~instagram-scraper';
const MAX_IMAGES = 8;  // carousel slides sent to Claude
const MODEL = 'claude-opus-5-5';
const REEL_URL = /^https?:\/\/(www\.)?instagram\.com\/(reel|reels|p)\/([A-Za-z0-9_-]+)/i;
// Instagram's "Copy link" now gives a short share link (instagram.com/share/XXXX or /share/reel/XXXX).
const SHARE_URL = /https?:\/\/(www\.)?instagram\.com\/share\/(reel\/|p\/)?[A-Za-z0-9_-]+/i;
const ANY_URL = /https?:\/\/(www\.)?instagram\.com\/(reel|reels|p)\/[A-Za-z0-9_-]+/i;

// /p/ stays a post; /reel/ and /reels/ are reels.
const canonical = (m: RegExpMatchArray) => `https://www.instagram.com/${m[2].toLowerCase() === 'p' ? 'p' : 'reel'}/${m[3]}/`;
const isPost = (url: string) => /instagram\.com\/p\//i.test(url);

// A share link redirects to /reel/<code>/. Follow it (Instagram answers a plain client with a
// 302); if that fails, give Apify the share link as it is.
async function resolveShare(url: string): Promise<string> {
  try {
    const r = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': 'TigerOS/1.0' }, signal: AbortSignal.timeout(8000) });
    const m = (r.headers.get('location') || '').match(REEL_URL);
    if (m) return canonical(m);
  } catch { /* fall through */ }
  return url;
}

type Scraped = {
  owner: string; caption: string; hashtags: string[]; duration: number | null; views: number | null; likes: number | null;
  comments: number | null; audio: string; originalAudio: boolean; transcript: string; topComments: string[]; thumb: string; posted: string;
  isPost?: boolean; images?: string[]; alt?: string[];
};
type Plan = {
  kind: 'Recipe' | 'Café idea' | 'TigerOS idea' | 'Other'; title: string; summary: string; keyPoints: string[];
  recipe: { makes: string; ingredients: { item: string; qty: string }[]; method: string[]; equipment: string[]; tips: string[] };
  forUs: string; steps: { step: string; detail: string }[]; needs: string[];
  tigerosRequest: string; effort: 'Easy' | 'Medium' | 'Hard'; timeToTry: string; todo: string; gaps: string;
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
// One Apify run, first item back. maxTotalChargeUsd caps what one link can cost. Don't use
// maxItems=1: Apify turns that into a cap below its per-run minimum ($0.0073) and refuses the run.
async function apify(actor: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error('APIFY_TOKEN is not set on Vercel');
  const res = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=100&maxTotalChargeUsd=0.5`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(110_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Apify ${res.status}: ${text.slice(0, 200)}`);
  const r = (JSON.parse(text) as Record<string, unknown>[])[0];
  if (!r) throw new Error('Apify found nothing at that link (private account?)');
  if (r.error) throw new Error(`Apify: ${String(r.errorDescription || r.error).slice(0, 200)}`);
  return r;
}

const reelScrape = async (url: string) => apify(REEL_ACTOR, { username: [url], resultsLimit: 1, includeTranscript: true });
const postScrape = async (url: string) => apify(POST_ACTOR, { directUrls: [url], resultsType: 'posts', resultsLimit: 1 });

async function scrape(url: string): Promise<Scraped> {
  if (isPost(url)) {
    const r = await postScrape(url);
    // A video posted as a post: ask the reel scraper for the transcript too (best effort).
    if (String(r.type) === 'Video') {
      const v = await reelScrape(url.replace('/p/', '/reel/')).catch(() => null);
      if (v) return toScraped({ ...r, ...v }, true);
    }
    return toScraped(r, true);
  }
  try { return toScraped(await reelScrape(url), false); }
  catch (e) {
    // Not a video after all (a post saved with a /reel/ link): read it as a post instead.
    const r = await postScrape(url.replace('/reel/', '/p/')).catch(() => null);
    if (r) return toScraped(r, true);
    throw e;
  }
}

function toScraped(r: Record<string, unknown>, post: boolean): Scraped {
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
    isPost: post, images: post ? postImages(r) : [], alt: post ? postAlt(r) : [],
  };
}

// Every slide of a carousel (childPosts / images), else the one image.
function postImages(r: Record<string, unknown>): string[] {
  const kids = Array.isArray(r.childPosts) ? (r.childPosts as Record<string, unknown>[]).map(c => String(c.displayUrl || '')) : [];
  const imgs = Array.isArray(r.images) ? (r.images as unknown[]).map(x => (typeof x === 'string' ? x : String((x as { url?: string })?.url || ''))) : [];
  const all = [...kids, ...imgs, String(r.displayUrl || '')].filter(Boolean);
  return [...new Set(all)].slice(0, MAX_IMAGES);
}
function postAlt(r: Record<string, unknown>): string[] {
  const kids = Array.isArray(r.childPosts) ? (r.childPosts as Record<string, unknown>[]).map(c => c.alt) : [];
  return [r.alt, ...kids].filter((a): a is string => typeof a === 'string' && !!a.trim()).map(a => a.slice(0, 300)).slice(0, MAX_IMAGES);
}

// ─── 2. Claude build plan ──────────────────────────────────────────────────────
const S = { type: 'string' } as const;
const SA = { type: 'array', items: { type: 'string' } } as const;
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['kind', 'title', 'summary', 'keyPoints', 'recipe', 'forUs', 'steps', 'needs', 'tigerosRequest', 'effort', 'timeToTry', 'todo', 'gaps'],
  properties: {
    kind: { type: 'string', enum: ['Recipe', 'Café idea', 'TigerOS idea', 'Other'] },
    title: { type: 'string', description: 'short name for the idea, e.g. "Brown butter miso cookies"' },
    summary: { type: 'string', description: 'what the reel shows or says, faithfully, in 2–3 sentences' },
    keyPoints: { ...SA, description: 'the useful specifics from the reel (techniques, numbers, tips), in its own terms' },
    recipe: { type: 'object', additionalProperties: false, required: ['makes', 'ingredients', 'method', 'equipment', 'tips'],
      description: 'only for a Recipe; otherwise empty strings and empty lists',
      properties: { makes: { type: 'string', description: 'yield, e.g. "12 cookies"' },
        ingredients: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['item', 'qty'], properties: { item: { type: 'string', description: 'ingredient, with any note, e.g. "Cinnamon sticks (Ceylon), about 10 g"' }, qty: { type: 'string', description: 'SHORT metric amount, e.g. "200 g", "2 sticks", "1.2 L"; "?" if the reel did not say' } } } },
        method: { ...SA, description: 'numbered steps in order' }, equipment: SA, tips: SA } },
    forUs: { type: 'string', description: "how this fits G'Day Tiger specifically: menu, service, customers, or TigerOS" },
    steps: { type: 'array', description: 'what to do next to try / implement it, in order',
      items: { type: 'object', additionalProperties: false, required: ['step', 'detail'], properties: { step: S, detail: S } } },
    needs: { ...SA, description: 'things to buy, get or set up' },
    tigerosRequest: { type: 'string', description: 'only for a TigerOS idea: a clear feature request to paste into Claude Code (what, where in TigerOS, which data); otherwise empty' },
    effort: { type: 'string', enum: ['Easy', 'Medium', 'Hard'] },
    timeToTry: { type: 'string', description: 'realistic hands-on time, SHORT (max 25 characters), e.g. "35 min + overnight"' },
    todo: { type: 'string', description: 'one short To Do line to get started, max 60 characters' },
    gaps: { type: 'string', description: "what the reel didn't say or what was inferred (you can't watch the video); empty if nothing" },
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
  const what = s.isPost ? 'post' : 'reel';
  const facts = [
    `Type: ${s.isPost ? `Instagram post with ${s.images?.length || 1} image(s), attached in order` : 'Instagram reel (video)'}`,
    `Account: @${s.owner}${s.posted ? ` · posted ${s.posted}` : ''}`,
    `Length: ${s.duration ? Math.round(s.duration) + 's' : 'unknown'} · views ${s.views ?? '?'} · likes ${s.likes ?? '?'} · comments ${s.comments ?? '?'}`,
    `Audio: ${s.audio || 'unknown'}${s.originalAudio ? ' (original audio / voice)' : ''}`,
    `Caption: ${s.caption || '(none)'}`,
    `Hashtags: ${s.hashtags.join(' ') || '(none)'}`,
    `Transcript of what's said: ${s.transcript || '(none — no speech, or not available)'}`,
    `Latest comments:\n${s.topComments.map(c => '- ' + c).join('\n') || '(none)'}`,
    ...(s.alt?.length ? [`Instagram's image descriptions:\n${s.alt.map(a => '- ' + a).join('\n')}`] : []),
  ].join('\n');
  const ask = [
    "Jonathan owns G'Day Tiger, a busy specialty café in Cowes, Phillip Island (Victoria): specialty coffee (lots of iced",
    'drinks in summer), toasties, sangas, bacon & egg rolls, porchetta, muffins and baked goods. He also runs TigerOS, his',
    "own web dashboard for the café (sales, costings, rosters, invoices, To Do, calendar, socials).",
    '',
    `He saved this Instagram ${what} because of what it's ABOUT — not to copy it. Work out what it is:`,
    '- Recipe: something to cook or make. Write the full recipe (metric quantities, method in order) and how it could',
    '  work on our menu.',
    '- Café idea: a way to improve the café (service, layout, marketing, operations, merchandise…). Write a plan to try it here.',
    '- TigerOS idea: something worth building into TigerOS (an app, automation, tracker, AI tool). Write what to build and a',
    '  feature request he can paste into Claude Code.',
    '- Other: anything else; summarise it and the useful next steps.',
    `Stick to what the ${what} actually says; where it is vague, use sensible café-scale defaults and list them in "gaps".`,
    s.isPost
      ? 'Read the attached images carefully: posts often put the recipe or the steps on the slides. Use them with the caption and comments. Use Australian English.'
      : "You can't watch the video: work from the thumbnail, transcript, caption and comments. Use Australian English.",
    '',
    facts,
  ].join('\n');
  const send = async (withImage: boolean) => {
    const urls = s.images?.length ? s.images : [s.thumb];
    const imgs = withImage ? (await Promise.all(urls.map(thumbBlock))).filter((b): b is Anthropic.ImageBlockParam => !!b) : [];
    const content: Anthropic.ContentBlockParam[] = [...imgs, { type: 'text', text: ask }];
    return client.messages.create({
      model: MODEL, max_tokens: 12000,
      output_config: { format: { type: 'json_schema', schema: PLAN_SCHEMA } },
      messages: [{ role: 'user', content }],
    });
  };
  let res: Anthropic.Message;
  try { res = await send(true); } catch { res = await send(false); }   // a bad image shouldn't sink the plan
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

  // Accept a pasted share text too: find the Instagram link inside it.
  const text = String(body.url || '');
  const direct = text.match(ANY_URL), share = text.match(SHARE_URL);
  let url: string;
  if (direct) url = canonical(direct[0].match(REEL_URL)!);
  else if (share) url = await resolveShare(share[0].split('?')[0]);
  else return NextResponse.json({ error: 'That isn’t an Instagram reel or post link' }, { status: 400 });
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
