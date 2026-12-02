// ═══════════════════════════════════════════════════════════════════════════════
//  CashupSheets.gs — monthly cash-up sheet maker (Dec 2026)
//  On the 1st of each month (~3am, before MorningBrief at 4am) this makes one
//  cash-up spreadsheet per Mon–Sun week that STARTS in that month, copied from
//  "Cashup Template", into CASHUP/<YYYY>/<Month>. Year and month folders are
//  created when missing.
//
//  Title: DDMMYYYY-DDMMYYYY (Monday-Sunday), e.g. 07122026-13122026 — the exact
//  format MorningBrief's mbFindCashupSheet_ searches for, so the Weekly Flash
//  tips row always finds the sheet.
//
//  Safe to re-run: a week is skipped if a sheet starting with its DDMMYYYY
//  already exists anywhere in Drive (not trashed).
//
//  SETUP (one-off): select installCashupSheets → Run. It also runs once now
//  for the current month.
//  Manual: makeCashupSheetsForNextMonth() if you want next month early.
// ═══════════════════════════════════════════════════════════════════════════════

var CU_ROOT_FOLDER_ID = '1bl-mXfDjDKG6W_yJklmGY7ghjpCTwei6';                 // CASHUP
var CU_TEMPLATE_ID    = '16wymwG2jin5X5SyghfngdcWDbWXl3gsjumw0DHXwfi4';      // Cashup Template
var CU_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
                 'August', 'September', 'October', 'November', 'December'];

function installCashupSheets() {
  sdDeleteTrigger_('runCashupSheets');
  ScriptApp.newTrigger('runCashupSheets').timeBased().onMonthDay(1).atHour(3).inTimezone(SD_TZ).create();
  runCashupSheets();
  Logger.log('✓ CashupSheets installed — runs the 1st of each month, 3–4am. First run done now.');
}

// Trigger target: the current month (Melbourne time).
function runCashupSheets() {
  var p = cuMelbYearMonth_(new Date());
  cuMakeMonth_(p.y, p.m);
}

function makeCashupSheetsForNextMonth() {
  var p = cuMelbYearMonth_(new Date());
  var m = p.m + 1, y = p.y;
  if (m > 11) { m = 0; y++; }
  cuMakeMonth_(y, m);
}

// y = full year, m = 0–11.
function cuMakeMonth_(y, m) {
  var folder = cuChildFolder_(cuChildFolder_(DriveApp.getFolderById(CU_ROOT_FOLDER_ID), String(y)), CU_MONTHS[m]);
  var template = DriveApp.getFileById(CU_TEMPLATE_ID);
  var made = [], skipped = [];
  cuMondaysIn_(y, m).forEach(function (mon) {
    var sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    var key = cuDdMmYyyy_(mon);
    var title = key + '-' + cuDdMmYyyy_(sun);
    if (cuSheetExists_(key)) { skipped.push(title); return; }
    template.makeCopy(title, folder);
    made.push(title);
  });
  Logger.log('Cash-up ' + CU_MONTHS[m] + ' ' + y + ' — made: ' + (made.join(', ') || 'none') +
             (skipped.length ? ' | already there: ' + skipped.join(', ') : ''));
  return made;
}

// Every Monday whose date falls in month m of year y.
function cuMondaysIn_(y, m) {
  var d = new Date(y, m, 1), out = [];
  while (d.getDay() !== 1) d = new Date(y, m, d.getDate() + 1);
  while (d.getMonth() === m) { out.push(d); d = new Date(y, m, d.getDate() + 7); }
  return out;
}

function cuChildFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function cuSheetExists_(key) {
  var it = DriveApp.searchFiles("title contains '" + key + "' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
  while (it.hasNext()) if (it.next().getName().indexOf(key) === 0) return true;
  return false;
}

function cuDdMmYyyy_(d) {
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return p(d.getDate()) + p(d.getMonth() + 1) + d.getFullYear();
}

function cuMelbYearMonth_(now) {
  var s = Utilities.formatDate(now, SD_TZ, 'yyyy-MM');
  return { y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)) - 1 };
}
