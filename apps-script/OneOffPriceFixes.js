// ═══════════════════════════════════════════════════════════════════════════════
//  OneOffPriceFixes.gs — run applyPriceFixesDec2026 ONCE from the editor, then this
//  file is deleted. (Dec 2026 supplier-price catch-up.)
//
//  1. Butter  → 5Ways Devondale DSB1 ($16.47 /1kg → $24.71 per 1.5kg cell, factor 1.5)
//  2. Red onion → Sciclunas "Onions - Red Large Bag (10kg)" ($33.66 → $3.37 /kg, factor 0.1)
//     Both via replaceIngredient_: cell written, 'replace' ScannerMap row, NEW SKU tile cleared.
//  3. Coffee rescan, 60 days back: Seven Seeds (fixed parser) + Mörk (fixed file filter).
//  4. Trio rescan, 60 days back: sipper lids / straws / napkins / trays from "order has shipped".
//  5. Fryer oil R17 = $77.99 (5Ways 25 Nov) — stamps it as seen so the drift warning clears.
// ═══════════════════════════════════════════════════════════════════════════════
function applyPriceFixesDec2026() {
  const out = [];
  out.push('Butter: ' + JSON.stringify(replaceIngredient_({
    key: 'butter', price: 24.71, invoicePrice: 16.47, supplier: '5Ways', matchKeyword: 'DSB1',
    sig: '5WAYS|BUTTER SALTED DEVONDALE', description: 'BUTTER SALTED DEVONDALE' })));
  out.push('Red onion: ' + JSON.stringify(replaceIngredient_({
    key: 'red_onion', price: 3.37, invoicePrice: 33.66, supplier: 'Sciclunas', matchKeyword: 'Onions - Red Large Bag',
    sig: 'SCICLUNAS|ONIONS - RED LARGE BAG (10KG)', description: 'Onions - Red Large Bag (10kg)' })));

  out.push('Coffee rescan updates: ' + scanCoffeeSuppliers(new Date(Date.now() - 60 * 864e5)));

  const log = [];
  out.push('Trio rescan updates: ' + scanAbicorFromGmail_(log, 60));
  out.push(log.join('\n'));

  const food = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  const flog = [];
  validateAndUpdate(food, 'R17', 77.99, 'Fryer Oil Cottonseed /20L (5Ways 25 Nov)', flog, FOOD_CELL_META);
  out.push('Fryer oil: R17 = $' + food.getRange('R17').getValue() + ' ' + flog.join(' '));

  try { syncIngredientPrices(); out.push('Ingredient prices synced'); } catch (e) { out.push('syncIngredientPrices failed: ' + e.message); }
  try { syncDriftToNotion(); out.push('Drift warnings synced'); } catch (e) { out.push('syncDriftToNotion failed: ' + e.message); }
  Logger.log(out.join('\n'));
}
