/**
 * G'Day Tiger — Sweets Costings (bought-in cakes, cookies, muffins, slices)
 * Added: 2026-11-06
 *
 * Bought-in items have no recipe — cost is the invoice price ÷ portions per
 * unit (+ freight). One row per product lives on the OTHER tab of the Food
 * Costings sheet; formulas work out cost/portion and GP%.
 *
 *   setupSweetsSheet()        — run ONCE: builds the OTHER tab with today's
 *                                prices. Safe to re-run (won't overwrite).
 *   scanSweetsInvoices_()     — called hourly from scanAllSuppliers(). OCRs
 *                                only NEW Candied / Little Bertha / Dench PDFs
 *                                and updates PACK PRICE + LAST INVOICE.
 *   syncSweetsSquarePrices_() — pulls sell prices from Square into SELL PRICE.
 *   syncSweetsToNotion()      — called every 30 min from syncAllCostingsToNotion().
 *                                Pushes Cost / Sell / Profit % to Notion
 *                                (Category = Sweets), creating pages as needed.
 *   listSquareSweetCandidates() — diagnostic: logs Square items that look like
 *                                sweets, with variations + prices, to fix mapping.
 *
 * Dec 2026: the tab also holds the costings widget's OTHER section — bought-in
 * cold drinks, merchandise and retail beans. CATEGORY (col O) picks the Notion
 * category (blank = Sweets). Only Sweets rows include a takeaway bag in COST.
 * Pack prices auto-update from Seven Seeds (bean bags, by product code) and
 * 5Ways (drinks, by item code); others are typed in by hand.
 *
 * GP% here is EX-GST on both sides (cost ex GST ÷ sell ex GST) — the correct
 * margin for GST-taxable bought-in sweets. Bands: red <45%, amber 45–55%, green 55%+.
 */

var SWEETS_SS_ID   = '1nZvWNFaQTrJAt-ilYihZjYZKBzHd6x3qIrjFhdNQqAU';
var SWEETS_TAB     = 'OTHER';   // was 'SWEETS' — renamed 12 Dec 2026 (it holds all of costings → Other)

// The OTHER tab. A spreadsheet that still has the old SWEETS tab gets it renamed
// (data, formulas and column layout untouched).
function otherSheet_(ss) {
  ss = ss || SpreadsheetApp.openById(SWEETS_SS_ID);
  var cur = ss.getSheetByName(SWEETS_TAB);
  if (cur) return cur;
  var old = ss.getSheetByName('SWEETS');
  if (!old) return null;
  old.setName(SWEETS_TAB);
  var title = old.getRange(1, 1);
  if (/^SWEETS/i.test(String(title.getValue()))) title.setValue('OTHER — BOUGHT-IN COSTINGS (sweets, cold drinks, merch, beans)');
  Logger.log('Renamed the SWEETS tab to ' + SWEETS_TAB);
  return old;
}
var SWEETS_HDR_ROW = 3;          // header row; data starts on row 4
var SWEETS_FIRST   = 4;
var SWEETS_DB_ID   = '8f16358a47e54062b5fe1ce7a7480754';
var SWEETS_CATEGORY = 'Sweets';
var SWEETS_MAX_JUMP = 0.40;      // skip (and log) invoice prices that move >40% in one go
// Products discontinued in Square: their SWEETS-tab row is deleted on the next sync
// and Notion page archived. Drip Bags + Decaf (not stocked) deleted from Square 9 Dec 2026.
var SWEETS_REMOVED = ['DRIP BAGS', 'DECAF (250G)'];
// Notion categories this tab owns — the costings widget's OTHER section.
var SWEETS_OTHER_CATEGORIES = ['Sweets', 'Cold Drinks', 'Merchandise', 'Beans'];

// Column positions (1-based)
var SW = {
  ITEM: 1, SUPPLIER: 2, MATCH: 3, PACK: 4, INCL_GST: 5, PORTIONS: 6, FREIGHT: 7,
  COST: 8, SELL: 9, GP: 10, SQ_ITEM: 11, SQ_VAR: 12, LAST_INV: 13, STATUS: 14, CATEGORY: 15,
};
var SWEETS_HEADERS = [
  'ITEM (NOTION NAME)', 'SUPPLIER', 'INVOICE MATCH (regex)', 'PACK PRICE (AS INVOICED)',
  'PRICE INCL GST? (Y/N)', 'PORTIONS PER PACK', 'FREIGHT %', 'COST / PORTION (EX GST)',
  'SELL PRICE (INC GST)', 'GP % (EX GST)', 'SQUARE ITEM', 'SQUARE VARIATION', 'LAST INVOICE', 'STATUS', 'CATEGORY',
];

