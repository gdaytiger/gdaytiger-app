// ─────────────────────────────────────────────────────────────────────────────
// Costings store — product costings + script data payloads, off Notion (Dec 2026).
//
// Phase 1: Apps Script writes to BOTH Notion and Supabase (via /api/script-data);
// TigerOS reads Supabase when COSTINGS_BACKEND=supabase, Notion otherwise.
// Flip the env var back to fall back to Notion instantly.
//
// Tables (project tigeros):
//   costings  — one row per product (name unique; notion_page_id links the Notion row)
//   app_data  — JSON payloads keyed by type: 'margin_review', 'ingredient_prices'
// ─────────────────────────────────────────────────────────────────────────────
import { sb } from './taskStore';

export const COSTINGS_ON_SUPABASE = process.env.COSTINGS_BACKEND === 'supabase';

export type CostingRow = {
  id: string;
  name: string;
  category: string;
  cost: number | null;
  sell_price: number | null;
  profit_pct: number | null;
  prev_profit_pct: number | null;
  profit_changed: string | null;
  last_reviewed: string | null;
  notes: string | null;
  notion_page_id: string | null;
};

// Postgres numeric comes back as a string over PostgREST — coerce.
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

export async function getCostingRows(): Promise<CostingRow[]> {
  const rows: Record<string, unknown>[] = (await sb('costings?select=*&order=category.asc,name.asc')) || [];
  return rows.map(r => ({
    id: String(r.id),
    name: String(r.name),
    category: String(r.category || 'Uncategorised'),
    cost: num(r.cost),
    sell_price: num(r.sell_price),
    profit_pct: num(r.profit_pct),
    prev_profit_pct: num(r.prev_profit_pct),
    profit_changed: (r.profit_changed as string) ?? null,
    last_reviewed: (r.last_reviewed as string) ?? null,
    notes: (r.notes as string) ?? null,
    notion_page_id: (r.notion_page_id as string) ?? null,
  }));
}

export async function getAppData<T = unknown>(key: string): Promise<T | null> {
  const rows = await sb(`app_data?key=eq.${encodeURIComponent(key)}&select=data`);
  return (rows?.[0]?.data as T) ?? null;
}

export async function setAppData(key: string, data: unknown): Promise<void> {
  await sb('app_data?on_conflict=key', {
    method: 'POST',
    body: { key, data, updated_at: new Date().toISOString() },
    prefer: 'resolution=merge-duplicates,return=minimal',
  });
}

// Fields Apps Script may send for a costing. Only keys present are written.
export type CostingPatch = Partial<Omit<CostingRow, 'id'>>;
const PATCH_KEYS: (keyof CostingPatch)[] = [
  'name', 'category', 'cost', 'sell_price', 'profit_pct', 'prev_profit_pct',
  'profit_changed', 'last_reviewed', 'notes', 'notion_page_id',
];

export function cleanPatch(input: Record<string, unknown>): CostingPatch {
  const out: Record<string, unknown> = {};
  for (const k of PATCH_KEYS) if (k in input) out[k] = input[k];
  if (typeof out.notion_page_id === 'string') out.notion_page_id = out.notion_page_id.replace(/-/g, '').toLowerCase();
  if (typeof out.name === 'string') out.name = out.name.trim();
  return out as CostingPatch;
}

// Upsert one costing. With a name → upsert on name (creates if new). Without a
// name → update the row linked to that Notion page (the price syncs only know the page id).
export async function upsertCosting(p: CostingPatch): Promise<'upserted' | 'updated' | 'skipped'> {
  const body = { ...p, updated_at: new Date().toISOString() };
  if (p.name) {
    await sb('costings?on_conflict=name', { method: 'POST', body, prefer: 'resolution=merge-duplicates,return=minimal' });
    return 'upserted';
  }
  if (p.notion_page_id) {
    await sb(`costings?notion_page_id=eq.${encodeURIComponent(p.notion_page_id)}`, { method: 'PATCH', body, prefer: 'return=minimal' });
    return 'updated';
  }
  return 'skipped';
}

export async function deleteCosting(by: { name?: string; notion_page_id?: string }): Promise<void> {
  if (by.notion_page_id) {
    await sb(`costings?notion_page_id=eq.${encodeURIComponent(by.notion_page_id.replace(/-/g, '').toLowerCase())}`, { method: 'DELETE', prefer: 'return=minimal' });
  } else if (by.name) {
    await sb(`costings?name=eq.${encodeURIComponent(by.name.trim())}`, { method: 'DELETE', prefer: 'return=minimal' });
  }
}
