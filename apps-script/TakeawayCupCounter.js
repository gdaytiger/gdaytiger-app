// ═══════════════════════════════════════════════════════════════════════════════
//  TakeawayCupCounter.gs
//  Polls Square Orders daily, tallies any sold line item whose name starts with
//  "TA " or "LG " (i.e. any drink served in a Planetware takeaway cup — coffee,
//  hot choc, chai, etc). When the running counter hits TA_CUP_THRESHOLD,
//  appends a [STICKY] "Planetware" task to today's Daily To Do (ORDER category,
//  same page/heading insertion logic as /api/add-task) — NOT the Shopping List —
//  and rolls the counter (preserving overflow), then logs the trigger to a sheet
//  for audit. "Planetware" renders as a tappable tel: link (see SUPPLIER_LINKS in
//  page.tsx) and stays pinned in Daily To Do every day until ticked off, same as
//  any other persistent task. The order/date detail goes in the task's context
//  field (task-context JS code block on the OS page), not the title.
//
//  Counter start date: 2026-06-01 (set by installTakeawayCupCounter()).
//  Counter is cumulative across daily polls; resets by subtraction, not zero.
//
//  ── SETUP (one-off) ────────────────────────────────────────────────────────
//   1. Script Properties already need:
//        SQUARE_ACCESS_TOKEN  (already present — used by SyncSquarePrices.gs)
//        CRON_SECRET          (already present — used by EmailToTasks.gs; posts the task via /api/script-task)
//   2. Open the editor, select installTakeawayCupCounter, click Run, grant scopes.
//   3. (Optional) Run testTakeawayCupCounter() to verify Square + Notion paths.
//
//  ── ADJUSTING ──────────────────────────────────────────────────────────────
//   Change threshold:  edit TA_CUP_THRESHOLD constant below, redeploy.
//   Reset counter:     run resetTakeawayCupCounter() from the editor.
//   Pause:             delete the daily trigger from Triggers panel.
// ═══════════════════════════════════════════════════════════════════════════════

var TA_CUP_THRESHOLD       = 8000;
var TA_CUP_TZ              = 'Australia/Melbourne';
var TA_CUP_CATEGORY        = 'ORDER';
// Tasks go through TIGER OS (/api/script-task, Bearer CRON_SECRET — same secret as
// EmailToTasks.gs). Since Dec 2026 the Daily To Do lives in Supabase, so a task written
// straight onto the Notion day pages (as this did until 13 Dec 2026) never showed.
var TA_CUP_TASK_URL        = 'https://gdaytiger-app.vercel.app/api/script-task';
var TA_CUP_AUDIT_SS_ID     = '1M5VwhnaOjL29rUh3LC4JmL_4oriqIviMvUs7vd-2NTI';
var TA_CUP_AUDIT_SHEET     = 'CUP_AUDIT';

var PK_COUNTER       = 'TA_CUP_COUNTER';
var PK_WATERMARK     = 'TA_CUP_WATERMARK';
var PK_START_DATE    = 'TA_CUP_START_DATE';
var PK_LOCATION_ID   = 'TA_CUP_LOCATION_ID';

function installTakeawayCupCounter() {
  var props = PropertiesService.getScriptProperties();

  if (!props.getProperty(PK_COUNTER))    props.setProperty(PK_COUNTER, '0');
  if (!props.getProperty(PK_START_DATE)) props.setProperty(PK_START_DATE, '2026-06-01T00:00:00+10:00');
  if (!props.getProperty(PK_WATERMARK))  props.setProperty(PK_WATERMARK, '2026-06-01T00:00:00+10:00');

  cacheSquareLocation_();
  ensureAuditSheet_();

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runTakeawayCupCounter') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runTakeawayCupCounter')
    .timeBased()
    .everyDays(1)
    .atHour(3)
    .create();

  Logger.log('✓ Installed. Counter at %s, threshold %s, daily trigger set for 3am.',
             props.getProperty(PK_COUNTER), TA_CUP_THRESHOLD);
}

function resetTakeawayCupCounter() {
  var props = PropertiesService.getScriptProperties();
  var now = new Date().toISOString();
  props.setProperty(PK_COUNTER, '0');
  props.setProperty(PK_WATERMARK, now);
  props.setProperty(PK_START_DATE, now);
  Logger.log('Counter reset. New start: %s', now);
}

function runTakeawayCupCounter() {
  var props      = PropertiesService.getScriptProperties();
  var locationId = props.getProperty(PK_LOCATION_ID) || cacheSquareLocation_();
  var watermark  = props.getProperty(PK_WATERMARK);
  var counter    = parseInt(props.getProperty(PK_COUNTER) || '0', 10);

  var nowIso = new Date().toISOString();
  var newCups = countTakeawayCupsBetween_(locationId, watermark, nowIso);

  counter += newCups;
  props.setProperty(PK_COUNTER, String(counter));
  props.setProperty(PK_WATERMARK, nowIso);

  Logger.log('Polled %s → %s. New cups: %s. Counter now: %s / %s',
             watermark, nowIso, newCups, counter, TA_CUP_THRESHOLD);

  if (counter >= TA_CUP_THRESHOLD) {
    triggerDailyToDoNotice_(counter);
    var overflow = counter - TA_CUP_THRESHOLD;
    props.setProperty(PK_COUNTER, String(overflow));
    Logger.log('▲ Threshold hit. Notion item added. Counter rolled to overflow: %s', overflow);
  }
}