// Seed rows — prices from invoices as at 6 Nov 2026; sell prices as set 6 Nov 2026.
// [item, supplier, match, pack, inclGst, portions, freight%, sell, squareItem, squareVariation, lastInvoice, category?]
// category defaults to Sweets. A blank pack/portions = not costed yet (shown as "needs a cost").
var SWEETS_SEED = [
  ['COOKIE (MARSHY)',          'Candied Bakery', 'Choc Marshmallow',        2.75,  'Y', 1,  0, 5.50,  'Cookie',  'Marsh',  '2026-11-05'],
  ['BROWNIE',                  'Candied Bakery', 'Brownie SLAB',            55.00, 'Y', 20, 0, 6.50,  'Brownie', '',       '2026-11-05'],
  ['CAKE (CARROT)',            'Candied Bakery', 'Carrot Cakes?(?!\\s*logs)(?:\\s*slices)?', 4.20, 'Y', 1, 0, 8.50, 'Cake', 'Carrot Cake', '2026-11-05'],
  ['CAKE (MAPLE PECAN SLICE)', 'Candied Bakery', 'Maple Pecan',             3.40,  'Y', 1,  0, 7.00,  'Cake',    'Maple Pecan', '2026-11-05'],
  ['CANDIED PIE',              'Candied Bakery', 'Candied Pie',             45.45, 'Y', 8,  0, 10.00, 'Pie',     '',       '2026-11-05'],
  ['MUFFIN',                   'Little Bertha',  'Muffins',                 21.63, 'N', 6,  6, 6.50,  'Muffin',  'Raspberry', '2026-11-04'],
  ['GRANOLA BAR',              'Little Bertha',  'Granola Bar',             24.04, 'N', 6,  6, 6.50,  'Granola Bar', '',   '2026-11-04'],
  // Noisette (added 7 Nov 2026) — prices ex-GST; ~3% for the per-order fuel surcharge.
  ['PLAIN CROISSANT',          'Noisette',       '\\d{5}\\s+Croissant',   2.55,  'N', 1,  3, 7.50,  'Plain Croissant', '',  '2026-11-07'],
  ['ALMOND CROISSANT',         'Noisette',       'ALMOND croissant',        3.43,  'N', 1,  3, 8.50,  'Almond Croissant', '', '2026-11-07'],
  ['PORTUGUESE TART',          'Noisette',       'Portuguese Tart',         3.59,  'N', 1,  3, 7.00,  'Portuguese Tart', '',  '2026-11-07'],
  ['FRIAND (BLACKBERRY)',      'Dench',          'Blackberry Friand',       20.43, 'N', 6,  0, 6.50,  'Friand',  '',       '2026-11-04'],

  // ── OTHER (added 9 Dec 2026) ──
  // Cold drinks — 5Ways cartons of 24 (match = 5Ways item code), ex GST.
  ['ARANCIATA ROSSA',     '5Ways',       'SPAR330',          43.60, 'N', 24, 0, 5.00,  'Aranciata Rossa',  '', '2026-12-08', 'Cold Drinks'],
  ['MINERAL WATER',       '5Ways',       'SPMW',             53.70, 'N', 24, 0, 6.00,  'Mineral Water',    '', '2026-12-08', 'Cold Drinks'],
  ['WATER',               '5Ways',       'APNMW',            38.16, 'N', 24, 0, 4.00,  'Water',            '', '2026-12-08', 'Cold Drinks'],
  ['ORANGE JUICE',        'Redi Milk',   'SIMPLE JUICERY.*ORANGE', 35.60, 'N', 12, 0, 7.00,  'Orange Juice',     '', '2026-12-08', 'Cold Drinks'],
  // Coke: Woolworths receipts, GST-incl; PACK = price per can (slab ÷ 24/30), PORTIONS 1.
  ['COKE',                'Woolworths',  'Coca Cola (?:Classic|Drink Cans)', '', 'Y', 1, 0, 4.00, 'Coke',      '', '',           'Cold Drinks'],
  ['COKE ZERO SUGAR',     'Woolworths',  'Coca Cola Zero',    '',    'Y', 1,  0, 4.00,  'Coke Zero Sugar',  '', '',           'Cold Drinks'],
  // Yumbo: Xero invoice emails, $49.50 ex-GST a slab of 24 (Ben, Jan 2026: "$2.05 a can").
  ['YUMBO',               'Yumbo',       'Yumbo Lemonade',   49.50, 'N', 24, 0, 5.00,  'Yumbo',            '', '2026-09-23', 'Cold Drinks'],
  // Retail beans — Seven Seeds (match = product code), GST-free on the invoice.
  ['GOLDEN GATE (250G)',  'Seven Seeds', 'GG-BL-250G',       14.00, 'N', 1,  0, 21.00, 'Golden Gate',      '', '2026-12-01', 'Beans'],
  ['GOLDEN GATE (1KG)',   'Seven Seeds', 'GG-BL-1KG',        46.00, 'N', 1,  0, 72.00, '1 KG GG',          '', '2026-12-01', 'Beans'],
  ['F BOMB FILTER (250G)','Seven Seeds', 'F_BOMB-BL-250G',   18.00, 'N', 1,  0, 25.00, 'F BOMB Filter Blend', '', '2026-12-01', 'Beans'],
  // Merchandise — enter PACK PRICE (+ PORTIONS) on the tab to cost them.
  ['BLACK CLASSIC TEE',   '', '', '', 'N', '', 0, 45.00, "Black G'DAY TIGER Classic Tee", '', '', 'Merchandise'],
  ['WHITE CLASSIC TEE',   '', '', '', 'N', '', 0, 45.00, "White G'DAY TIGER Classic Tee", '', '', 'Merchandise'],
  ['SUNSHINE TEE',        '', '', '', 'N', '', 0, 45.00, 'Coffee, Sangas, Sunshine Tee',  '', '', 'Merchandise'],
  ['DAD CAP',             '', '', '', 'N', '', 0, 40.00, 'Dad Cap',                       '', '', 'Merchandise'],
  ['DINER MUG',           '', '', '', 'N', '', 0, 35.00, 'Diner Mug',                     '', '', 'Merchandise'],
  ['MILK GLASS MUG',      '', '', '', 'N', '', 0, 35.00, 'Milk Glass Mug',                '', '', 'Merchandise'],
  ['ACME CUP & SAUCER',   '', '', '', 'N', '', 0, 40.00, 'ACME Cup & Saucer',             '', '', 'Merchandise'],
  ['FRANK GREEN CERAMIC CUP', '', '', '', 'N', '', 0, 45.95, 'Frank Green Ceramic Cup',   '', '', 'Merchandise'],
];

// Supplier → Drive folder (by name, inside "Supplier Invoices", same as the
// SIMPLE_DRIVE_SUPPLIERS pattern) or fixed folder ID.
var SWEETS_SUPPLIERS = [
  { name: 'Candied Bakery', folderName: 'Candied Bakery', filter: /INV-|Invoice/i },
  { name: 'Little Bertha',  folderName: 'Little Bertha',  filter: /Invoice/i },
  { name: 'Dench',          folderId: '1Kes-5QAHFTHZi_dL__BcasZbVWKvSOcX', filter: /Invoice/i },
  { name: 'Noisette',       folderName: 'Noisette',       filter: /Invoice/i },
  // OTHER: retail bean bags by Seven Seeds product code; drinks by 5Ways item code.
  { name: 'Seven Seeds',    folderId: '1vUmERqIJC09Roy1GaymUbP0xuPmui0Ok', filter: /Invoice INV/i },
  { name: '5Ways',          folderId: '1nD4Mp3Un5Ixai9nP1-t3UuiRUeNQ67D4', filter: /TAX INVOICE/i, byItemCode: true },
  // Coke slabs off Woolworths eReceipts — price per can.
  // 120 days, not 45: Coke is bought every month or two, and one flavour can go a while
  // between buys (regular Coke: Aug/Sep 2026). The row's LAST INVOICE guard stops an
  // older receipt overwriting a newer price.
  { name: 'Woolworths',     folderId: '1uy3U9JoIhHsl2Rjp_XBn8qS4Bj06yl-V', filter: /eReceipt/i, perCan: true, days: 120 },
  // Yumbo bills by Xero email (PDF attached), not Drive.
  { name: 'Yumbo',          gmail: 'from:post.xero.com subject:Yumbo subject:Invoice has:attachment', filter: /Invoice/i },
];

