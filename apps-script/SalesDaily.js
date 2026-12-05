// ═══════════════════════════════════════════════════════════════════════════════
//  SalesDaily.gs
//  Polls Square Orders daily, buckets sales by Melbourne trading day, and writes
//  a `sales_daily` JSON block to the TIGEROS Notion OS page. The dashboard /
//  labour analysis reads it via /api/sales-daily and divides labour hours+cost
//  (from /api/labour, Deputy) by daily sales to expose the winter staff-cost
//  blowout (staff cost % = labour ÷ sales, per day).
//
//  Mirrors PaymentFeeTracker.gs exactly:
//    - sheet accumulator (avoids the 6-min execution cap on a long backfill)
//    - backfill stepper every 10 min, self-deletes when the window is covered
//    - daily incremental update + Notion block upsert
//
//  ── SETUP (one-off) ────────────────────────────────────────────────────────
//   1. Script Properties already need (both present from existing trackers):
//        SQUARE_ACCESS_TOKEN  (ORDERS_READ scope — used by TakeawayCupCounter)
//        NOTION_API_KEY       (used by SyncCostingsToNotion / PaymentFeeTracker)
//   2. Open the editor, select installSalesDaily, click Run, grant scopes.
//   3. (Optional) printSalesDailySummary() previews the payload without writing.
//
//  Sales convention (matches the "Gross Staff Cost/Gross Sales=Staff Cost %" sheet):
//    gross = (total_money − total_tip_money)  [incl GST, excl tips]
//    net   = gross / 1.1                       [ex-GST, same flat divide as the sheet]
// ═══════════════════════════════════════════════════════════════════════════════

var SD_SHEET_ID        = '1M5VwhnaOjL29rUh3LC4JmL_4oriqIviMvUs7vd-2NTI'; // Coffee Costings
var SD_TAB_NAME        = 'Sales Daily';
var SD_NOTION_PAGE_ID  = '3403c99c0e858113a941c2118b3cdef9';             // TIGEROS OS page
var SD_ROLLING_DAYS    = 400;   // window surfaced in the block — over a year, so TigerOS always has
                                // "same day last year" (Roster Check, Calendar busy weeks). Was 180.
var SD_KEEP_DAYS       = 420;   // trim rows older than this
var SD_WINDOW_DAYS     = 30;    // backfill chunk size
var SD_TZ              = 'Australia/Melbourne';
var SD_GST_DIVISOR     = 1.1;

var SD_PK_LOCATION  = 'SD_LOCATION_ID';

// Which Square orders count as a sale — shared by SalesDaily, MorningBrief, MarginReview and
// TakeawayCupCounter. COMPLETED orders, plus OPEN orders that are fully paid: me&u (table QR
// ordering, via Doshii) leaves its orders OPEN because the pickup is never marked collected,
// though they're paid in full. Counting COMPLETED only dropped ~10 orders / ~5% of sales a day.
// Open orders with money still owing (an unpaid tab) are not counted.
var SQ_SALE_STATES = ['COMPLETED', 'OPEN'];
var SD_DAILY_LOOKBACK = 3;   // nightly update re-fetches this many days (rows are overwritten, not added)
function sqIsSale_(o) {
  if (o.state === 'COMPLETED') return true;
  if (o.state !== 'OPEN') return false;
  var paid = (o.tenders || []).reduce(function (a, t) { return a + ((t.amount_money && t.amount_money.amount) || 0); }, 0);
  var total = (o.total_money && o.total_money.amount) || 0;
  var due = o.net_amount_due_money ? o.net_amount_due_money.amount : total - paid;
  return paid > 0 && due <= 0;
}
var SD_PK_BF_END    = 'SD_BACKFILL_END';
var SD_PK_BF_DONE   = 'SD_BACKFILL_DONE';

// ─────────────────────────────────────────────────────────────────────────────
//  ENTRY POINTS
// ─────────────────────────────────────────────────────────────────────────────

function installSalesDaily() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'runSalesDailyBackfillStep' || fn === 'runDailySalesUpdate') {
      ScriptApp.deleteTrigger(t);
    }
  });
  PropertiesService.getScriptProperties().deleteProperty(SD_PK_BF_DONE);

  sdCacheLocation_();

  // Backfill every 10 min until SD_ROLLING_DAYS covered, then self-deletes.
  ScriptApp.newTrigger('runSalesDailyBackfillStep').timeBased().everyMinutes(10).create();
  // Daily incremental, ~12:30am (before payment fees 1am, margin review 6am).
  ScriptApp.newTrigger('runDailySalesUpdate').timeBased().everyDays(1).atHour(0).nearMinute(30).create();

  Logger.log('✓ SalesDaily installed. Backfill every 10min (self-deletes), daily update ~12:30am.');
}

