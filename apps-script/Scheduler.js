// ═══════════════════════════════════════════════════════════════════════════════
//  Scheduler.gs
//  One trigger for every nightly / weekly / monthly job (Apps Script allows 20 triggers
//  per script; this one hit the limit in Dec 2026). runScheduler runs every 15 minutes and
//  starts each job in SCHED_JOBS once its time has come, once per day (Melbourne time).
//
//  • Jobs due together run in list order. A new job only starts in the first minute of a
//    run, so a long one never gets cut off by the 6-minute limit — the rest wait 15 min.
//  • A job is marked done BEFORE it runs, so one that crashes isn't retried every 15 min;
//    it runs again the next day. Missed runs (Google outage) catch up at the next check.
//  • Times are "from": a 4:00 job runs between 4:00 and ~4:15.
//
//  SETUP (one-off): installScheduler — removes these jobs' own triggers and adds the one
//  scheduler trigger. Jobs already past their time today are marked done, so nothing runs
//  twice tonight. previewScheduler logs what's due/done without running anything.
//  NOTE: don't re-run a job's old install/create…Trigger function — it would add its own
//  trigger back (harmless — it just runs twice — but it uses up a trigger again).
// ═══════════════════════════════════════════════════════════════════════════════

//  EVERY TIMED JOB, in one place. The frequent ones below keep their OWN trigger on purpose:
//  this scheduler only starts jobs in the first minute of each 15-min check, and the supplier
//  scan can run ~20 min, so putting them here would hold everything else up. (Calendar-change
//  triggers can't be time-scheduled at all.) Their install functions are listed so a trigger
//  can be put back if it's ever lost — Triggers.gs → listTriggers shows what's live.
//
//    every 5 min    processScanInbox        invoice photo inbox      InvoiceInbox.gs → setupInvoiceInbox
//    every 15 min   runScheduler            the jobs in SCHED_JOBS   Scheduler.gs → installScheduler
//    every 15 min   syncCalendarTasks       + on each calendar edit  CalendarToTasks.gs → installCalendarTaskTrigger
//    every 30 min   sweepEmailTasks         email → tasks, 7am–7pm   EmailToTasks.gs → installEmailTaskTrigger
//    every 30 min   syncIngredientPrices    ingredient prices        SyncIngredientPrices.gs → createIngredientPriceTrigger
//    every 30 min   syncAllCostingsToNotion costings → Notion        SyncCostingsToNotion.gs → updateSyncTrigger
//    hourly         scanAllSuppliers        supplier invoices (+ Suppliers widget drift refresh)
//                                                                    ScanSuppliers.gs → createScanTrigger
//    hourly         savePDFsToDrive         Gmail invoices → Drive   SaveInvoicesToDrive.gs → createSaveToDriveTrigger
//    hourly         syncSquareAllSheets     Square sell prices       SyncSquarePrices.gs → createSquareAllSyncTrigger
//    hourly         runPurchaseLedger       purchase ledger / GST    PurchaseLedger.gs → installPurchaseLedger
//  GBP project (apps-script-gbp, separate 20-trigger limit): syncGoogleReviews 30 min,
//    syncGoogleMenuPricesTrigger + gbpUnpackPool hourly, gbpPhotoNudge daily ~6am, runResearchReviews
//    + runResearchSearch Mondays ~5am — GbpCore.gs → installGbpTriggers.
//  The supplier price drift used to run here Mondays 7am; scanAllSuppliers refreshes it every hour now.

var SCHED_JOBS = [
  // at: 'HH:mm' Melbourne. weekday: 1 = Monday … 7 = Sunday. monthDay: day of month.
  { fn: 'runDailySalesUpdate',      at: '00:30', what: 'Sales daily (SalesDaily.gs)' },
  { fn: 'runDailyPaymentFeeUpdate', at: '01:00', what: 'Payment fees (PaymentFeeTracker.gs)' },
  { fn: 'backupCostings',           at: '02:00', what: 'Costings backup (BackupCostings.gs)' },
  { fn: 'buildRecipeMap',           at: '03:00', what: 'Recipe map (BuildRecipeMap.gs)' },
  { fn: 'runTakeawayCupCounter',    at: '03:00', what: 'Takeaway cups (TakeawayCupCounter.gs)' },
  { fn: 'runCashupSheets',          at: '03:00', monthDay: 1, what: 'Cash-up sheets (CashupSheets.gs)' },
  { fn: 'runMorningBrief',          at: '04:00', what: 'Morning brief (MorningBrief.gs)' },
  { fn: 'runResearchSales',         at: '05:00', weekday: 1, what: 'Research — sales movers (ResearchSales.gs)' },
  { fn: 'runResearchBrief',         at: '06:30', weekday: 1, what: 'Research — trend radar + post ideas (ResearchBrief.gs → site)' },
  { fn: 'syncAflFixture',           at: '04:00', what: 'St Kilda fixture (AflFixture.gs)' },
  { fn: 'rebuildInvoiceTextCache',  at: '04:00', what: 'Invoice text cache (AddIngredient.gs)' },
  { fn: 'runWeeklyMarginReview',    at: '06:00', what: 'Margin review (MarginReview.gs)' },
  { fn: 'updateFryerOilUsage',      at: '06:00', weekday: 1, what: 'Fryer oil (FryerOil.gs)' },
];
var SCHED_TZ = 'Australia/Melbourne';
var SCHED_START_WINDOW_MS = 60 * 1000;   // only start a job in the first minute of a run