// ─── SETUP ────────────────────────────────────────────────────────────────────

function setupSweetsSheet() {
  var ss = SpreadsheetApp.openById(SWEETS_SS_ID);
  var sh = otherSheet_(ss);
  if (sh && sh.getLastRow() >= SWEETS_FIRST) {
    Logger.log('OTHER tab already has data — not overwriting. Delete the tab to rebuild.');
    return;
  }
  if (!sh) sh = ss.insertSheet(SWEETS_TAB);

  sh.getRange(1, 1).setValue('OTHER — BOUGHT-IN COSTINGS (sweets, cold drinks, merch, beans)').setFontWeight('bold').setFontSize(14);
  sh.getRange(2, 1).setValue('Pack price auto-updates from Candied / Little Bertha / Dench invoices. ' +
    'Sell price auto-updates from Square. Edit PORTIONS / FREIGHT % by hand. GP is ex-GST. ' +
    'Bands: red <45%, amber 45–55%, green 55%+.').setFontStyle('italic');
  sh.getRange(SWEETS_HDR_ROW, 1, 1, SWEETS_HEADERS.length).setValues([SWEETS_HEADERS])
    .setFontWeight('bold').setBackground('#f3f3f3');

  for (var i = 0; i < SWEETS_SEED.length; i++) {
    var r = SWEETS_FIRST + i, s = SWEETS_SEED[i];
    sh.getRange(r, SW.ITEM, 1, 7).setValues([[s[0], s[1], s[2], s[3], s[4], s[5], s[6]]]);
    sh.getRange(r, SW.SELL).setValue(s[7]);
    sh.getRange(r, SW.SQ_ITEM, 1, 3).setValues([[s[8], s[9], s[10]]]);
    sh.getRange(r, SW.CATEGORY).setValue(s[11] || 'Sweets');
    writeSweetsFormulas_(sh, r);
  }
  formatSweetsSheet_(sh);
  SpreadsheetApp.flush();
  Logger.log('OTHER tab created with ' + SWEETS_SEED.length + ' rows.');
}

// Appends any SWEETS_SEED row the tab has never had (tracked in SWEETS_KNOWN),
// so new products go live on the next sync without a manual setup run. A row
// you delete by hand is not re-added.
function ensureSweetsRows_(log) {
  var sh = otherSheet_();
  if (!sh) return 0;
  // Dec 2026: tabs made before the CATEGORY column get it (existing rows = Sweets),
  // and every row's formulas are rewritten so only Sweets carry the takeaway bag.
  if (!String(sh.getRange(SWEETS_HDR_ROW, SW.CATEGORY).getValue()).trim()) {
    sh.getRange(SWEETS_HDR_ROW, SW.CATEGORY).setValue('CATEGORY').setFontWeight('bold').setBackground('#f3f3f3');
    for (var mr = SWEETS_FIRST; mr <= sh.getLastRow(); mr++) {
      if (!String(sh.getRange(mr, SW.ITEM).getValue()).trim()) continue;
      if (!String(sh.getRange(mr, SW.CATEGORY).getValue()).trim()) sh.getRange(mr, SW.CATEGORY).setValue('Sweets');
      writeSweetsFormulas_(sh, mr);
    }
    if (log) log.push('[Sweets] CATEGORY column added');
  }
  var props = PropertiesService.getScriptProperties();
  var known = {};
  try { JSON.parse(props.getProperty('SWEETS_KNOWN') || '[]').forEach(function (n) { known[n] = 1; }); } catch (e) {}
  var last = sh.getLastRow();
  // Delete discontinued products' rows (bottom-up so row numbers stay valid).
  if (last >= SWEETS_FIRST) {
    var names = sh.getRange(SWEETS_FIRST, SW.ITEM, last - SWEETS_FIRST + 1, 1).getValues();
    for (var di = names.length - 1; di >= 0; di--) {
      var dn = String(names[di][0] || '').trim().toUpperCase();
      if (SWEETS_REMOVED.indexOf(dn) === -1) continue;
      sh.deleteRow(SWEETS_FIRST + di);
      known[dn] = 1;
      if (log) log.push('[Sweets] removed row: ' + dn);
    }
    last = sh.getLastRow();
  }
  if (last >= SWEETS_FIRST) {
    sh.getRange(SWEETS_FIRST, SW.ITEM, last - SWEETS_FIRST + 1, 1).getValues()
      .forEach(function (v) { var n = String(v[0] || '').trim().toUpperCase(); if (n) known[n] = 1; });
  }
  if (!props.getProperty('SWEETS_KNOWN')) {
    // First run: everything seeded before 7 Nov 2026 counts as known (incl. deleted rows).
    ['COOKIE (MARSHY)', 'COOKIE (PRETZEL OAT)', 'BROWNIE', 'CAKE (CARROT)', 'CAKE (MAPLE PECAN SLICE)',
     'CANDIED PIE', 'MUFFIN', 'GRANOLA BAR', 'FRIAND (BLACKBERRY)'].forEach(function (n) { known[n] = 1; });
  }
  // Existing rows with PORTIONS still blank pick it up from the seed once it's known
  // (e.g. Orange Juice: 12 bottles a case, 9 Dec 2026). A value typed on the tab always wins.
  // Rows seeded without a supplier (Coke, Coke Zero, Yumbo — Dec 2026) pick up the
  // seed's supplier / match / GST / portions / pack once known. Only when SUPPLIER is blank.
  var seedBy = {};
  SWEETS_SEED.forEach(function (s) { if (s[1]) seedBy[String(s[0]).toUpperCase()] = s; });
  if (last >= SWEETS_FIRST) {
    sh.getRange(SWEETS_FIRST, 1, last - SWEETS_FIRST + 1, SW.SUPPLIER).getValues().forEach(function (v, i) {
      var n = String(v[SW.ITEM - 1] || '').trim().toUpperCase(), sd = seedBy[n];
      if (!n || !sd || String(v[SW.SUPPLIER - 1] || '').trim()) return;
      var r = SWEETS_FIRST + i;
      sh.getRange(r, SW.SUPPLIER, 1, 6).setValues([[sd[1], sd[2], sd[3], sd[4], sd[5], sd[6]]]);
      if (sd[10]) sh.getRange(r, SW.LAST_INV).setValue(sd[10]);
      if (log) log.push('[Sweets] ' + n + ' now priced from ' + sd[1]);
    });
  }
  var seedPortions = {}, seedMatch = {};
  SWEETS_SEED.forEach(function (s) {
    if (s[5] !== '') seedPortions[String(s[0]).toUpperCase()] = s[5];
    if (s[2]) seedMatch[String(s[0]).toUpperCase()] = s[2];
  });
  if (last >= SWEETS_FIRST) {
    var pv = sh.getRange(SWEETS_FIRST, 1, last - SWEETS_FIRST + 1, SW.PORTIONS).getValues();
    pv.forEach(function (v, i) {
      var n = String(v[SW.ITEM - 1] || '').trim().toUpperCase();
      if (n && !String(v[SW.MATCH - 1] || '').trim() && seedMatch[n]) {
        sh.getRange(SWEETS_FIRST + i, SW.MATCH).setValue(seedMatch[n]);
        if (log) log.push('[Sweets] ' + n + ' match → ' + seedMatch[n]);
      }
      if (n && v[SW.PORTIONS - 1] === '' && seedPortions[n] !== undefined) {
        sh.getRange(SWEETS_FIRST + i, SW.PORTIONS).setValue(seedPortions[n]);
        if (log) log.push('[Sweets] ' + n + ' portions → ' + seedPortions[n]);
      }
    });
  }
  var added = 0;
  SWEETS_SEED.forEach(function (s) {
    var name = String(s[0]).toUpperCase();
    if (known[name]) return;
    var r = Math.max(sh.getLastRow() + 1, SWEETS_FIRST);
    sh.getRange(r, SW.ITEM, 1, 7).setValues([[s[0], s[1], s[2], s[3], s[4], s[5], s[6]]]);
    sh.getRange(r, SW.SELL).setValue(s[7]);
    sh.getRange(r, SW.SQ_ITEM, 1, 3).setValues([[s[8], s[9], s[10]]]);
    sh.getRange(r, SW.CATEGORY).setValue(s[11] || 'Sweets');
    writeSweetsFormulas_(sh, r);
    known[name] = 1; added++;
    if (log) log.push('[Sweets] added row: ' + s[0]);
  });
  props.setProperty('SWEETS_KNOWN', JSON.stringify(Object.keys(known)));
  if (added) { formatSweetsSheet_(sh); SpreadsheetApp.flush(); }
  return added;
}

