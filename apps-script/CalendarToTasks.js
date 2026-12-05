// ─────────────────────────────────────────────────────────────────────────────
// CalendarToTasks.js — Google Calendar → TigerOS Calendar widget + Daily To Do.
//
// How it works
//   1. Whenever an event in your Google calendar is added, moved or deleted
//      (plus every 15 min as a backup, which is also what picks up shared
//      iCloud calendars), reads every calendar you OWN in this Google account, from
//      ~3 months back to a year ahead (subscribed calendars like Holidays/Birthdays
//      are skipped).
//   2. POSTs them to TigerOS /api/calendar, which shows them in the Calendar
//      widget (month / year views) and adds each event in the next 14 days as a
//      task on its day, with "time · place" as
//      a one-line subtask. Moved events move their task; cancelled events
//      remove it. A task you delete yourself is never re-added.
//
// Shared iCloud calendars (e.g. Maddi's "For Jono"): add Script Property
//   CT_ICS_FEEDS = Maddi|webcal://p..-caldav.icloud.com/published/2/...
// (one "Label|link" per line). Their events come through titled "Maddi: …".
// The link comes from iPhone Calendar → Calendars → ⓘ next to the calendar →
// Public Calendar → Share Link. If a link can't be read, that calendar's
// last-known events are kept, so a hiccup never deletes or re-adds tasks.
//
// Needs Script Property CRON_SECRET (already set for the Morning Brief push).
// iPhone: add this Google account under Settings → Calendar → Accounts and
// events you create on the phone in that calendar flow through here.
//
// "+ ADD EVENT" in the TigerOS Calendar widget creates an event in this account's
// default calendar via the existing web app (AddProduct.js doPost, action
// 'calendarEvent' → ctAddEventAction_ below), then syncs straight away.
//
// First run:  previewCalendarTasks()       → logs what it WOULD add, writes nothing
//             (first run asks you to allow Calendar access)
// Go live:    installCalendarTaskTrigger() → on every calendar change + every 15 min
// Stop:       removeCalendarTaskTrigger()
// ─────────────────────────────────────────────────────────────────────────────

var CT_URL = 'https://gdaytiger-app.vercel.app/api/calendar';
var CT_DAYS_BACK = 92;    // for the month / year views
var CT_DAYS_AHEAD = 366;
var CT_TZ = 'Australia/Melbourne';
// Calendar names to leave out even though you own them (exact names).
var CT_SKIP_CALENDARS = [];

var CT_BACKUP_MINUTES = 15; // backup sync + how often shared iCloud calendars are checked

function syncCalendarTasks() {
  // Editing one event can fire several change triggers at once; run them one at a time
  // so two runs never add the same task twice. A run that can't get in skips — the one
  // holding the lock (or the next) picks up the change.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(90 * 1000)) { Logger.log('CT: another sync is running — skipped.'); return; }
  try { ctRun_(false); } finally { lock.releaseLock(); }
  try { aflWeeklyCheck_(); } catch (err) { Logger.log('AFL check failed: ' + err); }  // AflFixture.gs
}
function previewCalendarTasks() { ctRun_(true); }

