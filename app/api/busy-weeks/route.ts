import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { SALES_NET_HISTORY } from '@/app/lib/salesHistory';
import { readSalesDaily } from '@/app/lib/salesDaily';

// Busy weeks for the Calendar's month view, from the last 3 years of Square net sales.
//
// For each Monday–Sunday week asked for, look at the same week 1, 2 and 3 years earlier
// (52, 104, 156 weeks back, so weekdays line up). For each of those years:
//   ratio = that week's net sales ÷ a typical week AROUND then
//   (typical = median complete week within 26 weeks either side — so growth from one year
//   to the next doesn't skew it).
// The week's score is the average of the ratios for the years we have (1 to 3).
// The Calendar shades a week when score ≥ BUSY_RATIO.
//
// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD  (any dates; snapped to their Mondays, max 20 weeks)
// → { threshold, weeks: { [monday]: { score, years: [{ yearsBack, week, sales, typical, ratio }] } } }

const BUSY_RATIO = 1.25;   // (not exported: route files may only export handlers + config)
const MAX_WEEKS = 20;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const toMs = (d: string) => Date.parse(d + 'T00:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const mondayOf = (d: string) => { const t = toMs(d); return iso(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY_MS); };
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const { searchParams } = new URL(req.url);
  const from = searchParams.get('from') || '';
  const to = searchParams.get('to') || '';
  if (!DAY.test(from) || !DAY.test(to) || to < from) return NextResponse.json({ error: 'from and to required (YYYY-MM-DD)' }, { status: 400 });

  // Daily sales: Square's net sales (seeded history) first; the live block only fills days the
  // history doesn't have (its (total − tips) ÷ 1.1 net reads ~5% lower — GST-free food).
  const daily = new Map<string, number>(Object.entries(SALES_NET_HISTORY));
  for (const [d, v] of await readSalesDaily()) if (!daily.has(d)) daily.set(d, v);

  // Weekly totals for complete weeks (6+ trading days — Christmas Day is closed).
  const weeks = new Map<string, { sum: number; n: number }>();
  for (const [d, v] of daily) {
    const m = mondayOf(d);
    const w = weeks.get(m) || { sum: 0, n: 0 };
    weeks.set(m, { sum: w.sum + v, n: w.n + 1 });
  }
  const complete = new Map([...weeks].filter(([, w]) => w.n >= 6).map(([m, w]) => [m, w.sum]));
  const typicalAround = (monday: string): number | null => {
    const t = toMs(monday);
    const around = [...complete].filter(([m]) => Math.abs(toMs(m) - t) <= 26 * 7 * DAY_MS).map(([, s]) => s).sort((a, b) => a - b);
    return around.length >= 12 ? around[Math.floor(around.length / 2)] : null;
  };

  const out: Record<string, { score: number | null; years: { yearsBack: number; week: string; sales: number; typical: number; ratio: number }[] }> = {};
  for (let m = toMs(mondayOf(from)), i = 0; m <= toMs(to) && i < MAX_WEEKS; m += 7 * DAY_MS, i++) {
    const monday = iso(m);
    const years = [];
    for (const k of [1, 2, 3]) {
      const past = iso(m - k * 364 * DAY_MS);
      const w = weeks.get(past);
      if (!w || w.n < 4) continue;                        // too little trading on file for that week
      const sales = (w.sum / w.n) * 7;                    // daily average × 7 (covers a closed day)
      const typical = typicalAround(past);
      if (!typical) continue;
      years.push({ yearsBack: k, week: past, sales: r2(sales), typical: r2(typical), ratio: r2(sales / typical) });
    }
    out[monday] = { score: years.length ? r2(years.reduce((a, y) => a + y.ratio, 0) / years.length) : null, years };
  }
  return NextResponse.json({ threshold: BUSY_RATIO, weeks: out });
}