// One small takeaway bag per portion: FOOD!P7 is the Small Bags carton price (20,200 bags).
var SWEETS_BAG_CELL = 'FOOD!$P$7';
var SWEETS_BAG_PACK = 20200;
var SWEETS_BAG_EXPR_ = 'IFERROR(N(' + SWEETS_BAG_CELL + ')/' + SWEETS_BAG_PACK + ',0)';

// Run once after deploying: rewrites COST/GP/STATUS formulas on every existing row.
function applySweetsFormulas() {
  var sh = otherSheet_();
  for (var r = SWEETS_FIRST; r <= sh.getLastRow(); r++) {
    if (String(sh.getRange(r, SW.ITEM).getValue()).trim()) writeSweetsFormulas_(sh, r);
  }
  sh.getRange(SWEETS_HDR_ROW - 1, 1).setValue(
    'Pack price auto-updates from Candied / Little Bertha / Dench / Noisette invoices. ' +
    'Sell price auto-updates from Square. Edit PORTIONS / FREIGHT % by hand. ' +
    'COST includes 1 small bag (FOOD!P7 / 20,200). GP is ex-GST. Bands: red <45%, amber 45–55%, green 55%+.');
  SpreadsheetApp.flush();
  Logger.log('Sweets formulas rewritten with small bag cost.');
}

function writeSweetsFormulas_(sh, r) {
  var A = function (col) { return sh.getRange(r, col).getA1Notation(); };
  sh.getRange(r, SW.COST).setFormula(
    '=IF(OR(' + A(SW.PACK) + '="",' + A(SW.PORTIONS) + '=""),"",' +
    'ROUND(IF(UPPER(' + A(SW.INCL_GST) + ')="Y",' + A(SW.PACK) + '/1.1,' + A(SW.PACK) + ')/' +
    A(SW.PORTIONS) + '*(1+N(' + A(SW.FREIGHT) + ')/100)+' +
    'IF(OR(' + A(SW.CATEGORY) + '="",UPPER(' + A(SW.CATEGORY) + ')="SWEETS"),' + SWEETS_BAG_EXPR_ + ',0),4))');
  sh.getRange(r, SW.GP).setFormula(
    '=IF(OR(' + A(SW.COST) + '="",' + A(SW.SELL) + '=""),"",ROUND((1-' + A(SW.COST) + '/(' + A(SW.SELL) + '/1.1))*100,1))');
  sh.getRange(r, SW.STATUS).setFormula(
    '=IF(' + A(SW.GP) + '="","UNCOSTED",IF(' + A(SW.GP) + '<45,"RED",IF(' + A(SW.GP) + '<55,"AMBER","GREEN")))');
}

function formatSweetsSheet_(sh) {
  var n = Math.max(sh.getLastRow() - SWEETS_FIRST + 1, 1);
  sh.getRange(SWEETS_FIRST, SW.PACK, n, 1).setNumberFormat('$0.00');
  sh.getRange(SWEETS_FIRST, SW.COST, n, 1).setNumberFormat('$0.00');
  sh.getRange(SWEETS_FIRST, SW.SELL, n, 1).setNumberFormat('$0.00');
  sh.getRange(SWEETS_FIRST, SW.GP, n, 1).setNumberFormat('0.0');
  sh.setFrozenRows(SWEETS_HDR_ROW);
  sh.autoResizeColumns(1, SWEETS_HEADERS.length);
}