function ctRun_(dryRun) {
  var secret = PropertiesService.getScriptProperties().getProperty('CRON_SECRET');
  if (!secret) { Logger.log('CT: CRON_SECRET not set — aborting.'); return; }

  var collected = ctCollect_();
  var events = collected.events;
  var res = UrlFetchApp.fetch(CT_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({ events: events, failedCalendars: collected.failed, dryRun: dryRun }),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code !== 200) { Logger.log('CT: ' + code + ' ' + text.slice(0, 500)); return; }

  var out = JSON.parse(text);
  if (dryRun) {
    collected.feeds.forEach(function (f) { Logger.log('CT feed ' + f); });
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
  var startStr = Utilities.formatDate(start, CT_TZ, 'yyyy-MM-dd');
  var endStr = Utilities.formatDate(end, CT_TZ, 'yyyy-MM-dd');
  var ics = ctIcsFeeds_(startStr, endStr);
  var hol = ctHolidays_(start, end);
  return { events: out.concat(ics.events, hol.events), failed: ics.failed.concat(hol.failed), feeds: ics.feeds.concat(hol.feeds) };
}

// ── Shared iCloud / ICS calendars ───────────────────────────────────────────
function ctIcsFeeds_(startStr, endStr) {
  var raw = PropertiesService.getScriptProperties().getProperty('CT_ICS_FEEDS') || '';
  var res = { events: [], failed: [], feeds: [] };
  raw.split(/\n/).forEach(function (line) {
    var bar = line.indexOf('|');
    if (bar < 1) return;
    var label = line.slice(0, bar).trim();
    var url = line.slice(bar + 1).trim().replace(/^webcal:/i, 'https:');
    try {
      var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode());
      var evs = ctParseIcs_(r.getContentText(), label, startStr, endStr);
      res.events = res.events.concat(evs);
      res.feeds.push(label + ': ' + evs.length + ' events');
    } catch (e) {
      res.failed.push(label);
      res.feeds.push(label + ': could not read the link (' + e.message + ') — keeping its last events');
    }
  });
  return res;
}