// One 30-day chunk of the backfill. Self-deletes its trigger when done.
function runSalesDailyBackfillStep() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty(SD_PK_BF_DONE) === 'true') { sdDeleteTrigger_('runSalesDailyBackfillStep'); return; }

  var sheet = sdGetSheet_();
  var endStr = props.getProperty(SD_PK_BF_END);
  var end;
  if (endStr) {
    end = sdParseDateKey_(endStr);
  } else {
    end = new Date(); end.setHours(0, 0, 0, 0); // today 00:00 local
  }
  var start  = sdAddDays_(end, -SD_WINDOW_DAYS);
  var cutoff = sdAddDays_(new Date(), -SD_ROLLING_DAYS);

  Logger.log('SalesDaily backfill window: %s → %s', sdDateKey_(start), sdDateKey_(end));
  var daily = sdFetchDailyTotals_(start, end);
  sdUpsertDailyRows_(sheet, daily);

  if (start <= cutoff) {
    props.setProperty(SD_PK_BF_DONE, 'true');
    props.deleteProperty(SD_PK_BF_END);
    sdDeleteTrigger_('runSalesDailyBackfillStep');
    Logger.log('✓ SalesDaily backfill complete (reached %s). Writing summary.', sdDateKey_(start));
    sdComputeAndWriteSummary_(sheet);
  } else {
    props.setProperty(SD_PK_BF_END, sdDateKey_(start));
    Logger.log('SalesDaily backfill progress: down to %s, continuing...', sdDateKey_(start));
  }
}

// One-off after raising SD_ROLLING_DAYS: backfill from the oldest day already in the sheet back
// to the new window (30 days per step, every 10 min — about an hour for 180 → 400 days). The days
// already held aren't fetched again. The block grows as it goes; Notion is written at the end.
function extendSalesDailyHistory() {
  var sheet = sdGetSheet_();
  var last = sheet.getLastRow();
  var oldest = null;
  if (last >= 2) sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function (v) {
    var k = sdCellDate_(v[0]); if (k && (!oldest || k < oldest)) oldest = k;
  });
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty(SD_PK_BF_DONE);
  if (oldest) props.setProperty(SD_PK_BF_END, oldest); else props.deleteProperty(SD_PK_BF_END);
  sdDeleteTrigger_('runSalesDailyBackfillStep');
  ScriptApp.newTrigger('runSalesDailyBackfillStep').timeBased().everyMinutes(10).create();
  Logger.log('SalesDaily: extending back from %s to %s days — backfill runs every 10 min, then stops itself.', oldest || 'today', SD_ROLLING_DAYS);
}

// One-off after the me&u fix (orders left OPEN but paid): re-fetch the whole window from today
// back, so every day includes me&u. 30 days per step every 10 min — about 2½ hours for 400 days.
// Rows are overwritten in place (sdUpsertDailyRows_); Notion is written at the end.
function refetchSalesDaily() {
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty(SD_PK_BF_DONE);
  props.deleteProperty(SD_PK_BF_END);          // start from today
  sdDeleteTrigger_('runSalesDailyBackfillStep');
  ScriptApp.newTrigger('runSalesDailyBackfillStep').timeBased().everyMinutes(10).create();
  Logger.log('SalesDaily: re-fetching %s days (incl. paid open orders, e.g. me&u) — every 10 min, then stops itself.', SD_ROLLING_DAYS);
}

// Daily incremental — yesterday's totals + summary refresh.
// Runs nightly from runDailyPaymentFeeUpdate (PaymentFeeTracker.gs, 1am): its own 12:30am trigger
// went missing (Dec 2026) and the script is at Apps Script's 20-trigger limit. Once a day only —
// safe if a trigger of its own is ever added back.
function runDailySalesUpdateOnce_() {
  var props = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), SD_TZ, 'yyyy-MM-dd');
  if (props.getProperty('SD_LAST_DAILY') === today) return;
  props.setProperty('SD_LAST_DAILY', today);
  runDailySalesUpdate();
}