function countTakeawayCupsBetween_(locationId, startIso, endIso) {
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  if (!token) throw new Error('SQUARE_ACCESS_TOKEN not set.');

  var cursor = null;
  var total  = 0;
  var safety = 0;

  do {
    var body = {
      location_ids: [locationId],
      query: {
        filter: {
          date_time_filter: { created_at: { start_at: startIso, end_at: endIso } },
          state_filter: { states: SQ_SALE_STATES }   // + paid open orders (me&u) — SalesDaily.js
        },
        sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' }
      },
      limit: 500
    };
    if (cursor) body.cursor = cursor;

    var resp = UrlFetchApp.fetch('https://connect.squareup.com/v2/orders/search', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        Authorization: 'Bearer ' + token,
        'Square-Version': '2024-06-04'
      },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });

    var code = resp.getResponseCode();
    if (code !== 200) {
      Logger.log('Square Orders.search failed: %s %s', code, resp.getContentText().slice(0, 400));
      break;
    }

    var json = JSON.parse(resp.getContentText());
    var orders = (json.orders || []).filter(sqIsSale_);
    orders.forEach(function (o) {
      (o.line_items || []).forEach(function (li) {
        if (!li.name) return;
        var n = li.name.trim();
        if (n.indexOf('TA ') === 0 || n.indexOf('LG ') === 0) {
          total += parseInt(li.quantity || '1', 10) || 1;
        }
      });
    });

    cursor = json.cursor || null;
    safety++;
  } while (cursor && safety < 50);

  return total;
}

// Appends a [STICKY] "Planetware" task to today's Daily To Do under the ORDER
// heading — same shape as any other persistent pin (see STICKY_PREFIX_RE in
// dayTasks.ts), so it shows every day until ticked off, no expiry. The counter/
// date detail is stashed in the task's context field, not the title, so the row
// just reads "PLANETWARE" like Dench/Candied/Seven Seeds and renders as a
// tappable tel: link (SUPPLIER_LINKS['planetware'] in page.tsx).
function triggerDailyToDoNotice_(counter) {
  var secret = PropertiesService.getScriptProperties().getProperty('CRON_SECRET');
  if (!secret) throw new Error('CRON_SECRET not set.');

  var startDate = (PropertiesService.getScriptProperties().getProperty(PK_START_DATE) || '').slice(0, 10);
  var contextText = counter.toLocaleString() + ' takeaway drinks sold since ' + startDate;

  var now = new Date();
  var todayStr = Utilities.formatDate(now, TA_CUP_TZ, 'yyyy-MM-dd');
  var content = '[STICKY:' + todayStr + '] Planetware';

  var resp = UrlFetchApp.fetch(TA_CUP_TASK_URL, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({ action: 'add', date: todayStr, text: 'Planetware', category: TA_CUP_CATEGORY, context: contextText, sticky: true })
  });
  var data = {};
  try { data = JSON.parse(resp.getContentText() || '{}'); } catch (e) {}
  if (resp.getResponseCode() >= 300 || !data.id) {
    Logger.log('Daily To Do insert failed: %s %s — audit skipped.', resp.getResponseCode(), resp.getContentText().slice(0, 300));
    return;
  }
  if (data.warning) Logger.log('Planetware task: ' + data.warning);
  appendAudit_(new Date(), counter, content + ' — ' + contextText);
}


function cacheSquareLocation_() {
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  if (!token) throw new Error('SQUARE_ACCESS_TOKEN not set.');

  var resp = UrlFetchApp.fetch('https://connect.squareup.com/v2/locations', {
    headers: { Authorization: 'Bearer ' + token, 'Square-Version': '2024-06-04' },
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) {
    throw new Error('Could not list Square locations: ' + resp.getContentText().slice(0, 300));
  }
  var locs = JSON.parse(resp.getContentText()).locations || [];
  var primary = locs.find(function (l) { return l.status === 'ACTIVE'; }) || locs[0];
  if (!primary) throw new Error('No Square locations found on this account.');
  PropertiesService.getScriptProperties().setProperty(PK_LOCATION_ID, primary.id);
  Logger.log('Cached Square location: %s (%s)', primary.name, primary.id);
  return primary.id;
}

function ensureAuditSheet_() {
  var ss = SpreadsheetApp.openById(TA_CUP_AUDIT_SS_ID);
  var sh = ss.getSheetByName(TA_CUP_AUDIT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(TA_CUP_AUDIT_SHEET);
    sh.appendRow(['Timestamp', 'Counter at trigger', 'Shopping list text']);
    sh.getRange('A1:C1').setFontWeight('bold');
  }
}

function appendAudit_(when, counter, text) {
  try {
    var sh = SpreadsheetApp.openById(TA_CUP_AUDIT_SS_ID).getSheetByName(TA_CUP_AUDIT_SHEET);
    if (sh) sh.appendRow([when, counter, text]);
  } catch (e) {
    Logger.log('Audit log failed (non-fatal): %s', e);
  }
}
