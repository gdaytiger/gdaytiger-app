// ─────────────────────────────────────────────────────────────────────────────
// CalendarToTasks.js — Google Calendar → TigerOS Calendar widget + Daily To Do.
//
// How it works
//   1. Every 30 min reads every calendar you OWN in this Google account, from
//      ~3 months back to a year ahead (subscribed calendars like Holidays/Birthdays
//      are skipped).
//   2. POSTs them to TigerOS /api/calendar, which shows them in the Calendar
//      widget (month / year views) and adds each event in the next 14 days as a
//      task on its day, with "time · place" as
//      a one-line subtask. Moved events move their task; cancelled events
//      remove it. A task you delete yourself is never re-added.
//
// Needs Script Property CRON_SECRET (already set for the Morning Brief push).
// iPhone: add this Google account under Settings → Calendar → Accounts and
// events you create on the phone in that calendar flow through here.
//
// First run:  previewCalendarTasks()       → logs what it WOULD add, writes nothing
//             (first run asks you to allow Calendar access)
// Go live:    installCalendarTaskTrigger() → every 30 min
// Stop:       removeCalendarTaskTrigger()
// ─────────────────────────────────────────────────────────────────────────────

var CT_URL = 'https://gdaytiger-app.vercel.app/api/calendar';
var CT_DAYS_BACK = 92;    // for the month / year views
var CT_DAYS_AHEAD = 366;
var CT_TZ = 'Australia/Melbourne';
// Calendar names to leave out even though you own them (exact names).
var CT_SKIP_CALENDARS = [];

function syncCalendarTasks() { ctRun_(false); }
function previewCalendarTasks() { ctRun_(true); }

function ctRun_(dryRun) {
  var secret = PropertiesService.getScriptProperties().getProperty('CRON_SECRET');
  if (!secret) { Logger.log('CT: CRON_SECRET not set — aborting.'); return; }

  var events = ctCollect_();
  var res = UrlFetchApp.fetch(CT_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({ events: events, dryRun: dryRun }),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code !== 200) { Logger.log('CT: ' + code + ' ' + text.slice(0, 500)); return; }

  var out = JSON.parse(text);
  if (dryRun) {
    Logger.log('CT DRY RUN — ' + out.events + ' events; would add ' + (out.wouldAdd || []).length + ', remove ' + (out.wouldRemove || []).length + ':');
    (out.wouldAdd || []).forEach(function (t) { Logger.log('+ [' + t.date + '] ' + t.text + '  —  ' + t.subtask); });
    (out.wouldRemove || []).forEach(function (t) { Logger.log('− [' + t.date + '] ' + t.text); });
    return;
  }
  (out.added || []).forEach(function (t) { Logger.log('CT added: [' + t.date + '] ' + t.text); });
  (out.removed || []).forEach(function (t) { Logger.log('CT removed: [' + t.date + '] ' + t.text); });
  (out.errors || []).forEach(function (e) { Logger.log('CT error: ' + e); });
  Logger.log('CT: ' + out.events + ' events, added ' + (out.added || []).length + ', removed ' + (out.removed || []).length);
}

function ctCollect_() {
  var now = new Date();
  var midnight = new Date(Utilities.formatDate(now, CT_TZ, "yyyy-MM-dd'T'00:00:00XXX"));
  var start = new Date(midnight.getTime() - CT_DAYS_BACK * 24 * 3600 * 1000);
  var end = new Date(midnight.getTime() + CT_DAYS_AHEAD * 24 * 3600 * 1000);
  var out = [];
  CalendarApp.getAllOwnedCalendars().forEach(function (cal) {
    var name = cal.getName();
    if (CT_SKIP_CALENDARS.indexOf(name) !== -1) return;
    cal.getEvents(start, end).forEach(function (ev) {
      var status = '';
      try { status = String(ev.getMyStatus()); } catch (e) { /* not an invite */ }
      if (status === 'NO') return; // invites you declined
      var allDay = ev.isAllDayEvent();
      var s = allDay ? ev.getAllDayStartDate() : ev.getStartTime();
      out.push({
        id: ev.getId(),
        title: ev.getTitle() || '(no title)',
        date: Utilities.formatDate(s, CT_TZ, 'yyyy-MM-dd'),
        start: allDay ? '' : Utilities.formatDate(ev.getStartTime(), CT_TZ, 'HH:mm'),
        end: allDay ? '' : Utilities.formatDate(ev.getEndTime(), CT_TZ, 'HH:mm'),
        allDay: allDay,
        location: ev.getLocation() || '',
        calendar: name,
      });
    });
  });
  return out;
}

function installCalendarTaskTrigger() {
  removeCalendarTaskTrigger();
  ScriptApp.newTrigger('syncCalendarTasks').timeBased().everyMinutes(30).create();
  Logger.log('CT: trigger installed — every 30 min.');
}

function removeCalendarTaskTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncCalendarTasks') ScriptApp.deleteTrigger(t);
  });
}