function runDailySalesUpdate() {
  var sheet = sdGetSheet_();
  var end = new Date(); end.setHours(0, 0, 0, 0);  // today 00:00
  var start = sdAddDays_(end, -SD_DAILY_LOOKBACK);  // last few days, so a missed night fills itself in
  var daily = sdFetchDailyTotals_(start, end);
  sdUpsertDailyRows_(sheet, daily);
  sdTrimOldRows_(sheet);
  sdComputeAndWriteSummary_(sheet);
  try { runFlashExtras(); } catch (e) { Logger.log('flash_extras failed (non-fatal): ' + e); }
  try { runLabourWeekly(); } catch (e) { Logger.log('labour_weekly failed (non-fatal): ' + e); }
}

// Diagnostic: log the current rolling payload without writing to Notion.
function printSalesDailySummary() {
  Logger.log(JSON.stringify(sdBuildSummary_(sdGetSheet_()), null, 2));
}

// ─────────────────────────────────────────────────────────────────────────────
//  SQUARE — Orders.search for a date range, bucketed by Melbourne local date
//  Returns { 'YYYY-MM-DD': { gross, tax, tip, orders } } in DOLLARS.
// ─────────────────────────────────────────────────────────────────────────────

function sdFetchDailyTotals_(startInclusive, endExclusive) {
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  if (!token) { Logger.log('SD: SQUARE_ACCESS_TOKEN not set.'); return {}; }
  var locationId = PropertiesService.getScriptProperties().getProperty(SD_PK_LOCATION) || sdCacheLocation_();

  var startIso = startInclusive.toISOString();
  var endIso   = endExclusive.toISOString();
  var out = {};
  var cursor = null;
  var safety = 0;

  do {
    var body = {
      location_ids: [locationId],
      query: {
        filter: {
          date_time_filter: { created_at: { start_at: startIso, end_at: endIso } },
          state_filter: { states: SQ_SALE_STATES }
        },
        sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' }
      },
      limit: 500
    };
    if (cursor) body.cursor = cursor;

    var resp = UrlFetchApp.fetch('https://connect.squareup.com/v2/orders/search', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token, 'Square-Version': '2024-06-04' },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      Logger.log('SD Orders.search failed: %s %s', resp.getResponseCode(), resp.getContentText().slice(0, 400));
      break;
    }

    var json = JSON.parse(resp.getContentText());
    (json.orders || []).filter(sqIsSale_).forEach(function (o) {
      var key = Utilities.formatDate(new Date(o.created_at), SD_TZ, 'yyyy-MM-dd');
      var total = (o.total_money && o.total_money.amount) || 0;
      var tip   = (o.total_tip_money && o.total_tip_money.amount) || 0;
      var tax   = (o.total_tax_money && o.total_tax_money.amount) || 0;
      var grossCents = total - tip; // incl GST, excl tips
      if (!out[key]) out[key] = { gross: 0, tax: 0, tip: 0, orders: 0 };
      out[key].gross  += grossCents / 100;
      out[key].tax    += tax / 100;
      out[key].tip    += tip / 100;
      out[key].orders += 1;
    });

    cursor = json.cursor || null;
    safety++;
  } while (cursor && safety < 100);

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
//  SHEET ACCUMULATOR
//  Columns: A=Date(YYYY-MM-DD) B=Gross C=Tax D=Tip E=Orders
// ─────────────────────────────────────────────────────────────────────────────

function sdGetSheet_() {
  var ss = SpreadsheetApp.openById(SD_SHEET_ID);
  var sh = ss.getSheetByName(SD_TAB_NAME);
  if (!sh) {
    sh = ss.insertSheet(SD_TAB_NAME);
    sh.getRange(1, 1, 1, 5).setValues([['Date', 'Gross', 'Tax', 'Tip', 'Orders']]);
  }
  return sh;
}

function sdUpsertDailyRows_(sheet, dailyMap) {
  var keys = Object.keys(dailyMap);
  if (!keys.length) return;
  var last = sheet.getLastRow();
  var existing = {};
  if (last >= 2) {
    var vals = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < vals.length; i++) existing[sdCellDate_(vals[i][0])] = i + 2; // row index
  }
  keys.sort().forEach(function (key) {
    var d = dailyMap[key];
    var row = [key, d.gross, d.tax, d.tip, d.orders];
    if (existing[key]) {
      sheet.getRange(existing[key], 1, 1, 5).setValues([row]);
    } else {
      sheet.appendRow(row);
    }
  });
}

function sdTrimOldRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return;
  var cutoff = sdDateKey_(sdAddDays_(new Date(), -SD_KEEP_DAYS));
  var vals = sheet.getRange(2, 1, last - 1, 1).getValues();
  // Rows are appended over time but not guaranteed sorted; collect deletions.
  var toDelete = [];
  for (var i = 0; i < vals.length; i++) {
    if (sdCellDate_(vals[i][0]) < cutoff) toDelete.push(i + 2);
  }
  // Delete bottom-up so indices stay valid.
  toDelete.sort(function (a, b) { return b - a; }).forEach(function (r) { sheet.deleteRow(r); });
}

// ─────────────────────────────────────────────────────────────────────────────
//  SUMMARY → NOTION BLOCK
// ─────────────────────────────────────────────────────────────────────────────

function sdBuildSummary_(sheet) {
  var last = sheet.getLastRow();
  var days = [];
  if (last >= 2) {
    var vals = sheet.getRange(2, 1, last - 1, 5).getValues();
    var cutoff = sdDateKey_(sdAddDays_(new Date(), -SD_ROLLING_DAYS));
    var dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    vals.forEach(function (v) {
      var key = sdCellDate_(v[0]);
      if (!key || key < cutoff) return;
      var gross = Number(v[1]) || 0;
      var parts = key.split('-');
      var dt = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      days.push({
        date: key,
        weekday: dayNames[dt.getDay()],
        gross: Math.round(gross * 100) / 100,
        net: Math.round((gross / SD_GST_DIVISOR) * 100) / 100,
        tax: Math.round((Number(v[2]) || 0) * 100) / 100,
        tip: Math.round((Number(v[3]) || 0) * 100) / 100,
        orders: Number(v[4]) || 0
      });
    });
    days.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  }
  return { type: 'sales_daily', updated: new Date().toISOString(), tz: SD_TZ, days: days };
}

function sdComputeAndWriteSummary_(sheet) {
  sdWriteToNotion_(sdBuildSummary_(sheet));
}

function sdWriteToNotion_(payload) {
  var key = PropertiesService.getScriptProperties().getProperty('NOTION_API_KEY');
  if (!key) { Logger.log('SD: NOTION_API_KEY not set.'); return; }
  var json = JSON.stringify(payload);
  var headers = {
    'Authorization': 'Bearer ' + key,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json'
  };

  var allBlocks = [];
  var cursor = null;
  do {
    var url = 'https://api.notion.com/v1/blocks/' + SD_NOTION_PAGE_ID + '/children?page_size=100';
    if (cursor) url += '&start_cursor=' + cursor;
    var res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
    var data = JSON.parse(res.getContentText());
    allBlocks = allBlocks.concat(data.results || []);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);

  var existing = allBlocks.find(function (b) {
    if (b.type !== 'code') return false;
    var text = (b.code && b.code.rich_text || []).map(function (r) { return r.plain_text; }).join('');
    return text.indexOf('"sales_daily"') !== -1;
  });

  // Notion caps a rich_text item at 2000 chars — chunk the JSON.
  var chunks = [];
  for (var i = 0; i < json.length; i += 1900) {
    chunks.push({ type: 'text', text: { content: json.slice(i, i + 1900) } });
  }
  var blockBody = JSON.stringify({ type: 'code', code: { language: 'json', rich_text: chunks } });

  if (existing) {
    UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + existing.id,
      { method: 'PATCH', headers: headers, payload: blockBody, muteHttpExceptions: true });
  } else {
    UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + SD_NOTION_PAGE_ID + '/children',
      { method: 'PATCH', headers: headers,
        payload: JSON.stringify({ children: [JSON.parse(blockBody)] }), muteHttpExceptions: true });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function sdCacheLocation_() {
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  if (!token) throw new Error('SQUARE_ACCESS_TOKEN not set.');
  var resp = UrlFetchApp.fetch('https://connect.squareup.com/v2/locations', {
    headers: { Authorization: 'Bearer ' + token, 'Square-Version': '2024-06-04' },
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) throw new Error('Could not list Square locations: ' + resp.getContentText().slice(0, 300));
  var locs = JSON.parse(resp.getContentText()).locations || [];
  var primary = locs.find(function (l) { return l.status === 'ACTIVE'; }) || locs[0];
  if (!primary) throw new Error('No Square locations found.');
  PropertiesService.getScriptProperties().setProperty(SD_PK_LOCATION, primary.id);
  Logger.log('SD cached Square location: %s (%s)', primary.name, primary.id);
  return primary.id;
}

function sdDateKey_(date)  { return Utilities.formatDate(date, SD_TZ, 'yyyy-MM-dd'); }
function sdCellDate_(v) { return (v instanceof Date) ? Utilities.formatDate(v, SD_TZ, 'yyyy-MM-dd') : String(v); }
function sdParseDateKey_(key) { var p = key.split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
function sdAddDays_(date, days) { var d = new Date(date.getTime()); d.setDate(d.getDate() + days); return d; }
function sdDeleteTrigger_(fn) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === fn) ScriptApp.deleteTrigger(t); });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  FLASH EXTRAS — last-complete-week CATEGORY MIX + DAY-PART for the Weekly Flash.
//  Written as a separate `flash_extras` JSON block on the same TIGEROS OS page,
//  read by /api/flash-extras. Recomputed each nightly run (small, no accumulator).
//
//  Category: order line-items → catalog reporting-category map (ORDERS + CATALOG
//  scopes, same as the rest of this file — no Reporting-API scope needed).
//  Day-part: order gross (total − tip) bucketed by Melbourne clock hour.
//  Both mix + day-part are divided by SD_GST_DIVISOR → ex-GST, to match the
//  net-sales convention used everywhere else in the flash.
//  Week: the last COMPLETE Mon–Sun (matches the app's /api/weekly-flash window).
// ═══════════════════════════════════════════════════════════════════════════════