function readSweetsRows_() {
  var sh = otherSheet_();
  if (!sh) return { sheet: null, rows: [] };
  var last = sh.getLastRow();
  if (last < SWEETS_FIRST) return { sheet: sh, rows: [] };
  var vals = sh.getRange(SWEETS_FIRST, 1, last - SWEETS_FIRST + 1, SWEETS_HEADERS.length).getValues();
  var rows = [];
  vals.forEach(function (v, i) {
    var name = String(v[SW.ITEM - 1] || '').trim();
    if (!name) return;
    var num = function (x) { return (x === '' || x === null || isNaN(x)) ? null : Number(x); };
    rows.push({
      row: SWEETS_FIRST + i, name: name,
      supplier: String(v[SW.SUPPLIER - 1] || '').trim(),
      match:    String(v[SW.MATCH - 1] || '').trim(),
      pack: num(v[SW.PACK - 1]), cost: num(v[SW.COST - 1]), sell: num(v[SW.SELL - 1]), gp: num(v[SW.GP - 1]),
      squareItem: String(v[SW.SQ_ITEM - 1] || '').trim(), squareVar: String(v[SW.SQ_VAR - 1] || '').trim(),
      lastInv: v[SW.LAST_INV - 1],
      category: String(v[SW.CATEGORY - 1] || '').trim() || SWEETS_CATEGORY,
    });
  });
  return { sheet: sh, rows: rows };
}

// ─── INVOICE SCANNER ──────────────────────────────────────────────────────────
// Tracks which PDFs it has already read (Script Property SWEETS_SEEN) so each
// invoice is OCR'd once. Processes oldest → newest so the latest price wins.

