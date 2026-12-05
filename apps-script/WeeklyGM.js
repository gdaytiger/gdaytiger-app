// ─────────────────────────────────────────────────────────────────────────────
//  WEEKLY GM — recipe-based (theoretical) gross margin for the Weekly Flash.
//
//  For the last complete Mon–Sun (Melbourne):
//    COGS    = Σ qty sold × recipe unit cost      (unit cost = Sell × (1 − Profit%/100))
//    revenue = Σ line total after discounts ÷ 1.1 (ex-GST, same basis as sales_daily)
//    GM      = (revenue − COGS) ÷ revenue, over COSTED lines only
//  plus coverage = costed revenue ÷ all item revenue, so the number is only
//  trusted when most sales have a costing.
//
//  Notes on basis:
//  - Sheet "Profit %" is Profit ÷ GST-inclusive Retail, and recipe cost already
//    carries the 10% wastage line. So Sell × (1 − Profit%) recovers the ex-GST
//    recipe cost incl. wastage; dividing actual revenue by 1.1 puts the margin on
//    the same ex-GST footing as the Xero P&L.
//  - Uses TODAY's costings for every week (backfilled weeks are re-costed at
//    current ingredient prices — fine for trend, not a historical record).
//  - Attribution reuses MarginReview.js exactly (same maps, first-wins, fuzzy
//    fallback only for modifier-free buckets), so the two never disagree.
//
//  Writes a `gm_weekly` JSON block (rolling 26-week history, newest first) to the
//  TIGEROS OS Notion page. Read by /api/weekly-flash.
//  Entry points: runWeeklyGM() (hooked into runWeeklyMarginReview, Mon 6am),
//  backfillWeeklyGM() (one-off, last 8 weeks), printWeeklyGM() (preview, no write).
// ─────────────────────────────────────────────────────────────────────────────

var GM_KEY           = 'gm_weekly';
var GM_HISTORY_WEEKS = 26;
var GM_TZ            = 'Australia/Melbourne';

function runWeeklyGM() {
  var week = buildWeeklyGM_(1);
  gmSave_([week]);
  Logger.log('Weekly GM %s→%s: %s%% on %s%% coverage (costed $%s of $%s ex-GST).',
             week.weekStart, week.weekEnd, week.gm, week.coveragePct, week.coveredNet, week.totalNet);
}

function backfillWeeklyGM() {
  var weeks = [];
  for (var n = 8; n >= 1; n--) {
    var w = buildWeeklyGM_(n);
    weeks.push(w);
    Logger.log('%s: %s%% (coverage %s%%)', w.weekStart, w.gm, w.coveragePct);
  }
  gmSave_(weeks);
}

function printWeeklyGM() {
  Logger.log(JSON.stringify(buildWeeklyGM_(1), null, 2));
}

// weeksBack = 1 → last complete Mon–Sun in Melbourne.
function gmWeekWindow_(weeksBack) {
  var now      = new Date();
  var todayStr = Utilities.formatDate(now, GM_TZ, 'yyyy-MM-dd');
  var dow      = parseInt(Utilities.formatDate(now, GM_TZ, 'u'), 10);   // 1 = Mon … 7 = Sun
  var today    = new Date(todayStr + 'T12:00:00Z');                     // date-math anchor
  var thisMon  = new Date(today.getTime() - (dow - 1) * 86400000);
  var start    = new Date(thisMon.getTime() - 7 * weeksBack * 86400000);
  var nextMon  = new Date(start.getTime() + 7 * 86400000);
  function ymd(d) { return d.toISOString().slice(0, 10); }
  // Melbourne midnight as RFC3339 with that day's own UTC offset (handles DST).
  function midnight(ds) { return ds + 'T00:00:00' + Utilities.formatDate(new Date(ds + 'T12:00:00Z'), GM_TZ, 'XXX'); }
  return {
    start: ymd(start), end: ymd(new Date(nextMon.getTime() - 86400000)),
    startIso: midnight(ymd(start)), endIso: midnight(ymd(nextMon)),
  };
}