// Minimal iCalendar reader: VEVENTs with DTSTART/DTEND/SUMMARY/LOCATION, all-day or
// timed (UTC "Z" or local wall-clock), RRULE (DAILY/WEEKLY/MONTHLY/YEARLY with
// INTERVAL, COUNT, UNTIL, BYDAY), EXDATE, moved/cancelled single occurrences.
function ctParseIcs_(text, label, startStr, endStr) {
  var lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  var vevents = [], cur = null, depth = 0;
  lines.forEach(function (ln) {
    if (ln === 'BEGIN:VEVENT') { cur = { exdates: {} }; depth = 0; return; }
    if (ln === 'END:VEVENT') { if (cur) vevents.push(cur); cur = null; return; }
    if (!cur) return;
    if (/^BEGIN:/.test(ln)) { depth++; return; }   // VALARM etc.
    if (/^END:/.test(ln)) { depth--; return; }
    if (depth > 0) return;
    var c = ln.indexOf(':');
    if (c < 0) return;
    var head = ln.slice(0, c).split(';'), name = head[0].toUpperCase(), params = {};
    head.slice(1).forEach(function (p) { var e = p.indexOf('='); if (e > 0) params[p.slice(0, e).toUpperCase()] = p.slice(e + 1); });
    var val = ln.slice(c + 1);
    if (name === 'EXDATE') {
      val.split(',').forEach(function (v) { var d = ctIcsDate_(v, params); if (d) cur.exdates[d.date] = true; });
    } else {
      cur[name] = { v: val, p: params };
    }
  });

  var unesc = function (s) { return String(s || '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim(); };
  var overrides = {};   // uid → { originalDate: true }
  var out = [];
  var push = function (ev, s, e, date) {
    if (date < startStr || date > endStr) return;
    out.push({
      id: 'ics:' + label + ':' + ev.UID.v,
      title: label + ': ' + (unesc(ev.SUMMARY && ev.SUMMARY.v) || '(no title)'),
      date: date,
      start: s.allDay ? '' : s.time,
      end: s.allDay || !e ? '' : e.time,
      allDay: s.allDay,
      location: unesc(ev.LOCATION && ev.LOCATION.v),
      calendar: label,
    });
  };

  // Single moved / cancelled occurrences of a recurring event.
  vevents.forEach(function (ev) {
    if (!ev.UID || !ev['RECURRENCE-ID']) return;
    var rid = ctIcsDate_(ev['RECURRENCE-ID'].v, ev['RECURRENCE-ID'].p);
    if (!rid) return;
    (overrides[ev.UID.v] = overrides[ev.UID.v] || {})[rid.date] = true;
    if (ev.STATUS && /CANCELLED/i.test(ev.STATUS.v)) return;
    var s = ev.DTSTART && ctIcsDate_(ev.DTSTART.v, ev.DTSTART.p);
    if (s) push(ev, s, ev.DTEND && ctIcsDate_(ev.DTEND.v, ev.DTEND.p), s.date);
  });

  vevents.forEach(function (ev) {
    if (!ev.UID || ev['RECURRENCE-ID'] || !ev.DTSTART) return;
    if (ev.STATUS && /CANCELLED/i.test(ev.STATUS.v)) return;
    var s = ctIcsDate_(ev.DTSTART.v, ev.DTSTART.p);
    if (!s) return;
    var e = ev.DTEND && ctIcsDate_(ev.DTEND.v, ev.DTEND.p);
    var skip = overrides[ev.UID.v] || {};
    var dates = ev.RRULE ? ctExpandRule_(s.date, ev.RRULE.v, endStr) : [s.date];
    dates.forEach(function (d) {
      if (ev.exdates[d] || skip[d]) return;
      push(ev, s, e, d);
    });
  });
  return out;
}

// "20261210" / "20261210T093000" / "20261209T223000Z" → { date, time, allDay } in Melbourne.
function ctIcsDate_(v, params) {
  v = String(v || '').trim();
  var m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/);
  if (!m) return null;
  if (!m[4] || (params && params.VALUE === 'DATE')) return { date: m[1] + '-' + m[2] + '-' + m[3], time: '', allDay: true };
  if (m[7] === 'Z') {
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    return { date: Utilities.formatDate(d, CT_TZ, 'yyyy-MM-dd'), time: Utilities.formatDate(d, CT_TZ, 'HH:mm'), allDay: false };
  }
  // Local wall-clock (TZID=Australia/Melbourne on an Australian iPhone) — used as-is.
  return { date: m[1] + '-' + m[2] + '-' + m[3], time: m[4] + ':' + m[5], allDay: false };
}

// Occurrence dates (YYYY-MM-DD) of an RRULE from the first date up to endStr.
function ctExpandRule_(first, rule, endStr) {
  var r = {};
  rule.split(';').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) r[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1); });
  var freq = r.FREQ, interval = Math.max(1, parseInt(r.INTERVAL || '1', 10));
  var count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
  var until = r.UNTIL ? (ctIcsDate_(r.UNTIL, {}) || {}).date : null;
  var stop = until && until < endStr ? until : endStr;
  var DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  var p = first.split('-').map(Number);
  var base = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  var fmt = function (d) { return d.toISOString().slice(0, 10); };
  var addDays = function (d, n) { return new Date(d.getTime() + n * 86400000); };
  var byday = (r.BYDAY || '').split(',').filter(String);
  var out = [], n = 0, guard = 0;
  var take = function (d) {
    var s = fmt(d);
    if (s < first || s > stop || n >= count) return false;
    n++; out.push(s); return true;
  };

  if (freq === 'DAILY') {
    for (var d = base; fmt(d) <= stop && n < count && guard++ < 3000; d = addDays(d, interval)) take(d);
  } else if (freq === 'WEEKLY') {
    var days = byday.length ? byday.map(function (b) { return DAYS.indexOf(b.slice(-2)); }).filter(function (x) { return x >= 0; }).sort() : [base.getUTCDay()];
    var weekStart = addDays(base, -((base.getUTCDay() + 6) % 7));   // Monday of the first week
    for (var w = weekStart; fmt(w) <= stop && n < count && guard++ < 1000; w = addDays(w, 7 * interval)) {
      days.map(function (dd) { return addDays(w, (dd + 6) % 7); })
        .sort(function (a, b) { return a - b; })
        .forEach(function (d) { if (n < count) take(d); });
    }
  } else if (freq === 'MONTHLY' || freq === 'YEARLY') {
    var step = freq === 'MONTHLY' ? interval : 12 * interval;
    for (var k = 0; n < count && guard++ < 600; k += step) {
      var y = p[0], mo = p[1] - 1 + k;
      var monthStart = new Date(Date.UTC(y, mo, 1));
      if (fmt(monthStart) > stop) break;
      if (freq === 'MONTHLY' && byday.length) {
        // e.g. 2TU (second Tuesday), -1FR (last Friday)
        byday.forEach(function (b) {
          var mm = b.match(/^([+-]?\d+)?([A-Z]{2})$/);
          if (!mm) return;
          var wd = DAYS.indexOf(mm[2]), nth = parseInt(mm[1] || '1', 10);
          var last = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0));
          var d = nth > 0
            ? addDays(monthStart, ((wd - monthStart.getUTCDay() + 7) % 7) + (nth - 1) * 7)
            : addDays(last, -(((last.getUTCDay() - wd + 7) % 7) + (-nth - 1) * 7));
          if (d.getUTCMonth() === monthStart.getUTCMonth()) take(d);
        });
      } else {
        var d2 = new Date(Date.UTC(y, mo, p[2]));
        if (d2.getUTCDate() === p[2]) take(d2);   // skip months without that day (e.g. 31st)
      }
    }
  } else {
    take(base);
  }
  return out;
}