function scanSweetsInvoices_(log) {
  log = log || [];
  var data = readSweetsRows_();
  if (!data.sheet) { log.push('[Sweets] OTHER tab missing — run setupSweetsSheet()'); return 0; }

  var props = PropertiesService.getScriptProperties();
  var seen = {};
  try { (JSON.parse(props.getProperty('SWEETS_SEEN') || '[]')).forEach(function (id) { seen[id] = 1; }); } catch (e) {}
  var cutoff = new Date(Date.now() - 45 * 86400000);
  var cutoffStr = Utilities.formatDate(cutoff, 'Australia/Melbourne', 'yyyy-MM-dd');
  var updates = 0, newlySeen = [];

  SWEETS_SUPPLIERS.forEach(function (sup) {
    var rows = data.rows.filter(function (r) { return r.supplier === sup.name && r.match; });
    if (!rows.length) return;
    if (sup.gmail) { updates += sweetsScanGmail_(sup, rows, data, seen, newlySeen, cutoffStr, log); return; }
    var folder = null;
    try {
      if (sup.folderId) folder = DriveApp.getFolderById(sup.folderId);
      else {
        var root = getDriveFolder_(DRIVE_ROOT_FOLDER);
        folder = root ? getFolderByName_(root, sup.folderName) : null;
      }
    } catch (e) { log.push('[Sweets/' + sup.name + '] folder error: ' + e.message); return; }
    if (!folder) { log.push('[Sweets/' + sup.name + '] folder not found'); return; }

    var supCutoff = sup.days ? new Date(Date.now() - sup.days * 86400000) : cutoff;
    var supCutoffStr = Utilities.formatDate(supCutoff, 'Australia/Melbourne', 'yyyy-MM-dd');
    var pdfs = getRecentPDFs_(folder, supCutoff)
      .filter(function (f) { return !seen[f.getId()] && sup.filter.test(f.getName()); })
      .sort(function (a, b) { return a.getName() < b.getName() ? -1 : 1; });   // names start YYYY-MM-DD
    if (!pdfs.length) { log.push('[Sweets/' + sup.name + '] no new invoices'); return; }

    pdfs.forEach(function (pdf) {
      var invDate = (pdf.getName().match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || '';
      newlySeen.push(pdf.getId());
      // Go by the INVOICE date in the file name, not when the PDF landed in Drive —
      // old invoices back-filled into Drive (e.g. the GST report, Nov 2026) must not
      // overwrite current prices.
      if (invDate && invDate < supCutoffStr) {
        log.push('[Sweets/' + sup.name + '] skipped old invoice ' + pdf.getName());
        return;
      }
      var text = extractPdfText(pdf.getId());
      if (!text) return;
      var flat = text.replace(/\s+/g, ' ');
      rows.forEach(function (r) {
        // Never let an invoice older than the one already recorded overwrite this row.
        var rowLast = sweetsYmd_(r.lastInv);
        if (invDate && rowLast && invDate < rowLast) return;
        var unit = sup.byItemCode ? sweets5WaysPrice_(text, r.match)
                 : sup.perCan ? sweetsCanPrice_(flat, r.match)
                 : sweetsExtractUnitPrice_(flat, r.match);
        if (unit === null) {
          // The product is on this invoice but no price came out — show the text so the
          // parser can be fixed (e.g. Woolworths printing "30 x 375mL" differently).
          var mi = -1;
          try { mi = flat.search(new RegExp(r.match, 'i')); } catch (e) {}
          if (mi >= 0) log.push('[Sweets/' + sup.name + '] ⚠ ' + r.name + ' is on ' + pdf.getName() +
            ' but no price read: "' + flat.slice(Math.max(0, mi - 20), mi + 90) + '"');
          return;
        }
        var old = r.pack;
        if (old && Math.abs(unit - old) / old > SWEETS_MAX_JUMP) {
          log.push('[Sweets] ⚠ ' + r.name + ' $' + old + ' → $' + unit + ' (>' + (SWEETS_MAX_JUMP * 100) +
            '% jump) in ' + pdf.getName() + ' — NOT applied, check pack size');
          return;
        }
        if (old === null || Math.abs(unit - old) >= 0.005) {
          data.sheet.getRange(r.row, SW.PACK).setValue(unit);
          log.push('[Sweets] ' + r.name + ' $' + (old === null ? '—' : old) + ' → $' + unit + ' (' + pdf.getName() + ')');
          r.pack = unit; updates++;
        }
        if (invDate) { data.sheet.getRange(r.row, SW.LAST_INV).setValue(invDate); r.lastInv = invDate; }
      });
    });
  });

  if (newlySeen.length) {
    var all = Object.keys(seen).concat(newlySeen).slice(-400);
    props.setProperty('SWEETS_SEEN', JSON.stringify(all));
  }
  SpreadsheetApp.flush();
  return updates;
}

// Gmail-billed supplier (Yumbo): read the PDF on each invoice email (oldest first).
function sweetsScanGmail_(sup, rows, data, seen, newlySeen, cutoffStr, log) {
  var updates = 0;
  var after = Utilities.formatDate(new Date(Date.now() - 45 * 86400000), 'Australia/Melbourne', 'yyyy/MM/dd');
  var msgs = [];
  GmailApp.search(sup.gmail + ' after:' + after).forEach(function (th) {
    th.getMessages().forEach(function (m) { if (!seen[m.getId()]) msgs.push(m); });
  });
  msgs.sort(function (a, b) { return a.getDate() - b.getDate(); });
  if (!msgs.length) { log.push('[Sweets/' + sup.name + '] no new invoices'); return 0; }
  msgs.forEach(function (m) {
    newlySeen.push(m.getId());
    var invDate = Utilities.formatDate(m.getDate(), 'Australia/Melbourne', 'yyyy-MM-dd');
    if (invDate < cutoffStr) return;
    var pdf = m.getAttachments().filter(function (a) { return /\.pdf$/i.test(a.getName()) && sup.filter.test(a.getName()); })[0];
    if (!pdf) return;
    var text = extractPdfTextFromBlob_(pdf.copyBlob());
    if (!text) return;
    var flat = text.replace(/\s+/g, ' ');
    rows.forEach(function (r) {
      var rowLast = sweetsYmd_(r.lastInv);
      if (rowLast && invDate < rowLast) return;
      var unit = sweetsExtractUnitPrice_(flat, r.match);
      if (unit === null) return;
      var old = r.pack;
      if (old && Math.abs(unit - old) / old > SWEETS_MAX_JUMP) {
        log.push('[Sweets] ⚠ ' + r.name + ' $' + old + ' → $' + unit + ' (>40% jump) in ' + pdf.getName() + ' — NOT applied');
        return;
      }
      if (old === null || Math.abs(unit - old) >= 0.005) {
        data.sheet.getRange(r.row, SW.PACK).setValue(unit);
        log.push('[Sweets] ' + r.name + ' $' + (old === null ? '—' : old) + ' → $' + unit + ' (' + sup.name + ' ' + pdf.getName() + ')');
        r.pack = unit; updates++;
      }
      data.sheet.getRange(r.row, SW.LAST_INV).setValue(invDate); r.lastInv = invDate;
    });
  });
  return updates;
}

// Woolworths eReceipt slab line → price per can, e.g. "^#Coca Cola Classic 30x375ml 31.00"
// → 31.00 ÷ 30 = 1.03; "… 24x375ml Qty 2 @ $24.00 each 48.00" → 48 ÷ 2 ÷ 24. GST-incl.
function sweetsCanPrice_(flatText, matchSrc) {
  var re;
  try {
    re = new RegExp('(?:' + matchSrc + ')[^$#^]{0,25}?(\\d+)\\s*x\\s*\\d+\\s*ml\\s+(?:Qty\\s+(\\d+)\\s+@\\s+\\$?[\\d.]+\\s+each\\s+)?\\$?(\\d+\\.\\d{2})', 'i');
  } catch (e) { return null; }
  var m = re.exec(flatText);
  if (!m) return null;
  var cans = parseInt(m[1], 10), qty = m[2] ? parseInt(m[2], 10) : 1, amount = parseFloat(m[3]);
  if (!(cans > 0) || !(qty > 0) || !(amount > 0)) return null;
  return Math.round(amount / qty / cans * 100) / 100;
}

// LAST INVOICE cell → 'YYYY-MM-DD' (the sheet may hold a Date or a string).
function sweetsYmd_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Australia/Melbourne', 'yyyy-MM-dd');
  var m = String(v).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

// Xero-style invoice line: "<desc> <qty> <unit> [disc%] [tax%] <amount>".
// Returns amount ÷ qty (so supplier discounts are baked in), or null.
function sweetsExtractUnitPrice_(flatText, matchSrc) {
  var re;
  try {
    // The quantity may run straight on from the description — Seven Seeds prints
    // "…Wholebeans5 14.00 0% 70.00" / "…pricing_group_B8 46.00" — so it needn't follow a
    // space, just not another digit. The qty × price ≈ amount check below catches misreads.
    re = new RegExp('(?:' + matchSrc + ')[^$]{0,60}?(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s\\$?(\\d+\\.\\d{2})\\s(?:(?:\\d+(?:\\.\\d+)?%|NO GST|GST)\\s)*\\$?(\\d[\\d,]*\\.\\d{2})', 'ig');
  } catch (e) { return null; }
  var m, best = null;
  while ((m = re.exec(flatText)) !== null) {
    var qty = parseFloat(m[1]), unit = parseFloat(m[2]), amount = parseFloat(m[3].replace(/,/g, ''));
    if (!(qty > 0) || !(amount > 0)) continue;                 // skip NO CHARGE lines
    var perUnit = Math.round(amount / qty * 100) / 100;
    if (Math.abs(perUnit - unit) / unit > 0.25) continue;      // misparse guard (discount is ~3.5%)
    best = perUnit;                                            // first valid line wins
    break;
  }
  return best;
}

// 5Ways invoices: the line whose item code is exactly `code` (e.g. SPMW) → its unit price.
function sweets5WaysPrice_(text, code) {
  var C = String(code || '').toUpperCase().trim();
  if (!C) return null;
  var line = parse5WaysLines(text).filter(function (it) { return String(it.itemCode || '').toUpperCase().trim() === C; })[0];
  return line && line.unitPrice > 0 ? Math.round(line.unitPrice * 100) / 100 : null;
}

// Does a SWEETS-tab row price this invoice line? Match = exact item code, or the
// MATCH regex tested against the description (e.g. Redi Milk "SIMPLE JUICERY - ORANGE").
function sweetsRowForLine_(supplier, code, description) {
  if (!sweetsRowForLine_._rows) {
    try { sweetsRowForLine_._rows = readSweetsRows_().rows.filter(function (r) { return r.match; }); }
    catch (e) { sweetsRowForLine_._rows = []; }
  }
  var S = String(supplier || '').toUpperCase(), C = String(code || '').trim().toUpperCase(), D = String(description || '');
  return sweetsRowForLine_._rows.filter(function (r) {
    if (r.supplier.toUpperCase() !== S) return false;
    if (C && r.match.toUpperCase() === C) return true;
    try { return D && new RegExp(r.match, 'i').test(D); } catch (e) { return false; }
  })[0] || null;
}
function sweetsTracksLine_(supplier, code, description) { return !!sweetsRowForLine_(supplier, code, description); }

// Called by a supplier scanner (Redi Milk) for a line the OTHER tab prices: writes
// the pack price (same >40% jump guard as the sweets scanner). True = handled.
function sweetsPriceFromScan_(supplier, description, price, log) {
  var r = sweetsRowForLine_(supplier, '', description);
  if (!r) return false;
  var old = r.pack;
  if (old && Math.abs(price - old) / old > SWEETS_MAX_JUMP) {
    if (log) log.push('  [Sweets] ⚠ ' + r.name + ' $' + old + ' → $' + price + ' (>40% jump) — NOT applied');
    return true;
  }
  var sh = otherSheet_();
  if (old === null || Math.abs(price - old) >= 0.005) {
    sh.getRange(r.row, SW.PACK).setValue(price);
    if (log) log.push('  [Sweets] ' + r.name + ' $' + (old === null ? '—' : old) + ' → $' + price + ' (' + supplier + ')');
    r.pack = price;
  }
  sh.getRange(r.row, SW.LAST_INV).setValue(Utilities.formatDate(new Date(), 'Australia/Melbourne', 'yyyy-MM-dd'));
  return true;
}

// Item codes the tab prices for a supplier — the 5Ways scanner uses this so they
// don't show as NEW SKUs. Cached per execution.
function sweetsTracksCode_(supplier, code) {
  if (!sweetsTracksCode_._codes) {
    sweetsTracksCode_._codes = {};
    try {
      readSweetsRows_().rows.forEach(function (r) {
        if (r.match) sweetsTracksCode_._codes[(r.supplier + '|' + r.match).toUpperCase()] = 1;
      });
    } catch (e) { /* tab missing — nothing tracked */ }
  }
  return !!sweetsTracksCode_._codes[(supplier + '|' + String(code || '').trim()).toUpperCase()];
}

// Drop NEW SKU entries for codes the tab now prices (e.g. SPMW after it was added here).
function sweetsClearTrackedSkus_(log) {
  var props = PropertiesService.getScriptProperties();
  var list = JSON.parse(props.getProperty('unmappedSkus') || '[]');
  var kept = list.filter(function (s) { return !(s.code && sweetsTracksCode_(s.supplier, s.code)); });
  if (kept.length === list.length) return 0;
  props.setProperty('unmappedSkus', JSON.stringify(kept));
  if (log) log.push('[Sweets] cleared ' + (list.length - kept.length) + ' NEW SKU tile(s) now costed here');
  return list.length - kept.length;
}

// Re-read the last 45 days of sweets invoices (after a parser change).
function rescanSweetsInvoices() {
  PropertiesService.getScriptProperties().deleteProperty('SWEETS_SEEN');
  var log = [];
  var n = scanSweetsInvoices_(log);
  Logger.log(log.join('\n') + '\n' + n + ' sweets price(s) updated');
}

// ─── SQUARE SELL PRICES ───────────────────────────────────────────────────────

function syncSweetsSquarePrices_(log) {
  log = log || [];
  var token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  if (!token) { log.push('[Sweets/Square] SQUARE_ACCESS_TOKEN not set'); return 0; }
  var data = readSweetsRows_();
  if (!data.sheet) return 0;
  var items = squareFetchAllItems_(token, log);
  if (!items) return 0;
  var updates = 0;
  data.rows.forEach(function (r) {
    if (!r.squareItem) return;
    var item = sweetsFindSquareItem_(items, r.squareItem, r.squareVar);
    if (!item) { log.push('[Sweets/Square] not found: ' + r.name + ' (Square "' + r.squareItem + '")'); return; }
    var cents = sweetsVariationPrice_(item, r.squareVar);
    if (cents === null) { log.push('[Sweets/Square] no price: ' + r.name); return; }
    var price = Math.round(cents) / 100;
    if (r.sell === null || Math.abs(price - r.sell) >= 0.005) {
      data.sheet.getRange(r.row, SW.SELL).setValue(price);
      log.push('[Sweets/Square] ' + r.name + ' sell $' + (r.sell === null ? '—' : r.sell) + ' → $' + price);
      updates++;
    }
  });
  SpreadsheetApp.flush();
  return updates;
}

// Exact name first, then an item whose name contains the target and (if a
// variation is given) has that variation, then any contains-match.
function sweetsFindSquareItem_(items, target, variation) {
  var T = target.toUpperCase(), V = (variation || '').toUpperCase();
  var nameOf = function (o) { return (o.item_data && o.item_data.name || '').toUpperCase().trim(); };
  var hasVar = function (o) {
    if (!V) return true;
    return ((o.item_data && o.item_data.variations) || []).some(function (v) {
      return (v.item_variation_data && v.item_variation_data.name || '').toUpperCase().indexOf(V) !== -1;
    });
  };
  var exact = items.filter(function (o) { return nameOf(o) === T && hasVar(o); });
  if (exact.length) return exact[0];
  var contains = items.filter(function (o) { return nameOf(o).indexOf(T) !== -1 && hasVar(o); });
  if (contains.length) return contains[0];
  // Variation baked into the item name, e.g. "Carrot Cake"
  if (V) {
    var both = items.filter(function (o) { var n = nameOf(o); return n.indexOf(T) !== -1 && n.indexOf(V) !== -1; });
    if (both.length) return both[0];
  }
  return null;
}

function sweetsVariationPrice_(item, variation) {
  var vars = (item.item_data && item.item_data.variations) || [];
  if (!vars.length) return null;
  var V = (variation || '').toUpperCase(), chosen = null;
  if (V) chosen = vars.filter(function (v) {
    return (v.item_variation_data && v.item_variation_data.name || '').toUpperCase().indexOf(V) !== -1;
  })[0] || null;
  chosen = chosen || vars[0];
  var pm = chosen.item_variation_data && chosen.item_variation_data.price_money;
  return pm ? pm.amount : null;
}

// ─── NOTION SYNC ──────────────────────────────────────────────────────────────

// Old name — kept so existing triggers and habits still work.
function syncSweetsToNotion() { return syncOtherToNotion(); }

function syncOtherToNotion() {
  var key = PropertiesService.getScriptProperties().getProperty('NOTION_API_KEY');
  if (!key) throw new Error('NOTION_API_KEY not set.');
  var log = [];
  try { ensureSweetsRows_(log); } catch (e) { log.push('[Sweets] add-rows error: ' + e.message); }
  try { syncSweetsSquarePrices_(log); } catch (e) { log.push('[Sweets/Square] error: ' + e.message); }
  try { if (sweetsClearTrackedSkus_(log)) syncDriftToNotion(); } catch (e) { log.push('[Sweets] NEW SKU clear error: ' + e.message); }

  var data = readSweetsRows_();
  if (!data.sheet) return 'Sweets sync: OTHER tab missing — run setupSweetsSheet()';

  // Notion pages in Sweets OR Food (bought-in pages moved across on first run).
  var pages = sweetsNotionPages_(key);
  var updated = [], created = [], skipped = [];

  // Discontinued products: archive their Notion page so they leave the dashboard.
  SWEETS_REMOVED.forEach(function (n) {
    var pg = pages[n];
    if (!pg) return;
    var ar = sweetsNotion_('patch', 'pages/' + pg.id, key, { archived: true });
    log.push(ar.object === 'error' ? '[Sweets] archive ' + n + ' failed: ' + ar.message : '[Sweets] archived Notion page: ' + n);
    if (ar.object !== 'error') csDeleteCosting_({ notion_page_id: pg.id });   // Supabase copy (CostingsStore.js)
    delete pages[n];
  });

  data.rows.forEach(function (r) {
    var page = pages[r.name.toUpperCase()];
    var props = { 'Category': { select: { name: r.category } } };
    if (r.sell !== null) props['Sell Price'] = { number: Math.round(r.sell * 100) / 100 };
    if (r.cost !== null) props['Cost'] = { number: Math.round(r.cost * 100) / 100 };
    if (r.gp !== null)   props['Profit %'] = { number: Math.round(r.gp * 10) / 10 };

    if (!page) {
      props['Name'] = { title: [{ text: { content: r.name } }] };
      var res = sweetsNotion_('post', 'pages', key, { parent: { database_id: SWEETS_DB_ID }, properties: props });
      (res.object === 'error') ? skipped.push(r.name + ': ' + res.message) : created.push(r.name);
      if (res.object !== 'error') csUpsertCostings_([{ name: r.name, notion_page_id: res.id, category: r.category,
        sell_price: csR2_(r.sell), cost: csR2_(r.cost), profit_pct: csR1_(r.gp) }]);
      Utilities.sleep(300);
      return;
    }

    var sameCat  = page.category === r.category;
    var sameSell = r.sell === null || (page.sell !== null && Math.abs(page.sell - r.sell) < 0.005);
    var sameCost = r.cost === null || (page.cost !== null && Math.abs(page.cost - r.cost) < 0.005);
    var samePct  = r.gp === null   || (page.pct  !== null && Math.abs(page.pct - r.gp) < 0.05);
    if (sameCat && sameSell && sameCost && samePct) return;
    if (!samePct && page.pct !== null) {
      props['Prev Profit %']  = { number: Math.round(page.pct * 10) / 10 };
      props['Profit Changed'] = { date: { start: new Date().toISOString() } };
    }
    var up = sweetsNotion_('patch', 'pages/' + page.id, key, { properties: props });
    if (up.object === 'error') skipped.push(r.name + ': ' + up.message);
    else {
      updated.push(r.name + (r.gp !== null ? ' ' + r.gp.toFixed(1) + '%' : ' (uncosted)'));
      // Supabase copy (CostingsStore.js) — only the fields this run wrote to Notion.
      var m = { notion_page_id: page.id, category: r.category };
      if (r.sell !== null) m.sell_price = csR2_(r.sell);
      if (r.cost !== null) m.cost = csR2_(r.cost);
      if (r.gp !== null)   m.profit_pct = csR1_(r.gp);
      if (props['Prev Profit %']) { m.prev_profit_pct = props['Prev Profit %'].number; m.profit_changed = props['Profit Changed'].date.start; }
      csUpsertCostings_([m]);
    }
    Utilities.sleep(300);
  });

  var summary = ['Other sync: ' + new Date().toLocaleString('en-AU'),
    'UPDATED (' + updated.length + '): ' + (updated.join(', ') || 'none'),
    'CREATED (' + created.length + '): ' + (created.join(', ') || 'none'),
    'ERRORS (' + skipped.length + '): ' + (skipped.join('; ') || 'none')].concat(log).join('\n');
  Logger.log(summary);
  return summary;
}

function sweetsNotionPages_(key) {
  var out = {}, cursor = null;
  do {
    // This tab's categories, plus Food (bought-in pages first made there, e.g. Orange Juice, move across).
    var body = { page_size: 100, filter: { or: SWEETS_OTHER_CATEGORIES.concat(['Food']).map(function (c) {
      return { property: 'Category', select: { equals: c } };
    }) } };
    if (cursor) body.start_cursor = cursor;
    var d = sweetsNotion_('post', 'databases/' + SWEETS_DB_ID + '/query', key, body);
    if (d.object === 'error') throw new Error('Notion query error: ' + d.message);
    (d.results || []).forEach(function (p) {
      var t = p.properties.Name && p.properties.Name.title && p.properties.Name.title[0];
      if (!t) return;
      var num = function (k) { return p.properties[k] && p.properties[k].number != null ? p.properties[k].number : null; };
      out[t.plain_text.toUpperCase().trim()] = {
        id: p.id, category: p.properties.Category && p.properties.Category.select ? p.properties.Category.select.name : '',
        sell: num('Sell Price'), cost: num('Cost'), pct: num('Profit %'),
      };
    });
    cursor = d.has_more ? d.next_cursor : null;
  } while (cursor);
  return out;
}

function sweetsNotion_(method, path, key, body) {
  var res = UrlFetchApp.fetch('https://api.notion.com/v1/' + path, {
    method: method, muteHttpExceptions: true,
    headers: { 'Authorization': 'Bearer ' + key, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
    payload: body ? JSON.stringify(body) : undefined,
  });
  return JSON.parse(res.getContentText());
}
