import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { xeroRollingGM } from '../../lib/businessMetrics';
import { melbNowDate } from '@/app/lib/melbTime';
import { getRole } from '@/app/lib/auth';

// ─────────────────────────────────────────────────────────────────────────────
// WEEKLY FLASH — the Monday-morning operational scorecard.
// Reads Notion code blocks DIRECTLY (no intra-app self-fetch, which returns
// empty on Vercel): `sales_daily` (net/orders per day) and `labour_weekly`.
// Benchmarks each metric vs benchmark zones and returns the last completed
// week vs the week before.
//
// LABOUR (standard basis, Oct 2026): `labour_weekly` is written nightly by
// apps-script/LabourWeekly.js from the PAYROLL wage sheet — wages + 12% super
// ÷ net sales ex-GST. Two figures: line-staff % (target ≤35%, watch to 38%)
// and total % incl owner wage (context only). Replaces the old Deputy
// self-fetch, which returned empty on Vercel and under-counted payroll 16–34%.
//
// GROSS MARGIN (Nov 2026): headline = RECIPE GM for the featured week, from the
// `gm_weekly` block (apps-script/WeeklyGM.js: recipe costings × Square sales,
// ex-GST, with coverage %). Check = XERO rolling 3-month GM (businessMetrics).
// ACTUAL (Nov 2026) = INVOICE GM over the last 4 complete weeks: supplier invoices
// by invoice date (`purchases` block, apps-script/PurchaseLedger.js) vs net sales.
// Xero is reference only: it has no bills, COGS is coded off bank payments, so it's
// dated when PAID (Sep 80.7% / Oct 65.3% swings). Gap = invoice GM − recipe GM
// (both 4-wk): about −4…+2 normal; below −4 leakage (waste/comps/portions); above
// +2 = invoices missing from Drive or costings set too high. Falls back to Xero
// 3-month when the ledger doesn't cover 4 weeks yet, and to Xero-only with no recipe.
// Mix + day-part are rendered from /api/flash-extras (fetched client-side).
//
// CD (cash difference, Nov 2026): from the `cash_ledger` block (see
// app/lib/banking.ts). Counted cash − Square cash, counted days only. Week =
// the featured week; YTD = every counted day in the current calendar year.
// Owner only — left out of the response for the partner login.
// ─────────────────────────────────────────────────────────────────────────────

const NOTION_API_KEY = process.env.NOTION_API_KEY;
const NOTION_PAGE_ID = '3403c99c0e858113a941c2118b3cdef9';
// Labour = [target max, watch max] for LINE-STAFF % (owner wage excluded).
// ≤35 on target · 35–38 watch · >38 over. Basis: ATO coffee-shop benchmark for
// turnover >$600k (27–35%, owner wages excluded) + common 30–35% café guidance,
// allowing ~1–2pts for award rises since the 2023–24 ATO data. Set Oct 2026.
const ZONES = { grossMargin: [65, 75], labour: [35, 38] } as const;
// Gap (Xero − recipe, pts): green inside [-4, +2], amber to -6, red below -6; amber above +2.
function gapVerdict(g: number | null) {
  if (g == null) return null;
  if (g < -6) return 'leak';
  if (g < -4) return 'watch';
  if (g > 2) return 'check';
  return 'in';
}
type PurchaseWeek = { period: string; exGst: number; invoices: number; bySupplier: Record<string, number> };
type GmWeek = {
  weekStart: string; weekEnd: string; gm: number | null; coveragePct: number | null;
  coveredNet: number; totalNet: number; cogs?: number;
  byCat?: Record<string, { net: number; gm: number | null }>;
  topUncosted?: { name: string; net: number }[];
};
function labourVerdict(v: number | null) {
  if (v == null) return null;
  if (v <= ZONES.labour[0]) return 'in';
  if (v <= ZONES.labour[1]) return 'watch';
  return 'above';
}

type SalesDay = { date: string; weekday: string; gross: number; net: number; orders: number };
type LabourWeek = {
  label: string; start: string; end: string;
  wages: number; line_wages: number; owner_wages: number;
  line_cost: number; total_cost: number;
  gross_sales: number; net_sales: number;
  line_pct: number; total_pct: number;
};

const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

function mondayOf(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00Z');
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  return fmt(d);
}
function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
function zoneVerdict(v: number | null, [lo, hi]: readonly [number, number]) {
  if (v == null) return null;
  if (v < lo) return 'below';
  if (v > hi) return 'above';
  return 'in';
}