// Public holidays (national + Victoria) from Google's "Holidays in Australia" calendar, plus
// the café's special days. It's a subscribed calendar, so getAllOwnedCalendars() skips it;
// if the account isn't subscribed yet, this subscribes it.
//   Google's description says "Public holiday" (national), "Public holiday in <states>" or
//   "Observance". We keep national ones and those whose state list includes Victoria, and
//   drop observances, other states and territories (Cocos Islands etc.).
//   Google's feed has no Melbourne Cup, Grand Final Friday, Mother's or Father's Day, so
//   those are worked out here (ctSpecialDays_). Shown in the widget only: never their own
//   To Do task (the route adds "Plan specials for …" 2 weeks before prep days), never deletable.
var CT_HOLIDAY_CAL = 'en.australian#holiday@group.v.calendar.google.com';
var CT_HOLIDAY_LABEL = 'Public holidays';
var CT_SPECIAL_LABEL = 'Special days';
var CT_BIRTHDAY = { month: 12, day: 11, since: 2017, title: "G'Day Tiger's Birthday" };
// AFL Grand Final dates the AFL has announced that aren't the last Saturday of September
// (the default rule). 2027: wildcard finals push it to 2 Oct (afl.com.au, confirmed).
var CT_GF_DATES = { 2027: '2027-10-02' };

function ctHolidays_(start, end) {
  var out = { events: [], failed: [], feeds: [] };
  var startStr = Utilities.formatDate(start, CT_TZ, 'yyyy-MM-dd'), endStr = Utilities.formatDate(end, CT_TZ, 'yyyy-MM-dd');
  try {
    var cal = CalendarApp.getCalendarById(CT_HOLIDAY_CAL);
    if (!cal) cal = CalendarApp.subscribeToCalendar(CT_HOLIDAY_CAL, { hidden: false, selected: true });
    var skipped = 0;
    cal.getEvents(start, end).forEach(function (ev) {
      var kind = String(ev.getDescription() || '').split('\n')[0].trim();
      var vic = kind === 'Public holiday' || (/^Public holiday in /.test(kind) && /\bVictoria\b/.test(kind));
      if (!vic) { skipped++; return; }
      var s = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime();
      out.events.push({
        id: 'hol:' + ev.getId(),
        title: String(ev.getTitle() || '').replace(/\s*\((regional holiday|victoria)\)\s*$/i, ''),
        date: Utilities.formatDate(s, CT_TZ, 'yyyy-MM-dd'),
        start: '', end: '', allDay: true, location: '', calendar: CT_HOLIDAY_LABEL, holiday: true,
      });
    });
    out.feeds.push(CT_HOLIDAY_LABEL + ': ' + out.events.length + ' (' + skipped + ' observances / other states left out)');
  } catch (err) {
    Logger.log('CT: public holidays failed: ' + err);
    out.failed.push(CT_HOLIDAY_LABEL);
    out.feeds.push(CT_HOLIDAY_LABEL + ': FAILED — ' + err);
  }
  var taken = {};
  out.events.forEach(function (e) { taken[e.date] = true; });
  var special = ctSpecialDays_(start.getFullYear() - 1, end.getFullYear() + 1)
    .filter(function (e) { return e.date >= startStr && e.date <= endStr; })
    .filter(function (e) { return !(e.substitute && taken[e.date]); }); // Google already has that day
  out.events = out.events.concat(special);
  out.feeds.push(CT_SPECIAL_LABEL + ': ' + special.filter(function (e) { return e.calendar === CT_SPECIAL_LABEL; }).length);
  out.events.slice().sort(function (x, y) { return x.date < y.date ? -1 : 1; })
    .forEach(function (e) { Logger.log('CT holiday: ' + e.date + '  ' + e.title + '  [' + e.calendar + ']' + (e.prep ? '  + plan-specials task' : '')); });
  return out;
}

