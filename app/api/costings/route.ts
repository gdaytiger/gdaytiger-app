import { NextResponse } from 'next/server';
import { notionFetch } from '@/app/lib/notion';
import { COSTINGS_ON_SUPABASE, getCostingRows } from '@/app/lib/costingsStore';

const COSTINGS_DB_ID = '8f16358a47e54062b5fe1ce7a7480754';
const REVIEW_DAYS = 60;

type RawCosting = {
  id: string; name: string; category: string;
  cost: number | null; sellPrice: number | null; profitPct: number | null;
  prevMargin: number | null; marginChangedAt: string | null;
  lastReviewedStr: string | null; notes: string;
};

// Supabase (COSTINGS_BACKEND=supabase) — same fields, from the costings table.
async function fromSupabase(): Promise<RawCosting[]> {
  const rows = await getCostingRows();
  return rows.map(r => ({
    // Keep the Notion page id as the product id where there is one, so anything
    // keyed on it (e.g. saved UI state) carries over unchanged.
    id: r.notion_page_id || r.id,
    name: r.name,
    category: r.category,
    cost: r.cost,
    sellPrice: r.sell_price,
    profitPct: r.profit_pct,
    prevMargin: r.prev_profit_pct,
    marginChangedAt: r.profit_changed,
    lastReviewedStr: r.last_reviewed,
    notes: r.notes || '',
  }));
}

// Notion (default) — the Product Costings DB.
async function fromNotion(): Promise<RawCosting[]> {
  // Paginate through all results (Notion caps at 100 per page)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allResults: any[] = [];
  let cursor: string | undefined;

  do {
    const body: Record<string, unknown> = {
      sorts: [{ property: 'Category', direction: 'ascending' }, { property: 'Name', direction: 'ascending' }],
      page_size: 100,
    };
    if (cursor) body.start_cursor = cursor;

    const data = await notionFetch(`/databases/${COSTINGS_DB_ID}/query`, 'POST', body);
    allResults.push(...(data.results || []));
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return allResults.map((p: any) => ({
    id: p.id,
    name: p.properties.Name?.title?.[0]?.plain_text || 'Untitled',
    category: p.properties.Category?.select?.name || 'Uncategorised',
    cost: p.properties.Cost?.number ?? null,
    sellPrice: p.properties['Sell Price']?.number ?? null,
    // Profit % is synced directly by GAS — use it as primary source
    profitPct: p.properties['Profit %']?.number ?? null,
    // Prior gross GP% + when it last moved (written by SyncCostingsToNotion.js only
    // when a supplier cost/price change shifts the margin). Powers the "was X%"
    // tag on the tile; persists until GP changes again.
    prevMargin: p.properties['Prev Profit %']?.number ?? null,
    marginChangedAt: p.properties['Profit Changed']?.date?.start ?? null,
    lastReviewedStr: p.properties['Last Reviewed']?.date?.start ?? null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    notes: (p.properties.Notes?.rich_text || []).map((r: any) => r.plain_text).join(''),
  }));
}

export async function GET() {
  const raw = COSTINGS_ON_SUPABASE ? await fromSupabase() : await fromNotion();

  const today = new Date();
  const products = raw.map(({ id, name, category, cost, sellPrice, profitPct, prevMargin, marginChangedAt, lastReviewedStr, notes }) => {
    // Use profitPct if available, fall back to calculating from cost/sellPrice
    const margin = profitPct !== null ? profitPct
      : (cost !== null && sellPrice !== null && sellPrice > 0 ? ((sellPrice - cost) / sellPrice) * 100 : null);
    const marginDollar = sellPrice !== null && margin !== null ? sellPrice * (margin / 100) : null;
    let daysSinceReview: number | null = null;
    let needsReview = true;
    if (lastReviewedStr) {
      const lastReviewed = new Date(lastReviewedStr);
      daysSinceReview = Math.floor((today.getTime() - lastReviewed.getTime()) / (1000 * 60 * 60 * 24));
      needsReview = daysSinceReview > REVIEW_DAYS;
    }
    return { id, name, category, cost, sellPrice, profitPct, prevMargin, marginChangedAt, margin, marginDollar, lastReviewedStr, daysSinceReview, needsReview, notes };
  });
  return NextResponse.json({ products });
}