// Notion fetch with retry — a 429 / 5xx used to come back as an error body with no
// `results`, which readBlock treated as "no blocks" → ready:false ("still landing")
// even though the data was there. Now retries, then throws so failures aren't silent.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function notionFetch(path: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://api.notion.com/v1${path}`, {
      headers: { Authorization: `Bearer ${NOTION_API_KEY}`, 'Notion-Version': '2022-06-28' },
      cache: 'no-store',
    });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const wait = Number(res.headers.get('retry-after')) * 1000 || 500 * (attempt + 1);
      await new Promise((r) => setTimeout(r, Math.min(wait, 3000)));
      continue;
    }
    throw new Error(`Notion ${res.status} on ${path}`);
  }
}

// Reads the OS page's children ONCE and returns the JSON code blocks for each
// requested "<key>" marker (was three parallel full-page reads → rate limits).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readBlocks(keys: string[]): Promise<Record<string, any | null>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let blocks: any[] = [];
  let cursor: string | undefined;
  do {
    const data = await notionFetch(`/blocks/${NOTION_PAGE_ID}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`);
    blocks = blocks.concat(data.results || []);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const textOf = (b: any) => (b.code?.rich_text || []).map((r: any) => r.plain_text).join('');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: Record<string, any | null> = {};
  for (const key of keys) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const block = blocks.find((b: any) => b.type === 'code' && textOf(b).includes(`"${key}"`));
    try { out[key] = block ? JSON.parse(textOf(block)) : null; } catch { out[key] = null; }
  }
  return out;
}