// Days Google's Australian calendar leaves out, worked out by rule:
//   Melbourne Cup — 1st Tuesday of November (public holiday, metro Melbourne)
//   AFL Grand Final — last Saturday of September unless CT_GF_DATES says otherwise (2020,
//     2027…), and Victoria's "Friday before the AFL Grand Final" holiday the day before
//   Mother's Day — 2nd Sunday of May;  Father's Day — 1st Sunday of September
//   G'Day Tiger's birthday — 11 December, est. 2017
//   Weekend substitutes for New Year's, Australia Day, Christmas and Boxing Day (Victorian rules)
function ctSpecialDays_(fromYear, toYear) {
  var p2 = function (n) { return ('0' + n).slice(-2); };
  var ymd = function (d) { return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()); };
  var nth = function (y, m, wd, n) { var d = new Date(Date.UTC(y, m, 1)); d.setUTCDate(1 + (wd - d.getUTCDay() + 7) % 7 + (n - 1) * 7); return d; };
  var lastWd = function (y, m, wd) { var d = new Date(Date.UTC(y, m + 1, 0)); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() - wd + 7) % 7); return d; };
  var ev = function (id, title, date, cal, prep) {
    return { id: 'special:' + id, title: title, date: date, start: '', end: '', allDay: true, location: '', calendar: cal, holiday: true, prep: !!prep };
  };
  var out = [];
  for (var y = fromYear; y <= toYear; y++) {
    var gf = CT_GF_DATES[y] ? new Date(Date.UTC(+CT_GF_DATES[y].slice(0, 4), +CT_GF_DATES[y].slice(5, 7) - 1, +CT_GF_DATES[y].slice(8, 10))) : lastWd(y, 8, 6);
    out.push(ev('mothers-day:' + y, "Mother's Day", ymd(nth(y, 4, 0, 2)), CT_SPECIAL_LABEL, true));
    out.push(ev('fathers-day:' + y, "Father's Day", ymd(nth(y, 8, 0, 1)), CT_SPECIAL_LABEL, true));
    out.push(ev('afl-gf:' + y, 'AFL Grand Final', ymd(gf), CT_SPECIAL_LABEL, true));
    out.push(ev('afl-gf-friday:' + y, 'Friday before the AFL Grand Final', ymd(new Date(gf.getTime() - 86400000)), CT_HOLIDAY_LABEL));
    out.push(ev('melbourne-cup:' + y, 'Melbourne Cup', ymd(nth(y, 10, 2, 1)), CT_HOLIDAY_LABEL));
    // Victoria's substitute days when a holiday lands on a weekend (Google's feed lacks them).
    var dow = function (m, d) { return new Date(Date.UTC(y, m, d)).getUTCDay(); };
    var sub = function (id, title, m, d) { var e = ev(id + ':' + y, title, ymd(new Date(Date.UTC(y, m, d))), CT_HOLIDAY_LABEL); e.substitute = true; out.push(e); };
    if (dow(0, 1) === 6) sub('nyd-sub', "New Year's Day (substitute)", 0, 3); else if (dow(0, 1) === 0) sub('nyd-sub', "New Year's Day (substitute)", 0, 2);
    if (dow(0, 26) === 6) sub('aus-sub', 'Australia Day (substitute)', 0, 28); else if (dow(0, 26) === 0) sub('aus-sub', 'Australia Day (substitute)', 0, 27);
    var xmas = dow(11, 25);
    if (xmas === 5) sub('boxing-sub', 'Boxing Day (substitute)', 11, 28);                       // Fri → Boxing Sat → Mon 28
    if (xmas === 6) { sub('xmas-sub', 'Christmas Day (substitute)', 11, 27); sub('boxing-sub', 'Boxing Day (substitute)', 11, 28); }
    if (xmas === 0) sub('xmas-sub', 'Christmas Day (substitute)', 11, 27);                      // Sun → Boxing Mon 26, Christmas Tue 27
    var n = y - CT_BIRTHDAY.since;
    if (n > 0) out.push(ev('gdt-birthday:' + y, CT_BIRTHDAY.title + ' (' + n + (n === 1 ? ' year)' : ' years)'),
      y + '-' + p2(CT_BIRTHDAY.month) + '-' + p2(CT_BIRTHDAY.day), CT_SPECIAL_LABEL));
  }
  return out;
}

