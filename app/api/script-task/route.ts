import { NextRequest, NextResponse } from 'next/server';
import { notionTaskFetch } from '@/app/lib/taskStore';

// Apps Script → Daily To Do.
//
// Since Dec 2026 the Daily To Do lives in Supabase (TASKS_BACKEND=supabase), so a script
// that writes straight to the Notion day pages adds a task nobody sees — the Google photo
// nudge (GbpPhotoPool.gs) and the Planetware cup reorder (TakeawayCupCounter.gs) both did.
// Scripts call this instead; it goes through the same task code as the app, so it works
// whichever backend is on.
//
// Auth (no cookie — proxy.ts lets this path through):
//   main Apps Script → Authorization: Bearer CRON_SECRET
//   GBP Apps Script  → x-gbp-secret: GBP_SECRET
//
// POST body:
//   { action: 'add', date: 'YYYY-MM-DD', text, category, context?, sticky? }
//       → { ok, id }   one-off task on that date; sticky = pinned from that date until ticked
//   { action: 'alive', id }   → { ok, alive }   false once deleted
//   { action: 'delete', id }  → { ok }

const NOTION_HEADERS = {
  Authorization: `Bearer ${process.env.NOTION_API_KEY}`,
  'Notion-Version': '2022-06-28',
  'Content-Type': 'application/json',
};
const ID_RE = /^[0-9a-fA-F-]{32,36}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function authorised(req: NextRequest): boolean {
  const cron = process.env.CRON_SECRET, gbp = process.env.GBP_SECRET;
  if (cron && req.headers.get('authorization') === `Bearer ${cron}`) return true;
  if (gbp && req.headers.get('x-gbp-secret') === gbp) return true;
  return false;
}

export async function POST(req: NextRequest) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || '');

  if (action === 'add') {
    const date = String(body.date || ''), text = String(body.text || '').trim();
    if (!DATE_RE.test(date) || !text) return NextResponse.json({ error: 'date (YYYY-MM-DD) and text required' }, { status: 400 });
    // Through the normal add-task route, so placement, category and context rules apply.
    const r = await fetch(`${req.nextUrl.origin}/api/add-task`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `gdt_session=${process.env.SESSION_TOKEN}` },
      body: JSON.stringify({ date, text, category: body.category || undefined, context: body.context || undefined, recurrence: 'once' }),
    });
    const j = await r.json().catch(() => ({}));
    const id: string | null = j.blockId ?? null;
    if (!r.ok || !j.success || !id) return NextResponse.json({ error: j.error || `add-task ${r.status}` }, { status: 502 });

    if (body.sticky) {
      // Re-write as a plain pin from that date — shows every day until ticked off.
      const p = await notionTaskFetch(`https://api.notion.com/v1/blocks/${id}`, {
        method: 'PATCH', headers: NOTION_HEADERS,
        body: JSON.stringify({ bulleted_list_item: { rich_text: [{ type: 'text', text: { content: `[STICKY:${date}] ${text}` } }] } }),
      });
      if (!p.ok) return NextResponse.json({ ok: true, id, warning: 'added, but not pinned' });
    }
    return NextResponse.json({ ok: true, id });
  }

  const id = String(body.id || '');
  if (!ID_RE.test(id)) return NextResponse.json({ error: 'id required' }, { status: 400 });

  if (action === 'alive') {
    const r = await notionTaskFetch(`https://api.notion.com/v1/blocks/${id}`, { headers: NOTION_HEADERS });
    const j = await r.json().catch(() => ({}));
    return NextResponse.json({ ok: true, alive: r.ok && j.object !== 'error' && !j.archived && !j.in_trash });
  }

  if (action === 'delete') {
    const r = await notionTaskFetch(`https://api.notion.com/v1/blocks/${id}`, { method: 'DELETE', headers: NOTION_HEADERS });
    return NextResponse.json({ ok: r.ok || r.status === 404 });
  }

  return NextResponse.json({ error: 'unknown action' }, { status: 400 });
}
