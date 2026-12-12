import { NextRequest, NextResponse } from 'next/server';
import { cleanPatch, deleteCosting, setAppData, upsertCosting } from '@/app/lib/costingsStore';

// Apps Script → Supabase costings data (Dec 2026, phase 1 of moving costings off Notion).
//
// The scripts still write Notion too; this keeps Supabase in step so TigerOS can read it
// (COSTINGS_BACKEND=supabase). Writes always land here whatever that switch says.
//
// Auth (no cookie — proxy.ts lets this path through): Authorization: Bearer CRON_SECRET
//
// POST body:
//   { action: 'upsertCostings', rows: [{ name?, notion_page_id?, category?, cost?, sell_price?,
//       profit_pct?, prev_profit_pct?, profit_changed?, notes?, last_reviewed? }] }
//       → { ok, upserted, updated, skipped, errors }   (name = upsert on name; else update by notion_page_id)
//   { action: 'deleteCosting', name? , notion_page_id? }   → { ok }
//   { action: 'setData', key: 'margin_review' | 'ingredient_prices', data: {...} }   → { ok }

const DATA_KEYS = new Set(['margin_review', 'ingredient_prices']);

function authorised(req: NextRequest): boolean {
  const cron = process.env.CRON_SECRET;
  return !!cron && req.headers.get('authorization') === `Bearer ${cron}`;
}

export async function POST(req: NextRequest) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || '');

  try {
    if (action === 'upsertCostings') {
      const rows: unknown[] = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return NextResponse.json({ error: 'rows required' }, { status: 400 });
      const tally = { upserted: 0, updated: 0, skipped: 0 };
      const errors: string[] = [];
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object') { tally.skipped++; continue; }
        const p = cleanPatch(raw as Record<string, unknown>);
        try { tally[await upsertCosting(p)]++; }
        catch (e) { errors.push(`${p.name || p.notion_page_id}: ${e instanceof Error ? e.message : String(e)}`); }
      }
      return NextResponse.json({ ok: errors.length === 0, ...tally, errors }, { status: errors.length ? 207 : 200 });
    }

    if (action === 'deleteCosting') {
      if (!body.name && !body.notion_page_id) return NextResponse.json({ error: 'name or notion_page_id required' }, { status: 400 });
      await deleteCosting({ name: body.name, notion_page_id: body.notion_page_id });
      return NextResponse.json({ ok: true });
    }

    if (action === 'setData') {
      const key = String(body.key || '');
      if (!DATA_KEYS.has(key) || !body.data || typeof body.data !== 'object') {
        return NextResponse.json({ error: `key must be one of ${[...DATA_KEYS].join(', ')} with an object data` }, { status: 400 });
      }
      await setAppData(key, body.data);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: `unknown action '${action}'` }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
