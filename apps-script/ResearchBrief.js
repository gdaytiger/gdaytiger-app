// ═══════════════════════════════════════════════════════════════════════════════
//  ResearchBrief.gs — starts Research stage 3 on TigerOS (Socials → Research):
//  Trend Radar (Claude web search) + "This week's post ideas", built from the trends and
//  the other agents' results. The work runs on the site (app/api/research/brief/route.ts);
//  this only kicks it off — the site answers straight away and finishes in 2–4 minutes.
//
//  WHEN IT RUNS: Mondays 6:30am, started by Scheduler.gs (after the 5am research agents).
//  runResearchBrief to start it now. Needs Script Property CRON_SECRET (already set).
// ═══════════════════════════════════════════════════════════════════════════════

var RB_URL = 'https://gdaytiger-app.vercel.app/api/research/brief';

function runResearchBrief() {
  var secret = PropertiesService.getScriptProperties().getProperty('CRON_SECRET');
  if (!secret) { Logger.log('Brief: CRON_SECRET not set — aborting.'); return; }
  var res = UrlFetchApp.fetch(RB_URL, {
    method: 'post',
    headers: { Authorization: 'Bearer ' + secret },
    muteHttpExceptions: true,
  });
  Logger.log('Brief: %s %s', res.getResponseCode(), res.getContentText().slice(0, 300));
  if (res.getResponseCode() === 401) Logger.log('Brief: CRON_SECRET here doesn’t match the one on Vercel.');
}