function buildWeeklyGM_(weeksBack) {
  var w        = gmWeekWindow_(weeksBack || 1);
  var buckets  = mrFetchSquareBuckets_(w.startIso, w.endIso);
  var products = mrFetchCostings_().products;
  var entries  = mrExplicitEntries_();

  var totalNet = 0, coveredNet = 0, cogs = 0;
  var cats = {};        // category → { net, cogs }
  var uncosted = {};    // display → net

  for (var key in buckets) {
    var b   = buckets[key];
    var net = (b.net || 0) / 100 / 1.1;
    totalNet += net;

    var product = mrAttribute_(b, entries, products);
    if (!product && !b.mods) product = mrResolveProduct_(b.itemName, products);

    if (product && product.sell != null && product.margin != null) {
      var unitCost = product.sell * (1 - product.margin / 100);
      var c = b.qty * unitCost;
      cogs       += c;
      coveredNet += net;
      var cat = product.category || 'Other';
      if (!cats[cat]) cats[cat] = { net: 0, cogs: 0 };
      cats[cat].net  += net;
      cats[cat].cogs += c;
    } else {
      uncosted[b.display] = (uncosted[b.display] || 0) + net;
    }
  }

  function pct(num, den) { return den > 0 ? Math.round(1000 * num / den) / 10 : null; }
  var byCat = {};
  Object.keys(cats).forEach(function (k) {
    byCat[k] = { net: r2(cats[k].net), gm: pct(cats[k].net - cats[k].cogs, cats[k].net) };
  });
  var topUncosted = Object.keys(uncosted)
    .map(function (k) { return { name: k, net: r2(uncosted[k]) }; })
    .sort(function (a, b) { return b.net - a.net; })
    .slice(0, 6);

  return {
    weekStart:   w.start,
    weekEnd:     w.end,
    gm:          pct(coveredNet - cogs, coveredNet),
    cogs:        r2(cogs),
    coveredNet:  r2(coveredNet),
    totalNet:    r2(totalNet),
    coveragePct: pct(coveredNet, totalNet),
    byCat:       byCat,
    topUncosted: topUncosted,
  };
}

// Merge weeks into the stored history (replace same weekStart), keep newest 26.
function gmSave_(newWeeks) {
  var existing = gmReadBlock_();
  var byStart = {};
  ((existing && existing.weeks) || []).forEach(function (x) { byStart[x.weekStart] = x; });
  newWeeks.forEach(function (x) { byStart[x.weekStart] = x; });
  var weeks = Object.keys(byStart).sort().reverse().slice(0, GM_HISTORY_WEEKS)
    .map(function (k) { return byStart[k]; });
  gmWriteBlock_({ type: GM_KEY, updated: new Date().toISOString(), weeks: weeks });
}

function gmPageBlocks_() {
  var headers = { 'Authorization': 'Bearer ' + SIP_NOTION_API_KEY, 'Notion-Version': '2022-06-28' };
  var all = [], cursor = null;
  do {
    var url = 'https://api.notion.com/v1/blocks/' + SIP_NOTION_PAGE_ID + '/children?page_size=100' + (cursor ? '&start_cursor=' + cursor : '');
    var data = JSON.parse(UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true }).getContentText());
    if (data.object === 'error') throw new Error('Notion read error: ' + data.message);
    all = all.concat(data.results || []);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return all;
}

function gmBlockText_(b) {
  return (b.code && b.code.rich_text || []).map(function (r) { return r.plain_text; }).join('');
}

function gmFindBlock_(blocks, key) {
  var k = '"' + (key || GM_KEY) + '"';
  return blocks.find(function (b) { return b.type === 'code' && gmBlockText_(b).indexOf(k) !== -1; }) || null;
}

function gmReadBlock_() {
  var block = gmFindBlock_(gmPageBlocks_());
  if (!block) return null;
  try { return JSON.parse(gmBlockText_(block)); } catch (e) { return null; }
}

function gmWriteBlock_(payload) { gmWriteBlockKey_(GM_KEY, payload); }

// Upsert a JSON code block identified by its "<key>" marker on the OS page.
// Shared by WeeklyGM (gm_weekly) and PurchaseLedger (purchases).
function gmWriteBlockKey_(key, payload) {
  var headers = { 'Authorization': 'Bearer ' + SIP_NOTION_API_KEY, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' };
  var json = JSON.stringify(payload);
  var chunks = [];
  for (var i = 0; i < json.length; i += 1900) chunks.push({ type: 'text', text: { content: json.slice(i, i + 1900) } });
  if (chunks.length > 100) throw new Error(key + ' payload too large for one Notion block');
  var blockBody = { type: 'code', code: { language: 'json', rich_text: chunks } };

  var existing = gmFindBlock_(gmPageBlocks_(), key);
  var res = existing
    ? UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + existing.id, { method: 'patch', headers: headers, payload: JSON.stringify(blockBody), muteHttpExceptions: true })
    : UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + SIP_NOTION_PAGE_ID + '/children', { method: 'patch', headers: headers, payload: JSON.stringify({ children: [blockBody] }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Notion write failed: ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300));
}