// Web app action (AddProduct.js doPost): { title, date, allDay, start?, end?, location? }
function ctAddEventAction_(p) {
  var title = String((p && p.title) || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  var date = String((p && p.date) || '');
  if (!title) return { ok: false, error: 'Give the event a name' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'date required' };
  var hm = /^\d{1,2}:\d{2}$/;
  var opts = p.location ? { location: String(p.location).slice(0, 200) } : {};
  var cal = CalendarApp.getDefaultCalendar();
  var ev;
  if (p.allDay || !hm.test(p.start || '')) {
    ev = cal.createAllDayEvent(title, Utilities.parseDate(date, CT_TZ, 'yyyy-MM-dd'), opts);
  } else {
    var start = Utilities.parseDate(date + ' ' + p.start, CT_TZ, 'yyyy-MM-dd HH:mm');
    var end = hm.test(p.end || '') ? Utilities.parseDate(date + ' ' + p.end, CT_TZ, 'yyyy-MM-dd HH:mm')
                                   : new Date(start.getTime() + 60 * 60 * 1000);
    if (end <= start) return { ok: false, error: 'End time must be after the start' };
    ev = cal.createEvent(title, start, end, opts);
  }
  Logger.log('CT: added event "' + title + '" on ' + date);
  // Sync now so the widget (and the To Do, for the next 14 days) has it when TigerOS refreshes.
  try { syncCalendarTasks(); } catch (err) { Logger.log('CT: sync after add failed: ' + err); }
  return { ok: true, id: ev.getId() };
}

// Web app action (AddProduct.js doPost): { id, date } — deletes that event from Google Calendar
// (just that day's occurrence of a repeating event), then syncs so its To Do task goes too.
// Shared iCloud events (ids "ics:…") can't be deleted from here — they belong to the sharer.
function ctDeleteEventAction_(p) {
  var id = String((p && p.id) || '');
  var date = String((p && p.date) || '');
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'id and date required' };
  if (id.indexOf('ics:') === 0) return { ok: false, error: 'shared', shared: true };
  var dayStart = Utilities.parseDate(date, CT_TZ, 'yyyy-MM-dd');
  var dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);
  var found = null;
  CalendarApp.getAllOwnedCalendars().some(function (cal) {
    return cal.getEvents(dayStart, dayEnd).some(function (ev) {
      if (ev.getId() !== id) return false;
      var s = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime();
      if (Utilities.formatDate(s, CT_TZ, 'yyyy-MM-dd') !== date) return false;
      found = ev; return true;
    });
  });
  if (found) {
    var title = found.getTitle();
    found.deleteEvent();
    Logger.log('CT: deleted event "' + title + '" on ' + date);
  } else {
    Logger.log('CT: delete — event ' + id + ' on ' + date + ' already gone');
  }
  try { syncCalendarTasks(); } catch (err) { Logger.log('CT: sync after delete failed: ' + err); }
  return { ok: true, deleted: !!found };
}

