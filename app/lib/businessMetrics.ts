// ─────────────────────────────────────────────────────────────────────────────
// BUSINESS METRICS — maintained figures that aren't in a live app feed.
//
// Gross margin is shown two ways on the Weekly Flash:
//  1. RECIPE GM (weekly, automatic) — recipe costings × Square sales, from the
//     `gm_weekly` Notion block (apps-script/WeeklyGM.js). What margin SHOULD be.
//  2. XERO GM (rolling 3 months, below) — what margin ACTUALLY was. Monthly Xero
//     is lumpy (Sep 80.7% → Oct 65.3% purely on invoice timing), so it's only
//     read as a rolling 3-month total. The gap between the two = waste, comps,
//     over-portioning, or miscoded bills.
//
// Add each month's figures from the Xero P&L (accrual, ex-GST) once the month
// is reconciled: Total Income and Total Cost of Sales.
// ─────────────────────────────────────────────────────────────────────────────
export type XeroMonth = { month: string; income: number; cogs: number };

export const XERO_MONTHS: XeroMonth[] = [
  { month: '2026-08', income: 84455.96, cogs: 25776.50 },  // 69.5%
  { month: '2026-09', income: 91546.46, cogs: 17700.90 },  // 80.7%
  { month: '2026-10', income: 79075.27, cogs: 27457.74 },  // 65.3%
];

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => MONTH_ABBR[Number(ym.slice(5, 7)) - 1] ?? ym;

// Rolling n-month Xero GM: Σ gross profit ÷ Σ income over the latest n months.
export function xeroRollingGM(n = 3) {
  const months = [...XERO_MONTHS].sort((a, b) => a.month.localeCompare(b.month)).slice(-n);
  if (!months.length) return null;
  const income = months.reduce((s, m) => s + m.income, 0);
  const cogs = months.reduce((s, m) => s + m.cogs, 0);
  if (income <= 0) return null;
  return {
    pct: Math.round((1000 * (income - cogs)) / income) / 10,
    from: months[0].month,
    to: months[months.length - 1].month,
    label: months.length > 1 ? `${monthLabel(months[0].month)}–${monthLabel(months[months.length - 1].month)}` : monthLabel(months[0].month),
    months: months.map((m) => ({ month: m.month, pct: Math.round((1000 * (m.income - m.cogs)) / m.income) / 10 })),
  };
}
