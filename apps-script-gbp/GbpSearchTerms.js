// ═══════════════════════════════════════════════════════════════════════════════
//  GbpSearchTerms.gs — Research agent "Search Terms" (Socials → Research in TigerOS).
//
//  From the Business Profile Performance API (businessprofileperformance.googleapis.com):
//    • terms   — what people typed into Google Search / Maps before seeing the profile,
//                last complete month vs the month before and the same month last year.
//                Google reports small numbers only as "under N" (threshold), shown as <N.
//                Spellings of one search are merged (cafe / cafè / cafes, cowes cafe /
//                cafe cowes) and every search
//                for the café by name becomes one line, "G'Day Tiger (by name)".
//    • actions — the last 28 days vs the 28 before: profile views (Search + Maps, phone +
//                desktop), direction requests, calls, website clicks, menu clicks.
//  Writes a `research_search` JSON block on the OS page (read by /api/research).
//
//  SETUP (one-off): installResearchSearch — weekly trigger (Monday ~5am) and a first run.
//  runResearchSearch to run it any time.
//  If it fails with "API has not been used / is disabled", enable "Business Profile
//  Performance API" in the Google Cloud project this script uses.
// ═══════════════════════════════════════════════════════════════════════════════

var RT_PERF = 'https://businessprofileperformance.googleapis.com/v1/';
var RT_TOP = 15;        // terms kept
var RT_PAGES = 5;       // ×100 terms per month at most
var RT_DAYS = 28;
var RT_BRAND = /tiger/;                       // any search containing this is a search for us by name
var RT_BRAND_LABEL = "G'Day Tiger (by name)";
var RT_ACTIONS = {
  views: ['BUSINESS_IMPRESSIONS_MOBILE_SEARCH', 'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH', 'BUSINESS_IMPRESSIONS_MOBILE_MAPS', 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS'],
  directions: ['BUSINESS_DIRECTION_REQUESTS'],
  calls: ['CALL_CLICKS'],
  website: ['WEBSITE_CLICKS'],
  menu: ['BUSINESS_FOOD_MENU_CLICKS'],
};

function installResearchSearch() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runResearchSearch') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runResearchSearch').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(5).create();
  Logger.log('Search Terms: runs Mondays ~5am. Running now…');
  runResearchSearch();
}

function runResearchSearch() {
  var payload;
  try {
    var loc = 'locations/' + gbpLocation_().split('/').pop();   // Performance API wants locations/{id}
    payload = { terms: rtTerms_(loc), actions: rtActions_(loc), error: null };
  } catch (err) {
    payload = { error: String((err && err.message) || err) };
  }
  payload.updated = new Date().toISOString();
  Logger.log(JSON.stringify(payload, null, 1));
  gbpWriteOsBlock_('research_search', payload);
  return payload;
}

// ─── Search terms ─────────────────────────────────────────────────────────────
function rtTerms_(loc) {
  var now = new Date(), y = now.getFullYear(), m = now.getMonth() + 1;
  var ym = function (back) { var d = new Date(y, m - 1 - back, 1); return { year: d.getFullYear(), month: d.getMonth() + 1 }; };
  // Google publishes a month's terms a few days after it ends: use last month if it's there yet.
  var month = ym(1), cur = rtMonth_(loc, month);
  if (!Object.keys(cur).length) { month = ym(2); cur = rtMonth_(loc, month); }
  var prevMonth = { year: month.month === 1 ? month.year - 1 : month.year, month: month.month === 1 ? 12 : month.month - 1 };
  var prev = rtMonth_(loc, prevMonth);
  var lastYear = rtMonth_(loc, { year: month.year - 1, month: month.month });

  var list = Object.keys(cur).map(function (k) {
    var c = cur[k], p = prev[k], ly = lastYear[k];
    return { term: c.label, count: c.n, under: c.under, prev: p ? p.n : null, prevUnder: p ? p.under : null,
      lastYear: ly ? ly.n : null, isNew: !p };
  }).sort(function (a, b) { return b.count - a.count || (a.under ? 1 : 0) - (b.under ? 1 : 0); });

  var total = function (o) { return Object.keys(o).reduce(function (a, k) { return a + (o[k].under ? 0 : o[k].n); }, 0); };
  return {
    month: month.year + '-' + ('0' + month.month).slice(-2),
    top: list.slice(0, RT_TOP),
    // New this month and big enough to have an exact count (not "<N").
    newTerms: list.filter(function (t) { return t.isNew && !t.under; }).slice(0, 5),
    count: list.length,
    searches: total(cur), prevSearches: total(prev), lastYearSearches: total(lastYear),
  };
}