function runFlashExtras() {
  var payload = sdBuildFlashExtras_();
  sdWriteExtrasToNotion_(payload);
  Logger.log('✓ flash_extras: %s → %s | %s categories, %s hours',
    payload.week_start, payload.week_end, payload.mix.length, payload.day_part.length);
}

// Diagnostic — preview without writing to Notion.
function printFlashExtras() {
  Logger.log(JSON.stringify(sdBuildFlashExtras_(), null, 2));
}

// Last complete Mon–Sun as { start:Date(local 00:00), endExcl:Date, startKey, endKey }.
function sdLastCompleteWeek_() {
  var todayKey = Utilities.formatDate(new Date(), SD_TZ, 'yyyy-MM-dd');
  var today = sdParseDateKey_(todayKey);          // local midnight today
  var dow = today.getDay();                        // 0=Sun..6=Sat
  var thisMon = sdAddDays_(today, dow === 0 ? -6 : 1 - dow);
  var start = sdAddDays_(thisMon, -7);             // Monday of last week
  return { start: start, endExcl: thisMon, startKey: sdDateKey_(start), endKey: sdDateKey_(sdAddDays_(thisMon, -1)) };
}

// variationId -> reporting-category name, from the catalog.
function sdBuildCatalogCategoryMap_(token) {
  var catNames = {}, varToCat = {};
  function pull(type, handle) {
    var cursor = null, safety = 0;
    do {
      var url = 'https://connect.squareup.com/v2/catalog/list?types=' + type + (cursor ? '&cursor=' + cursor : '');
      var r = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token, 'Square-Version': '2024-06-04' }, muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) { Logger.log('SD catalog %s failed: %s', type, r.getResponseCode()); return; }
      var j = JSON.parse(r.getContentText());
      (j.objects || []).forEach(handle);
      cursor = j.cursor || null; safety++;
    } while (cursor && safety < 50);
  }
  pull('CATEGORY', function (o) { if (o.type === 'CATEGORY') catNames[o.id] = (o.category_data && o.category_data.name) || 'Uncategorised'; });
  pull('ITEM', function (o) {
    if (o.type !== 'ITEM') return;
    var d = o.item_data || {};
    var catId = (d.reporting_category && d.reporting_category.id) || d.category_id || (d.categories && d.categories[0] && d.categories[0].id) || null;
    var catName = catId ? (catNames[catId] || 'Uncategorised') : 'Uncategorised';
    (d.variations || []).forEach(function (v) { if (v && v.id) varToCat[v.id] = catName; });
  });
  return varToCat;
}