function installScheduler() {
  var gone = [], names = SCHED_JOBS.map(function (j) { return j.fn; }).concat(['runScheduler']);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (names.indexOf(t.getHandlerFunction()) !== -1) { gone.push(t.getHandlerFunction()); ScriptApp.deleteTrigger(t); }
  });
  ScriptApp.newTrigger('runScheduler').timeBased().everyMinutes(15).create();

  // Jobs whose time has already passed today count as done — otherwise the first check
  // would run them all now (e.g. the morning brief at 10pm).
  var now = schedNow_(), props = PropertiesService.getScriptProperties(), marked = [];
  SCHED_JOBS.forEach(function (j) { if (schedDueToday_(j, now)) { props.setProperty(schedKey_(j), now.date); marked.push(j.fn); } });

  Logger.log('Scheduler installed — one trigger, every 15 min. Removed %s old trigger(s): %s',
    String(gone.length), gone.filter(function (g) { return g !== 'runScheduler'; }).join(', ') || 'none');
  Logger.log('Already past their time today (start tomorrow): %s', marked.join(', ') || 'none');
  Logger.log('%s of 20 triggers now in use.', String(ScriptApp.getProjectTriggers().length));
}

function runScheduler() {
  var started = Date.now(), now = schedNow_(), props = PropertiesService.getScriptProperties();
  for (var i = 0; i < SCHED_JOBS.length; i++) {
    var j = SCHED_JOBS[i];
    if (!schedDueToday_(j, now) || props.getProperty(schedKey_(j)) === now.date) continue;
    if (Date.now() - started > SCHED_START_WINDOW_MS) { Logger.log('Scheduler: %s waits for the next check.', j.fn); continue; }
    if (typeof globalThis[j.fn] !== 'function') { Logger.log('Scheduler: %s not found — skipped.', j.fn); continue; }
    props.setProperty(schedKey_(j), now.date);         // before running: a crash isn't retried every 15 min
    var t0 = Date.now();
    try { globalThis[j.fn](); Logger.log('Scheduler: %s done in %ss.', j.fn, String(Math.round((Date.now() - t0) / 1000))); }
    catch (err) { Logger.log('Scheduler: %s FAILED — %s', j.fn, String(err)); }
  }
}

function previewScheduler() {
  var now = schedNow_(), props = PropertiesService.getScriptProperties();
  Logger.log('Now %s %s (weekday %s)', now.date, now.hm, String(now.weekday));
  SCHED_JOBS.forEach(function (j) {
    var when = j.at + (j.weekday ? ' Mon' : '') + (j.monthDay ? ' on the ' + j.monthDay + 'st' : '');
    var state = !schedRunsToday_(j, now) ? 'not today'
      : props.getProperty(schedKey_(j)) === now.date ? 'done today'
      : now.hm >= j.at ? 'DUE — next check' : 'later today';
    Logger.log('%s  %s  %s', when, j.what, state);
  });
}

function schedNow_() {
  var d = new Date();
  return {
    date: Utilities.formatDate(d, SCHED_TZ, 'yyyy-MM-dd'),
    hm: Utilities.formatDate(d, SCHED_TZ, 'HH:mm'),
    weekday: Number(Utilities.formatDate(d, SCHED_TZ, 'u')),
    monthDay: Number(Utilities.formatDate(d, SCHED_TZ, 'd')),
  };
}
function schedRunsToday_(j, now) {
  return (!j.weekday || j.weekday === now.weekday) && (!j.monthDay || j.monthDay === now.monthDay);
}
function schedDueToday_(j, now) { return schedRunsToday_(j, now) && now.hm >= j.at; }
function schedKey_(j) { return 'SCHED_LAST_' + j.fn; }
