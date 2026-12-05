// ═══════════════════════════════════════════════════════════════════════════════
//  AflFixture.gs
//  Keeps St Kilda's games in Google Calendar in step with the AFL fixture.
//
//  The games were added as events titled "AFL R17: Adelaide v St Kilda (day TBC)". Rounds
//  the AFL hasn't scheduled yet are all-day placeholders on the Saturday of their round.
//  Every Monday this checks Squiggle (api.squiggle.com.au, a free public AFL data service
//  that follows the official fixture) and, for each game:
//    • day + time now announced → moves the event to that day, sets the bounce time
//      (3 hours), and drops "(day TBC)" from the title;
//    • already dated but the AFL has moved it → moves it to the new day / time.
//  Squiggle shows an unscheduled game as Monday 12:00pm (venue time) of its round week; those are left
//  alone until a real time appears. Then the Calendar sync runs, so To Do tasks follow.
//
//  WHEN IT RUNS: no trigger of its own (the script is at Apps Script's 20-trigger limit).
//  The Calendar sync (CalendarToTasks.gs, every 15 min) calls aflWeeklyCheck_, which runs
//  the check once on Monday from 7am. Run syncAflFixture to check now; previewAflFixture
//  logs what it would do without changing anything.
// ═══════════════════════════════════════════════════════════════════════════════

var AFL_TEAM_ID   = 15;            // St Kilda in Squiggle
var AFL_TEAM_NAME = 'St Kilda';
var AFL_GAME_HOURS = 3;            // calendar event length
var AFL_UA = 'TigerOS-calendar-sync/1.0'; // Squiggle asks API users to identify themselves

// Kept for the setup step: nothing to install now — it rides on the Calendar sync.
function installAflFixtureWatch() {
  Logger.log('AFL fixture watch: runs with the Calendar sync every Monday from 7am — no trigger needed. Checking now…');
  syncAflFixture();
}

// Called at the end of every Calendar sync; does the real check once a week (Monday, 7am on).
// The date is saved BEFORE checking, so the Calendar sync the check itself starts skips this.
function aflWeeklyCheck_() {
  var now = new Date();
  if (Utilities.formatDate(now, CT_TZ, 'u') !== '1' || Number(Utilities.formatDate(now, CT_TZ, 'H')) < 7) return;
  var today = Utilities.formatDate(now, CT_TZ, 'yyyy-MM-dd');
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('AFL_LAST_CHECK') === today) return;
  props.setProperty('AFL_LAST_CHECK', today);
  syncAflFixture();
}

function previewAflFixture() { return aflFixtureRun_(true); }
function syncAflFixture() { return aflFixtureRun_(false); }

function aflFixtureRun_(dryRun) {
  var year = Number(Utilities.formatDate(new Date(), CT_TZ, 'yyyy'));
  // Before the season starts (Oct–Dec) the games we care about are next year's.
  if (Number(Utilities.formatDate(new Date(), CT_TZ, 'M')) >= 10) year += 1;

  var resp = UrlFetchApp.fetch('https://api.squiggle.com.au/?q=games;year=' + year + ';team=' + AFL_TEAM_ID,
    { headers: { 'User-Agent': AFL_UA }, muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) { Logger.log('AFL: Squiggle answered %s — try next week.', resp.getResponseCode()); return; }
  var games = (JSON.parse(resp.getContentText()).games || []).filter(function (g) { return !g.is_final; });

  // Our St Kilda events this season, by round ("AFL R17: …").
  var cal = CalendarApp.getDefaultCalendar();
  var events = cal.getEvents(new Date(year, 1, 1), new Date(year, 9, 31), { search: AFL_TEAM_NAME });
  var byRound = {};
  events.forEach(function (ev) {
    var m = /^AFL R(\d+):/.exec(ev.getTitle());
    if (m) byRound[Number(m[1])] = ev;
  });

  var changed = 0, waiting = 0;
  games.forEach(function (g) {
    var ev = byRound[g.round];
    if (!ev || !g.unixtime) return;
    var start = new Date(g.unixtime * 1000);
    // Unscheduled games sit at Monday 12:00pm VENUE time in Squiggle (12:30pm Melbourne for
    // an Adelaide game), so check its local time, not Melbourne's.
    var lt = String(g.localtime || g.date || '');
    var placeholder = /^\d{4}-\d{2}-\d{2} 12:00:00$/.test(lt) && new Date(lt.slice(0, 10) + 'T00:00:00Z').getUTCDay() === 1;
    if (placeholder) { waiting++; return; }

    var title = ev.getTitle().replace(/\s*\(day TBC\)\s*$/i, '');
    var same = !ev.isAllDayEvent() && ev.getStartTime().getTime() === start.getTime() && title === ev.getTitle();
    if (same) return;

    var when = Utilities.formatDate(start, CT_TZ, 'EEE d MMM h:mma');
    Logger.log('AFL %s: R%s %s → %s', dryRun ? 'would update' : 'updating', g.round, title, when);
    if (!dryRun) {
      ev.setTime(start, new Date(start.getTime() + AFL_GAME_HOURS * 3600 * 1000));  // also turns an all-day placeholder into a timed event
      if (title !== ev.getTitle()) ev.setTitle(title);
    }
    changed++;
  });

  Logger.log('AFL: %s game(s) %s; %s still waiting on the AFL for a day and time.', changed, dryRun ? 'would change' : 'updated', waiting);
  if (changed && !dryRun) {
    try { syncCalendarTasks(); } catch (err) { Logger.log('AFL: calendar sync failed: ' + err); }
  }
  if (!waiting && !dryRun && !changed) Logger.log('AFL: every game is scheduled — nothing left to watch this season.');
}
