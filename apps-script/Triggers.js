// ═══════════════════════════════════════════════════════════════════════════════
//  Triggers.gs
//  Apps Script allows 20 triggers per script; this one hit the limit (Dec 2026).
//
//  listTriggers   — logs every trigger and what cleanupTriggers would do with it.
//                   Changes nothing.
//  cleanupTriggers — removes only the clear-cut ones:
//      ORPHAN    its function no longer exists in the script (feature removed/renamed),
//                so it fails every time it fires;
//      DUPLICATE same function, same kind of trigger, same source as one already kept
//                (an install step run twice) — the first one is kept.
//  Everything else is left alone. Apps Script doesn't say a time trigger's schedule
//  (hourly, daily…), so two time triggers for one function count as duplicates.
// ═══════════════════════════════════════════════════════════════════════════════

function listTriggers() { return trgRun_(false); }
function cleanupTriggers() { return trgRun_(true); }

function trgRun_(remove) {
  var triggers = ScriptApp.getProjectTriggers();
  var seen = {}, counts = { KEEP: 0, ORPHAN: 0, DUPLICATE: 0 };
  Logger.log('%s triggers (limit 20)%s', String(triggers.length), remove ? ' — removing orphans and duplicates' : ' — listing only, nothing changed');

  triggers.forEach(function (t) {
    var fn = t.getHandlerFunction();
    var type = String(t.getEventType());              // CLOCK, ON_EVENT_UPDATED, ON_EDIT…
    var source = String(t.getTriggerSource());        // CLOCK, CALENDAR, SPREADSHEETS…
    var key = fn + '|' + type + '|' + source + '|' + (t.getTriggerSourceId() || '');
    var status = typeof globalThis[fn] !== 'function' ? 'ORPHAN' : (seen[key] ? 'DUPLICATE' : 'KEEP');
    if (status === 'KEEP') seen[key] = true;
    counts[status]++;
    Logger.log('%s  %s  (%s)', status === 'KEEP' ? 'keep     ' : (remove ? 'REMOVED  ' : status + (status === 'ORPHAN' ? '   ' : '')), fn, type);
    if (remove && status !== 'KEEP') ScriptApp.deleteTrigger(t);
  });

  var gone = counts.ORPHAN + counts.DUPLICATE;
  Logger.log('%s keep, %s orphan, %s duplicate → %s', String(counts.KEEP), String(counts.ORPHAN), String(counts.DUPLICATE),
    !gone ? 'nothing to clean up.' : remove ? 'removed ' + gone + ', ' + counts.KEEP + ' of 20 in use.' : 'cleanupTriggers would free ' + gone + ' (leaving ' + counts.KEEP + ' of 20).');
}
