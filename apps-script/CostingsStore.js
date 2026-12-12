/**
 * G'Day Tiger — Costings → Supabase (via TIGER OS /api/script-data)
 * Added: 2026-12-13 — phase 1 of moving costings off Notion.
 *
 * Every place that writes costing data to Notion also calls one of these, so the
 * Supabase copy stays in step. TIGER OS reads Supabase when Vercel has
 * COSTINGS_BACKEND=supabase (Notion otherwise), so this is safe to run either way.
 *
 * Hooked in from:
 *   SyncCostingsToNotion.js → updateNotionPage()      (food + coffee price/GP changes)
 *   OtherCostings.js        → syncOtherToNotion()     (OTHER tab: create / update / archive)
 *   AddProduct.js           → apCreateNotionProduct_() (new product row)
 *   MarginReview.js         → mrWriteToNotion_()      (weekly margin_review payload)
 *   SyncIngredientPrices.js → sipWriteToNotion_()     (ingredient_prices payload)
 *
 * Best-effort: a failure is logged, never thrown, so a Supabase hiccup can't stop
 * the Notion write (still the source of truth until phase 2).
 *
 * Script Properties: CRON_SECRET (already set — shared with EmailToTasks / script-task).
 */

var CS_URL = 'https://gdaytiger-app.vercel.app/api/script-data';

function csPost_(payload) {
  try {
    var secret = PropertiesService.getScriptProperties().getProperty('CRON_SECRET');
    if (!secret) { Logger.log('[CostingsStore] CRON_SECRET not set — Supabase not updated'); return null; }
    var resp = UrlFetchApp.fetch(CS_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + secret },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
    var code = resp.getResponseCode();
    if (code >= 300) Logger.log('[CostingsStore] ' + payload.action + ' → HTTP ' + code + ': ' + resp.getContentText().slice(0, 300));
    return code < 300 ? JSON.parse(resp.getContentText() || '{}') : null;
  } catch (e) {
    Logger.log('[CostingsStore] ' + payload.action + ' error: ' + e.message);
    return null;
  }
}

/** rows: [{ name?, notion_page_id?, category?, cost?, sell_price?, profit_pct?, prev_profit_pct?, profit_changed? }]
 *  With a name → upsert on name (creates the row). Without → updates the row linked to that Notion page. */
function csUpsertCostings_(rows) {
  if (!rows || !rows.length) return null;
  return csPost_({ action: 'upsertCostings', rows: rows });
}

function csDeleteCosting_(by) {
  return csPost_({ action: 'deleteCosting', name: by.name, notion_page_id: by.notion_page_id });
}

/** key: 'margin_review' | 'ingredient_prices' */
function csSetData_(key, data) {
  return csPost_({ action: 'setData', key: key, data: data });
}

/** Round like the Notion writers do, keeping null as null. */
function csR2_(v) { return v == null || !isFinite(v) ? null : Math.round(v * 100) / 100; }
function csR1_(v) { return v == null || !isFinite(v) ? null : Math.round(v * 10) / 10; }