// Orders (with line-items) for a local date window. Mirrors sdFetchDailyTotals_.
function sdFetchWeekOrders_(startInclusive, endExclusive) {
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  var locationId = PropertiesService.getScriptProperties().getProperty(SD_PK_LOCATION) || sdCacheLocation_();
  var out = [], cursor = null, safety = 0;
  do {
    var body = {
      location_ids: [locationId],
      query: {
        filter: { date_time_filter: { created_at: { start_at: startInclusive.toISOString(), end_at: endExclusive.toISOString() } },
                  state_filter: { states: SQ_SALE_STATES } },
        sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' }
      }, limit: 500
    };
    if (cursor) body.cursor = cursor;
    var resp = UrlFetchApp.fetch('https://connect.squareup.com/v2/orders/search', {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token, 'Square-Version': '2024-06-04' },
      payload: JSON.stringify(body), muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) { Logger.log('SD week orders failed: %s', resp.getResponseCode()); break; }
    var json = JSON.parse(resp.getContentText());
    out = out.concat((json.orders || []).filter(sqIsSale_));
    cursor = json.cursor || null; safety++;
  } while (cursor && safety < 100);
  return out;
}

function sdBuildFlashExtras_() {
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  var wk = sdLastCompleteWeek_();
  var orders = sdFetchWeekOrders_(wk.start, wk.endExcl);
  var varToCat = sdBuildCatalogCategoryMap_(token);

  var mix = {}, hours = {};
  orders.forEach(function (o) {
    var grossCents = ((o.total_money && o.total_money.amount) || 0) - ((o.total_tip_money && o.total_tip_money.amount) || 0);
    var hr = Number(Utilities.formatDate(new Date(o.created_at), SD_TZ, 'H'));
    hours[hr] = (hours[hr] || 0) + grossCents / 100 / SD_GST_DIVISOR;
    (o.line_items || []).forEach(function (li) {
      var cat = (li.catalog_object_id && varToCat[li.catalog_object_id]) || 'Uncategorised';
      var g = (li.gross_sales_money && li.gross_sales_money.amount) || 0;
      var disc = (li.total_discount_money && li.total_discount_money.amount) || 0;
      mix[cat] = (mix[cat] || 0) + (g - disc) / 100 / SD_GST_DIVISOR;
    });
  });

  var mixArr = Object.keys(mix).map(function (k) { return { category: k, net: Math.round(mix[k] * 100) / 100 }; })
    .sort(function (a, b) { return b.net - a.net; });
  var dpArr = Object.keys(hours).map(function (h) { return { hour: Number(h), net: Math.round(hours[h] * 100) / 100 }; })
    .sort(function (a, b) { return a.hour - b.hour; });

  return { type: 'flash_extras', updated: new Date().toISOString(), tz: SD_TZ,
    week_start: wk.startKey, week_end: wk.endKey, mix: mixArr, day_part: dpArr };
}

function sdWriteExtrasToNotion_(payload) {
  var key = PropertiesService.getScriptProperties().getProperty('NOTION_API_KEY');
  if (!key) { Logger.log('SD extras: NOTION_API_KEY not set.'); return; }
  var json = JSON.stringify(payload);
  var headers = { 'Authorization': 'Bearer ' + key, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' };
  var allBlocks = [], cursor = null;
  do {
    var url = 'https://api.notion.com/v1/blocks/' + SD_NOTION_PAGE_ID + '/children?page_size=100' + (cursor ? '&start_cursor=' + cursor : '');
    var res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
    var data = JSON.parse(res.getContentText());
    allBlocks = allBlocks.concat(data.results || []);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  var existing = allBlocks.find(function (b) {
    if (b.type !== 'code') return false;
    var text = (b.code && b.code.rich_text || []).map(function (r) { return r.plain_text; }).join('');
    return text.indexOf('"flash_extras"') !== -1;
  });
  var chunks = [];
  for (var i = 0; i < json.length; i += 1900) chunks.push({ type: 'text', text: { content: json.slice(i, i + 1900) } });
  var blockBody = JSON.stringify({ type: 'code', code: { language: 'json', rich_text: chunks } });
  if (existing) {
    UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + existing.id, { method: 'PATCH', headers: headers, payload: blockBody, muteHttpExceptions: true });
  } else {
    UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + SD_NOTION_PAGE_ID + '/children',
      { method: 'PATCH', headers: headers, payload: JSON.stringify({ children: [JSON.parse(blockBody)] }), muteHttpExceptions: true });
  }
}