// Web app action (AddProduct.js doPost): { id, date, to } — dragging an event to another day
// in the Calendar widget. Keeps its times (and length, for multi-day events); then syncs, so
// its To Do task moves too. Repeating events aren't moved (that would be ambiguous: this one
// or all of them?) — move those in Google Calendar.
function ctMoveEventAction_(p) {
  var id = String((p && p.id) || '');
  var date = String((p && p.date) || '');
  var to = String((p && p.to) || '');
  var re = /^\d{4}-\d{2}-\d{2}$/;
  if (!id || !re.test(date) || !re.test(to)) return { ok: false, error: 'id, date and to required' };
  if (id.indexOf('ics:') === 0) return { ok: false, error: 'shared', shared: true };
  if (date === to) return { ok: true, moved: false };
  var dayStart = Utilities.parseDate(date, CT_TZ, 'yyyy-MM-dd');
  var dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);
  var found = null;
  CalendarApp.getAllOwnedCalendars().some(function (cal) {
    return cal.getEvents(dayStart, dayEnd).some(function (ev) {
      if (ev.getId() !== id) return false;
      var s = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime();
      if (Utilities.formatDate(s, CT_TZ, 'yyyy-MM-dd') !== date) return false;
      found = ev; return true;
    });
  });
  if (!found) return { ok: false, error: 'Event not found — it may have changed in Google Calendar' };
  if (found.isRecurringEvent()) return { ok: false, recurring: true, error: 'Repeating event — move it in Google Calendar' };
  if (found.isAllDayEvent()) {
    var aStart = found.getAllDayStartDate(), aEnd = found.getAllDayEndDate();   // end is exclusive
    var days = Math.round((aEnd.getTime() - aStart.getTime()) / 86400000);
    var newStart = Utilities.parseDate(to, CT_TZ, 'yyyy-MM-dd');
    if (days <= 1) found.setAllDayDate(newStart);
    else found.setAllDayDates(newStart, new Date(newStart.getTime() + days * 86400000));
  } else {
    // Same clock times on the new day (wall-clock, so it's right across daylight saving).
    var st = found.getStartTime(), en = found.getEndTime();
    var hm = function (d) { return Utilities.formatDate(d, CT_TZ, 'HH:mm'); };
    var span = Math.round((Utilities.parseDate(Utilities.formatDate(en, CT_TZ, 'yyyy-MM-dd'), CT_TZ, 'yyyy-MM-dd').getTime() - dayStart.getTime()) / 86400000);
    var toEnd = Utilities.formatDate(new Date(Utilities.parseDate(to, CT_TZ, 'yyyy-MM-dd').getTime() + span * 86400000 + 12 * 3600000), CT_TZ, 'yyyy-MM-dd');
    found.setTime(Utilities.parseDate(to + ' ' + hm(st), CT_TZ, 'yyyy-MM-dd HH:mm'), Utilities.parseDate(toEnd + ' ' + hm(en), CT_TZ, 'yyyy-MM-dd HH:mm'));
  }
  Logger.log('CT: moved "' + found.getTitle() + '" ' + date + ' → ' + to);
  try { syncCalendarTasks(); } catch (err) { Logger.log('CT: sync after move failed: ' + err); }
  return { ok: true, moved: true };
}

function installCalendarTaskTrigger() {
  removeCalendarTaskTrigger();
  // Instant: Google runs the sync whenever an event in one of your calendars changes.
  var names = [];
  CalendarApp.getAllOwnedCalendars().forEach(function (cal) {
    if (CT_SKIP_CALENDARS.indexOf(cal.getName()) >= 0) return;
    ScriptApp.newTrigger('syncCalendarTasks').forUserCalendar(cal.getId()).onEventUpdated().create();
    names.push(cal.getName());
  });
  // Backup + shared iCloud calendars (Google can't see changes to those).
  ScriptApp.newTrigger('syncCalendarTasks').timeBased().everyMinutes(CT_BACKUP_MINUTES).create();
  Logger.log('CT: triggers installed — on change for ' + names.join(', ') + '; plus every ' + CT_BACKUP_MINUTES + ' min.');
}

function removeCalendarTaskTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncCalendarTasks') ScriptApp.deleteTrigger(t);
  });
}
