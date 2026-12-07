// ═══════════════════════════════════════════════════════════════════════════════
//  ResearchSales.gs — Research agent "Sales Movers" (Socials → Research in TigerOS).
//
//  Last complete Mon–Sun week vs the average of the 4 weeks before it, by menu item
//  (Square line-item name, with a trailing "(DINE IN)" / "(TAKEAWAY)" dropped so both
//  versions of a drink count as one), from the same sales orders as SalesDaily
//  (completed, plus paid me&u orders — sqIsSale_).
//  Each item is judged against the week as a whole: if the week sold 11% fewer items
//  overall, an item is "expected" to sell 11% fewer too, and only moves beyond that count.
//    rising  — sold ≥ RS_MIN_QTY last week and ≥ RS_MIN_CHANGE above expected
//    falling — averaged ≥ RS_MIN_QTY and ≥ RS_MIN_CHANGE below expected
//    (both ranked by units gained / lost, not by %)
//    new     — not sold in the 4 weeks before, ≥ RS_MIN_NEW last week
//    top     — best sellers last week
//  Writes a `research_sales` JSON block on the OS page (read by /api/research).
//  Runs Mondays 5am from Scheduler.gs. runResearchSales to run now; previewResearchSales
//  logs the result without writing.
// ═══════════════════════════════════════════════════════════════════════════════

var RS_WEEKS_BACK = 4;
var RS_MIN_QTY = 10;        // ignore tiny sellers — 2 → 4 isn't a trend
var RS_MIN_NEW = 5;
var RS_MIN_CHANGE = 0.2;    // ±20%
var RS_LIST = 5;            // items per list
var RS_SERVICE_TAG = /\s*\((DINE[ -]?IN|EAT[ -]?IN|TAKE[ -]?AWAY)\)\s*$/i;  // same drink, two buttons

function runResearchSales() { return rsRun_(true); }
function previewResearchSales() { return rsRun_(false); }

function rsRun_(write) {
  var payload;
  try {
    var wk = sdLastCompleteWeek_();
    var weeks = [];                                   // [0] = last week, [1..4] = the weeks before
    for (var k = 0; k <= RS_WEEKS_BACK; k++) {
      var start = sdAddDays_(wk.start, -7 * k), end = sdAddDays_(wk.endExcl, -7 * k);
      weeks.push(rsItemTotals_(sdFetchWeekOrders_(start, end)));
    }
    payload = rsCompare_(weeks);
    payload.week = { start: wk.startKey, end: wk.endKey };
    payload.error = null;
  } catch (err) {
    payload = { error: String((err && err.message) || err) };
  }
  payload.type = 'research_sales';
  payload.updated = new Date().toISOString();
  Logger.log(JSON.stringify(payload, null, 1));
  if (write) mbWriteBlock_('research_sales', payload);   // MorningBrief.gs helper
  return payload;
}

// { itemName: { qty, net } } for one week of orders. net = after discounts, ex-GST.
function rsItemTotals_(orders) {
  var out = {};
  orders.forEach(function (o) {
    (o.line_items || []).forEach(function (li) {
      var name = String(li.name || '').replace(RS_SERVICE_TAG, '').trim();
      if (!name || li.item_type === 'CUSTOM_AMOUNT') return;
      var q = Number(li.quantity) || 0;
      var net = ((li.total_money && li.total_money.amount) || 0) / 100 / 1.1;
      var t = out[name] || (out[name] = { qty: 0, net: 0 });
      t.qty += q; t.net += net;
    });
  });
  return out;
}

function rsCompare_(weeks) {
  var last = weeks[0], prev = weeks.slice(1);
  var names = {};
  weeks.forEach(function (w) { Object.keys(w).forEach(function (n) { names[n] = true; }); });
  var sumQty = function (w) { return Object.keys(w).reduce(function (a, n) { return a + w[n].qty; }, 0); };
  var lastTotal = sumQty(last);
  var avgTotal = prev.reduce(function (a, w) { return a + sumQty(w); }, 0) / prev.length;
  var factor = avgTotal > 0 ? lastTotal / avgTotal : 1;   // how busy last week was vs usual
  var rows = Object.keys(names).map(function (n) {
    var avg = prev.reduce(function (a, w) { return a + ((w[n] && w[n].qty) || 0); }, 0) / prev.length;
    var qty = (last[n] && last[n].qty) || 0;
    var expected = avg * factor;
    return { name: n, qty: Math.round(qty), avg: Math.round(avg * 10) / 10, expected: Math.round(expected),
      change: expected > 0 ? Math.round((qty - expected) / expected * 100) : null,
      net: Math.round(((last[n] && last[n].net) || 0)) };
  });
  var r = function (list) { return list.slice(0, RS_LIST); };
  return {
    // Ranked by units gained / lost vs expected, so a big seller up 88% beats water up 276%.
    rising: r(rows.filter(function (x) { return x.qty >= RS_MIN_QTY && x.avg > 0 && x.change >= RS_MIN_CHANGE * 100; })
      .sort(function (a, b) { return (b.qty - b.expected) - (a.qty - a.expected); })),
    falling: r(rows.filter(function (x) { return x.avg >= RS_MIN_QTY && x.change !== null && x.change <= -RS_MIN_CHANGE * 100; })
      .sort(function (a, b) { return (a.qty - a.expected) - (b.qty - b.expected); })),
    newItems: r(rows.filter(function (x) { return x.avg === 0 && x.qty >= RS_MIN_NEW; })
      .sort(function (a, b) { return b.qty - a.qty; })),
    top: r(rows.filter(function (x) { return x.qty > 0; }).sort(function (a, b) { return b.qty - a.qty; })),
    totals: { items: Math.round(lastTotal), avgItems: Math.round(avgTotal), weekChange: Math.round((factor - 1) * 100) },
  };
}