export async function GET(req: NextRequest) {
  try {
    const blocks = await readBlocks(['sales_daily', 'labour_weekly', 'cash_ledger', 'gm_weekly', 'purchases']);
    const salesBlock = blocks.sales_daily, labourBlock = blocks.labour_weekly, cashBlock = blocks.cash_ledger;
    const days: SalesDay[] = salesBlock?.days || [];
    const labourWeeks: LabourWeek[] = labourBlock?.weeks || [];
    const labourByStart = new Map(labourWeeks.map((w) => [w.start, w]));

    const wk = new Map<string, { net: number; orders: number; days: SalesDay[] }>();
    for (const d of days) {
      const k = mondayOf(d.date);
      const cur = wk.get(k) || { net: 0, orders: 0, days: [] };
      cur.net += d.net || 0; cur.orders += d.orders || 0; cur.days.push(d);
      wk.set(k, cur);
    }

    const today = fmt(melbNowDate());
    const thisMon = mondayOf(today);
    const featStart = addDays(thisMon, -7);
    const prevStart = addDays(thisMon, -14);

    function weekMetrics(start: string) {
      const s = wk.get(start);
      if (!s || s.net <= 0) return null;
      const lw = labourByStart.get(start) ?? null;
      const sorted = [...s.days].sort((a, b) => b.net - a.net);
      const best = sorted[0] || null, worst = sorted[sorted.length - 1] || null;
      return {
        start, end: addDays(start, 6),
        net: round2(s.net), orders: s.orders,
        avgSale: s.orders > 0 ? round2(s.net / s.orders) : null,
        // Payroll basis (wage sheet). Null until that week's pay run is entered.
        labourCost: lw ? lw.line_cost : null,
        labourPct: lw ? lw.line_pct : null,
        totalLabourCost: lw ? lw.total_cost : null,
        totalLabourPct: lw ? lw.total_pct : null,
        best: best ? { weekday: best.weekday, date: best.date, net: round2(best.net) } : null,
        worst: worst ? { weekday: worst.weekday, date: worst.date, net: round2(worst.net) } : null,
      };
    }

    const feat = weekMetrics(featStart);
    const prev = weekMetrics(prevStart);
    // CD — cash difference: featured week + calendar-year running total.
    const cashWeeks: Record<string, { variance: number; n: number; days: [string, number][] }> = cashBlock?.weeks || {};
    const year = today.slice(0, 4);
    const cdWeek = cashWeeks[featStart] ?? null;
    let ytd = 0, ytdDays = 0;
    for (const w of Object.values(cashWeeks)) for (const [d, v] of w.days || []) if (d.startsWith(year) && d <= today) { ytd += v; ytdDays++; }
    const cashDiff = {
      week: cdWeek ? round2(cdWeek.variance) : null,
      weekDays: cdWeek?.n ?? 0,
      ytd: ytdDays ? round2(ytd) : null,
      ytdDays, year,
      firstWeek: Object.keys(cashWeeks).sort().find((k) => k.slice(0, 4) >= year || addDays(k, 6).startsWith(year)) ?? null,
    };

    // Gross margin: recipe (featured week) + Xero rolling 3-month + gap.
    const gmWeeks: GmWeek[] = blocks.gm_weekly?.weeks || [];
    const recipeWk = gmWeeks.find((w) => w.weekStart === featStart && w.gm != null) ?? null;
    const prevRecipeWk = gmWeeks.find((w) => w.weekStart === prevStart && w.gm != null) ?? null;
    const xero = xeroRollingGM(3);
    const r1 = (n: number) => Math.round(n * 10) / 10;

    // 4-week window ending with the featured week.
    const last4 = [0, 7, 14, 21].map((d) => addDays(featStart, -d));
    const sales4 = last4.every((w) => (wk.get(w)?.net ?? 0) > 0) ? last4.reduce((s, w) => s + (wk.get(w)?.net ?? 0), 0) : null;

    // Recipe GM over the same 4 weeks (cost-weighted), when all 4 are in.
    const rWeeks = last4.map((w) => gmWeeks.find((g) => g.weekStart === w && g.gm != null && g.cogs != null));
    const recipe4 = rWeeks.every(Boolean)
      ? (() => { const cov = rWeeks.reduce((s, g) => s + g!.coveredNet, 0); const cogs = rWeeks.reduce((s, g) => s + (g!.cogs ?? 0), 0); return cov > 0 ? r1((100 * (cov - cogs)) / cov) : null; })()
      : null;

    // Invoice GM over the same 4 weeks — only once the ledger reaches back that far.
    const pBlock = blocks.purchases;
    const pWeeks: PurchaseWeek[] = pBlock?.weeks || [];
    const ledgerCovers = pWeeks.some((p) => p.period <= last4[3]);
    const purchases4 = ledgerCovers ? pWeeks.filter((p) => last4.includes(p.period)).reduce((s, p) => s + p.exGst, 0) : null;
    const invoiceGM = purchases4 != null && sales4 ? r1((100 * (sales4 - purchases4)) / sales4) : null;
    const topSuppliers = ledgerCovers
      ? Object.entries(pWeeks.filter((p) => last4.includes(p.period)).reduce((acc, p) => {
          for (const [k, v] of Object.entries(p.bySupplier)) acc[k] = (acc[k] || 0) + v;
          return acc;
        }, {} as Record<string, number>)).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, ex]) => ({ name, exGst: round2(ex) }))
      : [];

    // Gap: invoices vs recipe (4 wk) when possible, else Xero 3-mo vs recipe (week).
    const gapBasis: 'invoices' | 'xero' | null = invoiceGM != null && recipe4 != null ? 'invoices'
      : recipeWk?.gm != null && xero ? 'xero' : null;
    const gap = gapBasis === 'invoices' ? r1(invoiceGM! - recipe4!)
      : gapBasis === 'xero' ? r1(xero!.pct - recipeWk!.gm!) : null;
    const gmHeadline = recipeWk?.gm ?? xero?.pct ?? null;

    const salesWoW = feat && prev && prev.net > 0 ? round2(((feat.net - prev.net) / prev.net) * 100) : null;

    return NextResponse.json({
      ready: !!feat, generatedAt: new Date().toISOString(),
      week: feat, prevWeek: prev, salesWoW,
      grossMargin: {
        pct: gmHeadline,
        recipe: recipeWk ? {
          pct: recipeWk.gm, coverage: recipeWk.coveragePct,
          byCat: recipeWk.byCat ?? {}, topUncosted: recipeWk.topUncosted ?? [],
          prevPct: prevRecipeWk?.gm ?? null,
        } : null,
        xero: xero ? { pct: xero.pct, label: xero.label, months: xero.months } : null,
        invoices: invoiceGM != null ? {
          pct: invoiceGM, recipe4, purchases: round2(purchases4!), sales: round2(sales4!),
          from: last4[3], to: addDays(featStart, 6), topSuppliers,
          flagged: pBlock?.flaggedCount ?? 0, updated: pBlock?.updated ?? null,
        } : null,
        gap, gapBasis,
      },
      zones: ZONES,
      scorecard: {
        grossMargin: { value: gmHeadline, verdict: zoneVerdict(gmHeadline, ZONES.grossMargin) },
        gmGap: { value: gap, verdict: gapVerdict(gap) },
        labour: { value: feat?.labourPct ?? null, verdict: labourVerdict(feat?.labourPct ?? null) },
        salesTrend: { value: salesWoW, verdict: salesWoW == null ? null : (salesWoW >= 0 ? 'up' : 'down') },
      },
      labourTotal: { value: feat?.totalLabourPct ?? null },
      ...(getRole(req) === 'owner' ? { cashDiff } : {}),
      meta: {
        labourBasis: 'payroll wages + 12% super ÷ net sales ex-GST',
        pending: feat && feat.labourPct == null ? 'Payroll for this week not in the wage sheet yet.' : '',
        labourUpdated: labourBlock?.updated ?? null,
      },
    });
  } catch (err) {
    console.error('weekly-flash error:', err);
    return NextResponse.json({ ready: false, note: 'Failed to build weekly flash' }, { status: 200 });
  }
}