// Merge key for one search: accents dropped, plurals dropped (cafes → cafe), words in any order,
// brand → one key.
function rtKey_(term) {
  var t = String(term).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  if (RT_BRAND.test(t)) return '#brand';
  return t.split(' ').map(function (w) {
    if (w.length > 4 && /(ch|sh|x)es$/.test(w)) return w.slice(0, -2);     // brunches, sandwiches
    return w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w;         // cafes, restaurants
  }).sort().join(' ');                                                     // word order: cowes cafe = cafe cowes
}

// { key: { n, under, label } } for one month, spellings merged. under=true → Google only says
// "fewer than n" for every spelling; any exact counts are added up and the "under"s left out.
function rtMonth_(loc, ym) {
  var raw = rtMonthRaw_(loc, ym), out = {};
  Object.keys(raw).forEach(function (term) {
    var r = raw[term], k = rtKey_(term);
    var o = out[k] || (out[k] = { n: 0, under: true, label: k === '#brand' ? RT_BRAND_LABEL : term, best: -1 });
    if (r.under) { if (o.under) o.n = Math.max(o.n, r.n); }
    else { if (o.under) { o.n = 0; o.under = false; } o.n += r.n; }
    if (k !== '#brand' && !r.under && r.n > o.best) { o.best = r.n; o.label = term; }   // show the commonest spelling
  });
  return out;
}

// { term: { n, under } } for one month, as Google reports it.
function rtMonthRaw_(loc, ym) {
  var out = {}, token = '';
  for (var page = 0; page < RT_PAGES; page++) {
    var q = ['monthlyRange.start_month.year=' + ym.year, 'monthlyRange.start_month.month=' + ym.month,
      'monthlyRange.end_month.year=' + ym.year, 'monthlyRange.end_month.month=' + ym.month, 'pageSize=100'];
    if (token) q.push('pageToken=' + encodeURIComponent(token));
    var data = gbpFetch_(RT_PERF + loc + '/searchkeywords/impressions/monthly?' + q.join('&'));
    (data.searchKeywordsCounts || []).forEach(function (s) {
      var v = s.insightsValue || {};
      if (v.value != null) out[s.searchKeyword] = { n: Number(v.value), under: false };
      else if (v.threshold != null) out[s.searchKeyword] = { n: Number(v.threshold), under: true };
    });
    token = data.nextPageToken;
    if (!token) break;
  }
  return out;
}

// ─── Profile actions: last 28 days vs the 28 before ───────────────────────────
function rtActions_(loc) {
  var tz = 'Australia/Melbourne';
  var end = new Date(Date.now() - 864e5 * 3);                    // daily metrics lag a few days
  var start = new Date(end.getTime() - 864e5 * (RT_DAYS * 2 - 1));
  var split = Utilities.formatDate(new Date(end.getTime() - 864e5 * (RT_DAYS - 1)), tz, 'yyyy-MM-dd');
  var part = function (d, name) {
    var p = Utilities.formatDate(d, tz, 'yyyy-M-d').split('-');
    return [name + '.year=' + p[0], name + '.month=' + p[1], name + '.day=' + p[2]];
  };
  var metrics = [];
  Object.keys(RT_ACTIONS).forEach(function (k) { metrics = metrics.concat(RT_ACTIONS[k]); });
  var q = metrics.map(function (m) { return 'dailyMetrics=' + m; })
    .concat(part(start, 'dailyRange.start_date'), part(end, 'dailyRange.end_date'));
  var data = gbpFetch_(RT_PERF + loc + ':fetchMultiDailyMetricsTimeSeries?' + q.join('&'));

  var sums = {}, points = 0;   // metric -> { cur, prev }
  (data.multiDailyMetricTimeSeries || []).forEach(function (blk) {
    (blk.dailyMetricTimeSeries || []).forEach(function (s) {
      var t = sums[s.dailyMetric] || (sums[s.dailyMetric] = { cur: 0, prev: 0 });
      ((s.timeSeries && s.timeSeries.datedValues) || []).forEach(function (dv) {
        var d = dv.date || {}, key = d.year + '-' + ('0' + d.month).slice(-2) + '-' + ('0' + d.day).slice(-2);
        t[key >= split ? 'cur' : 'prev'] += Number(dv.value || 0);   // missing value = 0
        points++;
      });
    });
  });
  // Guard against a reply shape we don't expect: say so rather than report zeros.
  if (!points) throw new Error('Daily metrics came back in an unexpected shape: ' + JSON.stringify(data).slice(0, 400));
  var out = { from: split, to: Utilities.formatDate(end, tz, 'yyyy-MM-dd'), days: RT_DAYS };
  Object.keys(RT_ACTIONS).forEach(function (k) {
    var cur = 0, prev = 0;
    RT_ACTIONS[k].forEach(function (m) { if (sums[m]) { cur += sums[m].cur; prev += sums[m].prev; } });
    out[k] = { cur: cur, prev: prev, change: prev > 0 ? Math.round((cur - prev) / prev * 100) : null };
  });
  return out;
}
