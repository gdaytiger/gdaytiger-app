/**
 * G'DAY TIGER — Master Supplier Invoice Scanner
 * Merged from ScanInvoicesFromDrive.gs + ScanAdditionalSuppliers.gs
 *
 * Scans supplier invoices (Drive PDFs + Gmail attachments) hourly and
 * auto-updates ingredient prices in FOOD COSTINGS and COFFEE COSTINGS sheets.
 *
 * ENTRY POINTS:
 *   scanAllSuppliers()          — master scan (Food + Coffee), called by hourly trigger
 *   scanFoodSuppliers()         — Food sheet only (manual/debug)
 *   scanCoffeeSuppliers()       — Coffee sheet only (manual/debug)
 *   resetScanHistory()          — force re-scan of last 60 days on next run
 *
 * SETUP (run once):
 *   createScanTrigger()         — sets up hourly trigger
 *   addCandiedBakeryPriceRows() — adds Choc Marshmallow, Brownie, Candied Pie rows to FOOD sheet
 *
 * DIAGNOSTICS:
 *   debugSheetLabels()          — print all label cells in both sheets
 *   printAbicorInvoiceText()    — dump latest Abicor email PDF text for format check
 *
 * FOOD SUPPLIERS:
 *   ✅ 5Ways           Drive TAX INVOICE PDFs             — meats, cheese, veg, sauces, pantry (~20 items)
 *   ✅ Sciclunas       Drive Fresho PDFs       — vegetables, eggs (14 items)
 *   ✅ Uncle's         Drive Ordermentum PDFs             — beef pastrami
 *   ✅ Woolworths      Drive eReceipt PDFs                — parmesan block /kg
 *   ✅ Dench Bakers    Drive Tax Invoice PDFs             — sourdough, ciabatta
 *   ✅ Noisette        Drive Invoice PDFs                 — croissant /unit
 *   ✅ Product Dist.   Drive PDFs                         — McClure's pickles 19L
 *   ✅ Candied Bakery  Drive PDFs                         — ciabatta, choc marshmallow, candied pie
 *   ✅ PFD Foods       Gmail Sales Orders                 — chicken /kg, sauerkraut
 *   ✅ Trio Supplies    Gmail Tax Invoice PDFs             — napkins /2000, trays /150 (formerly Abicor)
 *
 * COFFEE SUPPLIERS:
 *   ✅ Seven Seeds     Drive Invoice PDFs                 — GG 1KG, Chai /6L, F.Bomb 1KG, Decaf 1KG
 *   ✅ Mörk Chocolate  Drive invoice_pdf PDFs             — JNR Dark 1KG
 *   ✅ Matsu Tea       Drive invoice_pdf PDFs             — Matcha 500G
 *   ✅ Redi Milk       Drive Weekly Invoice    — all milks (also cross-writes FOOD R12)
 *   ✅ 5Ways           Drive TAX INVOICE PDFs             — Bundaberg Sugar
 *   ✅ Planetware     Drive Sales Order PDFs             — 6oz cup, 12oz cup, 8oz lid
 *
 * REQUIRES: Advanced Drive API enabled (Extensions → Services → Drive API)
 */

// ─── CONFIG ───────────────────────────────────────────────────────────────────

const SS_FOOD   = '1nZvWNFaQTrJAt-ilYihZjYZKBzHd6x3qIrjFhdNQqAU';
const SS_COFFEE = '1M5VwhnaOjL29rUh3LC4JmL_4oriqIviMvUs7vd-2NTI';
const SHEET_FOOD   = 'FOOD';
const SHEET_COFFEE = 'COFFEE';

// Drive folder IDs (confirmed Apr 2026)
const FOLDER_5WAYS       = '1nD4Mp3Un5Ixai9nP1-t3UuiRUeNQ67D4';
const FOLDER_SCICLUNAS   = '1T_Myj10iIeVf6sVI79rz10Zwm4BpSlC6';
const FOLDER_UNCLES      = '1-7Zgxo6rVDxcCZV0L6g0kF0d_pLoFULS';
const FOLDER_WOOLWORTHS  = '1uy3U9JoIhHsl2Rjp_XBn8qS4Bj06yl-V';
const FOLDER_DENCH       = '1Kes-5QAHFTHZi_dL__BcasZbVWKvSOcX';
const FOLDER_SEVEN_SEEDS = '1vUmERqIJC09Roy1GaymUbP0xuPmui0Ok';
const FOLDER_MORK        = '1X3a_XUm78VqIhBpDRFetlkqvUOw4rjtP';
const FOLDER_MATSU       = '15izmuVhg3d5M_vEQcPsSjGuACLpObS47';
const FOLDER_REDI_MILK   = '1SsSkjeVWdt64Mhau9m0dSJ-SnFOuaJcv';
const FOLDER_PLANETWARE  = '10tCI4rVKUK-2_zRAFifqNSROvdjyLSPT';

// Newer suppliers use folder names inside "Supplier Invoices" parent
const DRIVE_ROOT_FOLDER  = 'Supplier Invoices';

// Gmail senders
const GMAIL_PFD    = 'PFDPortal@pfdfoods.com.au';
const GMAIL_ABICOR = 'triosuppliesaustralia.com.au';  // whole domain: invoices come from sales@ and michael@
// Since ~Jun 2026 Trio's tax invoice arrives as "Your order has shipped" (PDF "Shipment-S…"),
// not "Invoice from Trio" — search both.
const ABICOR_SUBJECTS = '{subject:"Invoice from Trio" subject:"order has shipped"}';
const GMAIL_WFPLASTIC = 'sales@wfplastic.com.au';  // printed greaseproof (FOOD P5), ~yearly custom reprint
const GMAIL_FAIRE  = 'updates@info.faire.com';  // Faire wholesale order confirmations ("Thanks for your order!")  // formerly sales@abicorsouthern.com.au

// Scan windows
const FALLBACK_DAYS = 60;  // used when no scan history exists
const ABICOR_DAYS   = 14;  // Abicor: broader window (less frequent invoices)

// ─── DEFENSIVE LAYER: CELL METADATA ───────────────────────────────────────────
// For each tracked cell:
//   min/max     — sanity range. Captured prices outside this window are
//                 logged as a guard warning and NOT written to the sheet.
//                 Keeps bad parser output from silently corrupting recipes.
//   refreshDays — how often we expect this cell to be touched by an invoice.
//                 checkPriceDrift() flags cells that have been silent for longer
//                 (typical cause: supplier renamed the SKU; parser stopped matching).
//   label       — human-friendly description used in log lines.

const COFFEE_CELL_META = {
  B5:  { min: 25,  max: 60,  refreshDays: 14, label: 'GG Espresso /kg' },
  B6:  { min: 35,  max: 100, refreshDays: 45, label: 'JNR Dark Chocolate /1kg' },
  B7:  { min: 15,  max: 40,  refreshDays: 21, label: 'Chai /L' },
  B8:  { min: 30,  max: 60,  refreshDays: 21, label: 'F.Bomb /kg' },
  B9:  { min: 35,  max: 90,  refreshDays: 21, label: 'Decaf /kg' },
  B10: { min: 70,  max: 150, refreshDays: 60, label: 'Matcha /500g' },
  D5:  { min: 3,   max: 6,   refreshDays: 14, label: 'Sungold Jersey 2LT' },
  D6:  { min: 3,   max: 6,   refreshDays: 14, label: 'Sungold Lowfat 2LT' },
  D7:  { min: 15,  max: 30,  refreshDays: 21, label: 'Happy Soy /1L' },
  D8:  { min: 28,  max: 45,  refreshDays: 21, label: 'Alt.Dairy.Co Oat /carton' },
  D9:  { min: 28,  max: 45,  refreshDays: 21, label: 'Alt.Dairy.Co Almond /carton' },
  D10: { min: 15,  max: 35,  refreshDays: 14, label: 'DVDL Thick Cream 3LT (capture)' },
  F5:  { min: 25,  max: 50,  refreshDays: 30, label: 'Bundaberg Raw Sugar /15KG' },
  F6:  { min: 15,  max: 30,  refreshDays: 75, label: 'Honey Pure Blend 90/10 /3kg tub (FHON3, mirrors FOOD R14)' },
  // pack — expected units per carton. Sheet prices are stored per this pack
  //        size; the Planetware parser normalises any other pack back to it
  //        and flags the change (see trackPackChange_).
  H5:  { min: 60,  max: 120, refreshDays: 90, label: 'Cup 6oz /1000',  pack: 1000 },
  H6:  { min: 70,  max: 140, refreshDays: 90, label: 'Cup 12oz /1000', pack: 1000 },
  H7:  { min: 50,  max: 100, refreshDays: 90, label: 'Hot Lid /1000',  pack: 1000 },
  H8:  { min: 90,  max: 180, refreshDays: 60, label: 'Detpak 16oz cup /1000', pack: 1000 },
  H9:  { min: 40,  max: 80,  refreshDays: 60, label: 'Sipper Lid /1000' },
  H10: { min: 80,  max: 150, refreshDays: 60, label: 'Paper Straw /2500', manual: true }, // Trio, bought too rarely to track on a window — still auto-captures when invoiced
};

const FOOD_CELL_META = {
  R12: { min: 3,  max: 6,   refreshDays: 14, label: 'Sungold FC 2LT (cross-write)' },
  N12: { min: 15, max: 35,  refreshDays: 14, label: 'DVDL Thick Cream 3LT (cross-write)' },
  R15: { min: 30, max: 80,  refreshDays: 60, label: 'Pinenuts /1kg', manual: true },
  R17: { min: 60, max: 100, refreshDays: 30, label: 'Fryer Oil Cottonseed /20L' }, // ~2 tins/month
  P5:  { min: 900, max: 2200, refreshDays: 450, label: 'Greaseproof printed /20,000 (WF Plastic, landed ex GST)' }, // ~yearly reprint
  H10: { min: 1,  max: 8,   refreshDays: 21, label: 'Fennel /each' },  // a whole-box price (~$50) must never land here
  H19: { min: 0.3, max: 4,  refreshDays: 30, label: 'Cucumber /each' },
  J8:  { min: 6,  max: 15,  refreshDays: 90, label: 'Fermented Chilli 150g (Faire — The Broth Sisters)' }, // bulk-ordered (~36 jars), so long refresh window // never appears on a scanned invoice — maintained by hand in FOOD COSTINGS
  // Add ranges for other Food sheet cells incrementally as needed.
};

// ─── PRICE TABLE MAPPINGS ─────────────────────────────────────────────────────
// Used by complex parsers (5Ways, Sciclunas, etc.) with updateIfChanged().
// cell = exact cell address in the FOOD or COFFEE sheet.

const FIVEWAYS_MAP = [
  { match: ['MPR4', 'BREAD ROLL POTATO', 'MARTINS'],       cell: 'B7',  convert: p => p,              note: 'Martins Potato Bun 5×12 /box' },
  { match: ['PPCOH', 'PROSCIUTTO COTTO'],                   cell: 'D5',  convert: p => p,              note: 'Prosciutto Cotto /kg' },
  { match: ['PHSS', 'SALAMI SOPRESSATA'],                   cell: 'D7',  convert: p => p,              note: 'Salami Sopressata /kg' },
  { match: ['SMT', 'SOMARE', 'TUNA', 'ALBACORE'],          cell: 'D8',  convert: p => p,              note: 'Tuna 425g tin /unit' },
  { match: ['KFF', 'KAISER FLEISCH', 'G/F KAISER FLEISCH'], cell: 'D10', convert: p => p,              note: 'G/F Kaiser Fleisch Smoked Pork /kg (avg 2kg)' },
  { match: ['FCM', 'CHEESE MOZZ BLOCK FLORIDIA'],           cell: 'F5',  convert: p => r2(p / 15),     note: 'Mozz Floridia /kg (CTN ÷ 15 kg)' },
  { match: ['MSCS', 'CHEESE SLICE SWISS MAINLAND'],         cell: 'F6',  convert: p => p,              note: 'Mainland Swiss /1 kg pack' },
  { match: ['MTI', 'TALEGGIO'],                             cell: 'F7',  convert: p => p,              note: 'Taleggio /kg' },
  { match: ['RDAB', 'ABCS', 'CHEESE HI MELT U.S.A BURGER', 'CHEESE YELLOW PROCESS AMERICAN'], cell: 'F8', convert: p => r2(p / 2.27), note: 'Hi Melt American Burger /kg (RDAB, ÷ 2.27 kg; ABCS legacy)' },
  { match: ['SGGP', 'CHEESE GRANA GRATED', 'SORESI GRANA'],cell: 'F9',  convert: p => p,              note: 'Parmesan Grated Soresi /kg' },
  { match: ['MFDM', 'MUSTARD DIJON'],                       cell: 'J5',  convert: p => p,              note: 'Dijon Mustard 2.5kg jar' },
  { match: ['HRD', 'HELLMANS', 'HELLMANN', 'MAYO REAL'],   cell: 'J6',  convert: p => p,              note: 'Hellmans Real Mayo 20kg' },
  { match: ['HTK', 'HEINZ KETCHUP', 'HEINZ TOMATO', 'KETCHUP HEINZ'], cell: 'J7', convert: p => p,           note: 'Heinz Ketchup 4LT' },
  { match: ['WSB', 'BUTTER SALTED ORIG WESTERN STA'],       cell: 'N5',  convert: p => p,              note: 'Western Star Butter /1.5 kg block' },
  { match: ['BCPO4', 'BON CHEF', 'POMACE OLIVE OIL'],       cell: 'N6',  convert: p => p,              note: 'Bon Chef Pomace Olive Oil 4LT' },
  { match: ['PEPPER BLACK', 'PEPPER GROUND', 'BLACK PEPPER'],cell: 'N8', convert: p => p,             note: 'Pepper 1kg' },
  { match: ['ADPLF10', 'FLOUR PLAIN ALLIED'],               cell: 'R5',  convert: p => p,              note: 'Plain Flour Allied /12.5 kg bag' },
  { match: ['AMSRF12.5', 'FLOUR S/RAISING', 'FLOUR SELF RAISING'], cell: 'R6',  convert: p => p,              note: 'Self Raising Flour Allied /12.5 kg bag' },
  { match: ['LVO', 'VEGETABLE OIL GEPPINO', 'GEPPINO'],    cell: 'R11', convert: p => p,              note: 'Vegetable Oil Geppino 20LT' },
  { match: ['BCSI5', 'SUGAR CASTER BUNDABERG'],             cell: 'R7',  convert: p => p,              note: 'Bundaberg Caster Sugar /15kg bag' },
  // R8 is BROWN sugar (BSB15). Raw sugar (BRS15) has its own row, R16 — they were
  // previously crossed, so R8 showed the raw-sugar price.
  { match: ['BSB15', 'SUGAR BROWN BUNDABERG'],               cell: 'R8',  convert: p => p,              note: 'Bundaberg Brown Sugar /15kg bag' },
  { match: ['BRS15', 'SUGAR RAW BUNDABERG', 'RAW BUNDABERG'],cell: 'R16', convert: p => p,             note: 'Bundaberg Raw Sugar /15kg bag' },
  // 5Ways sells 10KG bags (PCS); the sheet row is costed per 25KG → ×2.5.
  { match: ['PCS'],                                          cell: 'N7',  convert: p => r2(p * 2.5),    note: 'Sea Salt Super Fine (10kg bag → per 25kg)' },
  { match: ['WV4', 'VINEGAR WHITE EDLYN'],                   cell: 'N10', convert: p => p,              note: 'White Vinegar Edlyn 4LT' },
  { match: ['BICS500', 'BI-CARB SODA', 'BICARB SODA'],     cell: 'R9',  convert: p => p,              note: 'Bi-Carb Soda /500g pkt' },
  { match: ['CPG', 'CINNAMON POWDER', 'CINNAMON GROUND'],   cell: 'R10', convert: p => p,              note: 'Cinnamon Powder Ground /500g bag' },
  { match: ['NJPB', 'BREADCRUMBS JAPANESE PANKO', 'PANKO'],cell: 'R13', convert: p => p,              note: 'Japanese Panko Breadcrumbs /10kg bag' },
  { match: ['FHON3', 'HONEY PURE BLEND', 'HONEY BLEND'],   cell: 'R14', convert: p => p,              note: 'Honey Pure Blend 100% /3kg tub' },
  { match: ['TPMU1', 'NUTS PINENUT', 'PINENUT KERNAL'],    cell: 'R15', convert: p => p,              note: 'Pinenuts Kernel Medium /1kg bag' },
  // Fryer oil (schnitzels). SCO = Cottonseed Mediterranei 20LT tin (usual); OCO20 =
  // Cottonseed Odessa 20LT drum (sub when SCO is short, same price band). 5Ways
  // matches on item-code substring — 'SCO' is unique across all 2026 codes.
  { match: ['SCO', 'OCO20'],                                cell: 'R17', convert: p => p,              note: 'Fryer Oil Cottonseed /20L tin' },
];

// Per-each items that Sciclunas sometimes sells by the box: "Box (20)" → price ÷ 20.
// Only a bare count in brackets counts — "Box (4kg)"/"Tray (5kg)" are left alone.
function perEachFromBox_(p, unit) {
  const m = String(unit || '').match(/\((\d+)\)/);
  return m && parseInt(m[1], 10) > 1 ? r2(p / parseInt(m[1], 10)) : p;
}

const SCICLUNAS_MAP = [
  { match: ['Tomatoes', 'Tomato'],                 cell: 'H5',
    convert: (p, unit) => { const m = unit.match(/\((\d+)kg\)/i); return m ? r2(p / parseFloat(m[1])) : p; },
    note: 'Tomatoes /kg (Tray ÷ kg weight)' },
  { match: ['Mushrooms'],                          cell: 'H8',  convert: p => p, note: 'Mushrooms /box (4 kg)' },
  { match: ['Red Onion', 'Onion Red'],             cell: 'H9',  convert: p => p, note: 'Red Onion /kg' },
  // Sold Each OR "Box (20)" — a box price is divided by the count in brackets.
  { match: ['Fennel'],                             cell: 'H10', convert: perEachFromBox_, note: 'Fennel /each' },
  { match: ['Chillies - Long Red', 'Long Red Chill'], cell: 'H11', convert: p => p, note: 'Red Chilli /kg' },
  { match: ['Chillies - Jalapeno', 'Jalapeno', 'Jalapeño'], cell: 'H12', convert: p => p, note: 'Jalapeno /kg' },
  { match: ['Parsley'],                            cell: 'H13', convert: p => p, note: 'Parsley /bunch' },
  { match: ['Dill'],                               cell: 'H14', convert: p => p, note: 'Dill /bunch' },
  { match: ['Banana', 'Bananas'],                  cell: 'H15', convert: p => p, note: 'Bananas Cooking /box' },
  { match: ['Eggplant'],                           cell: 'H16', convert: p => p, note: 'Eggplant /box (7 kg)' },
  { match: ['Lemon', 'Lemons'],                    cell: 'H17', convert: p => p, note: 'Lemons /kg' },
  { match: ['Carrot', 'Carrots'],                  cell: 'H18', convert: p => p, note: 'Carrots /kg' },
  { match: ['Cucumber'],                           cell: 'H19', convert: perEachFromBox_, note: 'Cucumber /each' },
  { match: ['Basil'],                              cell: 'H21', convert: p => p, note: 'Basil /bunch' },
  { match: ['Crushed Garlic', 'Garlic - Crushed', 'Garlic'], cell: 'H22', convert: p => p, note: 'Crushed Garlic /kg' },
  { match: ['Eggs', 'Egg Free Range'],             cell: 'N9',  convert: p => p, note: 'Eggs /box (15 doz)' },
];

// Sciclunas lines we deliberately DON'T track — irregular soup veg, not standing
// menu ingredients. Matched (case-insensitive substring) before recording an
// unmapped SKU, so they never raise a "NEW SKU" badge. Extend as soups rotate.
const SCICLUNAS_IGNORE = ['Potato', 'Onions - Brown', 'Brown Onion', 'Leek', 'Kale', 'Celery'];

const UNCLES_MAP = [
  { match: ['Pastrami', 'New York Pastrami'], cell: 'D6', convert: p => p, note: 'Uncles Beef Pastrami /kg' },
];

const WOOLWORTHS_MAP = [
  { match: ['Parmesan', 'Grana Padano', 'Parmigiano'], cell: 'F10',
    convertWithDesc: (price, desc) => {
      const m = (desc || '').match(/(\d+)\s*(?:gms?|g)\b/i);
      return m ? r2(price / parseInt(m[1]) * 1000) : null;
    }, note: 'Parmesan Block /kg (eReceipt pack price ÷ weight)' },
];

const DENCH_MAP = [
  { match: ['BHW1600', 'HOUSE WHITE', 'BHW1600TK'], cell: 'B5', note: 'Dench House White 1600 Thick /loaf' },
  { match: ['CIABATTA', 'CANDIED'],                 cell: 'B6', note: 'Dench Candied Ciabatta /unit' },
  { match: ['CROISSANT', 'NOISETTE', 'CRSS'],       cell: 'B8', note: 'Dench Noisette Croissant /unit' },
];

const ABICOR_MAP = [
  { match: ['2LW1/8', '2LWGT', 'CAPRICE', 'LUNCH WHITE', 'DURO 2PLY', 'NAPKIN'],
    cell: 'P8', convert: p => p, note: 'Trio Supplies Napkins /2000' },
  { match: ['TRAY', 'WHITE TRAY', 'BROWN TRAY', '#2 TRAY', 'WHITE/BROWN', 'BT2'],
    // BT2 is now invoiced as a box of 900 (~$43); the cell is per 150 → ÷6. A per-150 price (<$20) is kept as is.
    cell: 'P9', convert: p => p > 20 ? Math.round(p / 6 * 100) / 100 : p, note: 'Trio Supplies #2 White/Brown Tray /150' },
];

// COFFEE sheet items from Trio Supplies invoices
const ABICOR_COFFEE_MAP = [
  { match: ['PSJWHITE', 'PAPER STRAW JUMBO', 'PAPER STRAW'],
    cell: 'H10', convert: p => p, note: 'Trio Supplies Paper Straw Jumbo White /2500' },
  { match: ['SFL98PET', 'STRAW FREE LID', 'SIPPER LID', 'PET STRAW FREE'],
    cell: 'H9', convert: p => p, note: 'Trio Supplies PET Straw-Free / Sipper Lid 98mm /1000' },
];

const PFD_MAP = [
  { match: ['CHICKEN BREAST', 'CHICKEN BRS', 'BREAST FILLET', 'CHICKEN IQF', 'CHICKEN'],
    cell: 'D9', convert: p => p, note: 'PFD Chicken /kg' },
  { match: ['SAUERKRAUT', 'SAUER KRAUT'],
    cell: 'H6', convert: p => p, note: 'PFD Sauerkraut /unit' },
];

// Faire — order-confirmation emails list "<Product> $<line total ex-GST> Qty: <n>".
// Unit price = line total ÷ qty (ex-GST; Faire adds GST separately as "Tax").
const FAIRE_MAP = [
  { match: ['FERMENTED CHILLI'], cell: 'J8', note: 'Fermented Chilli 150g (The Broth Sisters via Faire)' },
];

const FIVEWAYS_COFFEE_MAP = [
  { match: ['BRS15'], cell: 'F5', convert: p => p, note: 'Bundaberg Raw Sugar 15KG /bag' },
  // FHON3 = Honey Pure Blend 90/10 3kg tub. From 27 Nov 2026 this is the ONLY
  // honey (matcha + kitchen) — B-Honey Squeeze BHS750 was dropped. COFFEE F6
  // mirrors FOOD R14 so the 24 matcha recipes keep their =F6 refs. Unit Price is
  // per tub ($19.50); the F6 guard (15–30) rejects carton/OCR mis-reads.
  { match: ['FHON3'], cell: 'F6', convert: p => p, note: 'Honey Pure Blend 90/10 3KG /tub (mirror of FOOD R14)' },
  // DGTCC = G'Day Tiger branded clear 16oz cup (Detpak), CTN of 1000. Unit Price
  // column is ex-GST per carton ($122.25 Nov 2026) — sheet stores per 1000.
  { match: ['DGTCC'], cell: 'H8', convert: p => p, note: "G'Day Tiger 16oz Detpak cup /1000" },
];

// ─── DYNAMIC SCANNER MAP (custom ingredients added via the Supplier Prices "+" widget) ─
// The widget (AddIngredient.js → addCustomIngredient_) can register a new match rule
// at runtime by appending a row to the "ScannerMap" tab in the FOOD sheet — no code
// deploy needed for it to start auto-updating. Static *_MAP arrays above are never
// mutated; these rows are merged in ON TOP of them, per-supplier, at scan time.
// Tab columns: Type (food/coffee) | Supplier | Match | Cell | Note | Added
//
// LIMITATION: only works for suppliers this scanner already ingests (5Ways, Sciclunas,
// Uncle's, Woolworths, Dench, PFD Foods, Trio Supplies) — the Supplier field typed into
// the widget must match one of those names. It also only covers suppliers whose parser
// matches on a simple description or item-code keyword; the bespoke Coffee parsers
// (Seven Seeds, Mörk, Matsu, Redi Milk, Planetware) aren't wired to this yet.
const SCANNER_MAP_TAB = 'ScannerMap';

function loadScannerMapRows_() {
  if (loadScannerMapRows_._rows) return loadScannerMapRows_._rows;
  const rows = [];
  try {
    const sheet = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SCANNER_MAP_TAB);
    if (sheet) {
      const data = sheet.getDataRange().getValues();
      for (let r = 1; r < data.length; r++) {
        const type     = (String(data[r][0] || 'food').trim().toLowerCase()) || 'food';
        const supplier = String(data[r][1] || '').trim();
        const match    = String(data[r][2] || '').trim();
        const cell     = String(data[r][3] || '').trim();
        const note     = String(data[r][4] || '').trim();
        // F = added-at date. G = price factor (invoice price × factor → cell, for a
        // different pack size; blank = 1). H = 'replace' when the row swaps a new SKU
        // in for an existing ingredient (Supplier Prices → NEW SKU → Replace).
        const factor   = Number(data[r][6]) > 0 ? Number(data[r][6]) : 1;
        const mode     = String(data[r][7] || '').trim().toLowerCase() === 'replace' ? 'replace' : 'add';
        if (!supplier || !match || !cell) continue;
        rows.push({ type, supplier, match, cell, factor, mode, note: note || (supplier + ' (custom, via widget)') });
      }
    }
  } catch (e) { Logger.log('loadScannerMapRows_ error: ' + e.message); }
  loadScannerMapRows_._rows = rows;
  return rows;
}

// Returns entries shaped like a static MAP row so they can be .concat()-ed straight
// onto FIVEWAYS_MAP / SCICLUNAS_MAP / etc. before the matching loop runs.
function scannerMapEntriesFor_(supplierName, type) {
  const t = (type || 'food').toLowerCase();
  return loadScannerMapRows_()
    .filter(r => r.type === t && r.supplier.toLowerCase() === supplierName.toLowerCase())
    .map(r => ({ match: [r.match], cell: r.cell, convert: p => Math.round(p * r.factor * 100) / 100, note: r.note, mode: r.mode }));
}

// Static map + widget rows. 'replace' rows go FIRST so the new SKU wins its cell
// (the scanners take the first match per cell) even if the old SKU is on the same
// invoice; 'add' rows go after the static map as before.
function withScannerMap_(staticMap, supplierName, type) {
  const extra = scannerMapEntriesFor_(supplierName, type);
  return extra.filter(e => e.mode === 'replace').concat(staticMap, extra.filter(e => e.mode !== 'replace'));
}

// ─── NEWER SUPPLIERS (Drive, label-search via updateSheetPrice_) ──────────────
// These use folder names under DRIVE_ROOT_FOLDER rather than hardcoded folder IDs.
// updateSheetPrice_ searches both sheets by label text — no cell address needed.
//
// ⚠ BROWNIE SLAB: confirm whether Candied Bakery invoices per piece or per box
//   before activating. If per box of N, use: p => p / N
//   Uncomment and add sheetSearch once price row exists in FOOD sheet.

const SIMPLE_DRIVE_SUPPLIERS = [

  // ── Noisette ──────────────────────────────────────────────────────────────
  {
    name: 'Noisette', filter: /Invoice/i,
    items: [{
      label: 'Noisette Croissant (unit)', sheetSearch: 'NOISETTE CROISSANT',
      extract: text => { const m = text.match(/\d+\s+Croissant[\s\S]*?(\d+\.\d{2})/i); return m ? parseFloat(m[1]) : null; }
    }]
  },

  // ── Product Distribution ──────────────────────────────────────────────────
  {
    name: 'Product Distribution', filter: /.*/,
    items: [{
      label: "McClure's Pickles (19L)", sheetSearch: 'MCLURES',
      extract: text => { const m = text.match(/McClure[^\d\n]*[\d.]+\s+([\d.]+)\s+\d+%/i); return m ? parseFloat(m[1]) : null; }
    }]
  },

  // ── Candied Bakery ────────────────────────────────────────────────────────
  // Format: "{description} {qty.00} {unitPrice} {total.00}" — 3 decimals per line
  {
    name: 'Candied Bakery', filter: /INV-|Invoice/i,
    items: [
      {
        label: 'Candied Bakery Ciabatta Roll', sheetSearch: 'CIABATTA',
        extract: text => threeDecimalMiddle_(text, /Ciabatta roll/i)
      },
      {
        label: 'Candied Bakery Choc Marshmallow Cookie', sheetSearch: 'CHOC MARSHMALLOW',
        extract: text => threeDecimalMiddle_(text, /Choc Marshmallow/i)
      },
      // ⚠ Brownie Slab: confirm invoice pricing unit first (per piece vs per box)
      // { label: 'Candied Bakery Brownie Slab (per piece)', sheetSearch: 'BROWNIE',
      //   extract: text => threeDecimalMiddle_(text, /Brownie SLAB/i) },
      {
        label: 'Candied Bakery Candied Pie', sheetSearch: 'CANDIED PIE',
        extract: text => threeDecimalMiddle_(text, /Candied Pie/i)
      },
    ]
  },
];

// ─── MASTER ENTRY POINT ───────────────────────────────────────────────────────

// Time budget: Apps Script kills a run at 30 min (6 on some accounts) and the scan
// only prints its log at the end. So: section headers + slow PDFs are logged live,
// and once SCAN_BUDGET_MS is spent the remaining PDFs are skipped. A run that hit
// the budget does NOT advance the cutoff, so skipped invoices are read next run.
var SCAN_T0 = 0, SCAN_OVER = false;
var SCAN_BUDGET_MS = 22 * 60 * 1000;
function scanElapsed_() { return SCAN_T0 ? Math.round((Date.now() - SCAN_T0) / 1000) : 0; }
function scanOverBudget_() {
  if (!SCAN_T0 || Date.now() - SCAN_T0 < SCAN_BUDGET_MS) return false;
  if (!SCAN_OVER) Logger.log('⏱ ' + scanElapsed_() + 's — time budget spent, skipping the remaining PDFs (they will be read next run)');
  SCAN_OVER = true;
  return true;
}
// Echo supplier section headers ("--- X ---") to the execution log as they happen.
function scanLiveLog_(log) {
  log.push = function () {
    for (var i = 0; i < arguments.length; i++) {
      var line = String(arguments[i]);
      if (/^\s*---/.test(line)) Logger.log('[' + scanElapsed_() + 's] ' + line.trim());
    }
    return Array.prototype.push.apply(this, arguments);
  };
  return log;
}

function scanAllSuppliers() {
  Logger.log("=== G'Day Tiger — Supplier Price Scan ===");
  Logger.log(new Date().toLocaleString('en-AU'));
  SCAN_T0 = Date.now(); SCAN_OVER = false;

  const cutoff = getLastScanTime();  // capture before food scan advances it
  Logger.log("Reading invoices added since " + cutoff.toLocaleString("en-AU"));
  let total = 0;
  total += scanFoodSuppliers(cutoff);
  total += scanCoffeeSuppliers(cutoff);
  // Sweets (bought-in) — tracks its own seen-invoice list, independent of cutoff.
  try { const swLog = []; total += scanSweetsInvoices_(swLog); Logger.log('\n--- SWEETS ---\n' + swLog.join('\n')); }
  catch (e) { Logger.log('Sweets scan error: ' + e.message); }
  try { ihCheckGmail_(); } catch (e) { Logger.log('Invoice health (Gmail) error: ' + e.message); }
  if (SCAN_OVER) Logger.log('⚠ Ran out of time — cutoff NOT advanced, so the skipped invoices are read on the next run.');
  else setLastScanTime();
  // Refresh the Suppliers widget (drift, NEW SKUs, invoice warnings) after every scan —
  // otherwise it only updates at the Monday 7am syncDriftToNotion.
  try { syncDriftToNotion(); } catch (e) { Logger.log('Drift sync after scan failed: ' + e.message); }

  Logger.log(`\n=== Complete in ${scanElapsed_()}s. ${total} total price(s) updated. ===`);
  return total;
}

// ─── FOOD SCANNER ─────────────────────────────────────────────────────────────

function scanFoodSuppliers(cutoffOverride) {
  const cutoff = cutoffOverride || getLastScanTime();
  const sheet  = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  if (!sheet) throw new Error(`Sheet "${SHEET_FOOD}" not found in Food Costings`);

  const log = scanLiveLog_([`\n=== FOOD Scan: ${new Date().toLocaleString('en-AU')} ===`,
               `Cutoff: ${cutoff.toLocaleString('en-AU')}`, '']);
  let updates = 0;

  // Dynamic match rules from the Supplier Prices widget — merged on top of the
  // static maps below, per supplier. See "DYNAMIC SCANNER MAP" note above.
  const fiveWaysEffective   = withScannerMap_(FIVEWAYS_MAP, '5Ways', 'food');
  const sciclunasEffective  = withScannerMap_(SCICLUNAS_MAP, 'Sciclunas', 'food');
  const unclesEffective     = withScannerMap_(UNCLES_MAP, "Uncle's", 'food');
  const woolworthsEffective = withScannerMap_(WOOLWORTHS_MAP, 'Woolworths', 'food');
  const denchEffective      = withScannerMap_(DENCH_MAP, 'Dench', 'food');

  // ── 5Ways (TAX INVOICE PDFs)
  log.push('--- 5WAYS FOODSERVICE ---');
  try {
    const files = getSortedPdfs(FOLDER_5WAYS, 'TAX INVOICE', cutoff);
    log.push(`${files.length} invoice(s)`);
    files.forEach(f => {
      const text  = extractPdfText(f.getId()); if (!text) return;
      const items = parse5WaysLines(text);
      // An invoice of only $0 lines (a freebie, e.g. the XMAS HAMPER) isn't a layout change.
      if (items.length || !items.freeLines) ihNoteRead_('5Ways', f.getName(), items.length);
      else log.push('  ' + f.getName() + ': only $0 line(s) — nothing to price');
      const seen  = {};
      items.forEach(item => {
        fiveWaysEffective.forEach(map => {
          if (!seen[map.cell] && matchesAny(item.itemCode, map.match)) {
            seen[map.cell] = true;
            if (updateIfChanged(sheet, map.cell, map.convert(item.unitPrice), map.note, log)) updates++;
          }
        });
      });
      recordUnmappedItems_('5Ways', items, function (it) {
        return fiveWaysEffective.some(function (m) { return matchesAny(it.itemCode, m.match); })
            || FIVEWAYS_COFFEE_MAP.some(function (m) { return matchesAny(it.itemCode, m.match); })
            || sweetsTracksCode_('5Ways', it.itemCode);   // cold drinks on the SWEETS tab (costings → Other)
      }, log);
    });
  } catch(e) { log.push('ERROR (5Ways): ' + e.message); }

  // ── Sciclunas (Fresho PDFs — Drive then Gmail fallback)
  log.push('\n--- SCICLUNAS WHOLESALE ---');
  try {
    const files = getSortedPdfs(FOLDER_SCICLUNAS, 'FreshoInvoice', cutoff);
    log.push(`${files.length} Drive invoice(s)`);
    files.forEach(f => {
      const text  = extractPdfText(f.getId()); if (!text) return;
      const items = parseSciclunasLines(text);
      ihNoteRead_('Sciclunas', f.getName(), items.length);
      items.forEach(item => {
        const map = sciclunasEffective.find(m => matchesAny(item.description, m.match));
        if (map) { if (validateAndUpdate(sheet, map.cell, map.convert(item.unitPrice, item.unit), map.note, log, FOOD_CELL_META)) updates++; }
        else if (matchesAny(item.description, SCICLUNAS_IGNORE)) {
          log.push(`  IGNORED (untracked soup veg): ${item.description}`);
        }
        else {
          log.push(`  NO MAP: ${item.description} ${item.unit} $${item.unitPrice}`);
          recordUnmappedSku_('Sciclunas', item.description, item.unitPrice);
        }
      });
    });
  } catch(e) { log.push('ERROR (Sciclunas): ' + e.message); }

  // ── Uncle's Smallgoods (Ordermentum Order Confirmations)
  log.push('\n--- UNCLES SMALLGOODS ---');
  try {
    const files = getSortedPdfs(FOLDER_UNCLES, 'Order Confirmation', cutoff);
    log.push(`${files.length} order(s)`);
    files.forEach(f => {
      const text  = extractPdfText(f.getId()); if (!text) return;
      const items = parseUnclesLines(text);
      ihNoteRead_("Uncle's", f.getName(), items.length);
      items.forEach(item => {
        const map = unclesEffective.find(m => matchesAny(item.description, m.match));
        if (map) { if (updateIfChanged(sheet, map.cell, map.convert(item.unitPrice), map.note, log)) updates++; }
      });
      recordUnmappedItems_("Uncle's", items, function (it) {
        return unclesEffective.some(function (m) { return matchesAny(it.description, m.match); });
      }, log);
    });
  } catch(e) { log.push('ERROR (Uncles): ' + e.message); }

  // ── Woolworths (eReceipts)
  log.push('\n--- WOOLWORTHS ---');
  try {
    const files = getSortedPdfs(FOLDER_WOOLWORTHS, 'eReceipt', cutoff);
    log.push(`${files.length} receipt(s)`);
    files.forEach(f => {
      const text  = extractPdfText(f.getId()); if (!text) return;
      const items = parseWoolworthsLines(text);
      ihNoteRead_('Woolworths', f.getName(), items.length);
      items.forEach(item => {
        const map = woolworthsEffective.find(m => matchesAny(item.description, m.match));
        if (!map) return;
        const price = map.convertWithDesc ? map.convertWithDesc(item.unitPrice, item.description) : map.convert(item.unitPrice);
        if (price && updateIfChanged(sheet, map.cell, price, map.note, log)) updates++;
      });
    });
  } catch(e) { log.push('ERROR (Woolworths): ' + e.message); }

  // ── Dench Bakers (Tax Invoice PDFs)
  log.push('\n--- DENCH BAKERS ---');
  try {
    const files = getSortedPdfs(FOLDER_DENCH, 'Invoice', cutoff);
    log.push(`${files.length} invoice(s)`);
    const seen = {};
    files.forEach(f => {
      const text  = extractPdfText(f.getId()); if (!text) return;
      const items = parseDenchLines(text);
      ihNoteRead_('Dench', f.getName(), items.length);
      if (!items.length) log.push('  0 lines read from ' + f.getName() + ' — text starts: ' + text.replace(/\s+/g, ' ').slice(0, 400));
      items.forEach(item => {
        denchEffective.forEach(map => {
          if (seen[map.cell]) return;
          if (matchesAny(item.itemCode.toUpperCase(), map.match) || matchesAny(item.description, map.match)) {
            seen[map.cell] = true;
            if (updateIfChanged(sheet, map.cell, item.unitPrice, map.note, log)) updates++;
          }
        });
      });
      recordUnmappedItems_('Dench', items, function (it) {
        return denchEffective.some(function (m) {
          return matchesAny((it.itemCode || '').toUpperCase(), m.match) || matchesAny(it.description, m.match);
        });
      }, log);
    });
  } catch(e) { log.push('ERROR (Dench): ' + e.message); }

  // ── Newer Drive suppliers (Noisette, Product Distribution, Candied Bakery)
  log.push('\n--- NEWER DRIVE SUPPLIERS ---');
  try {
    updates += scanSimpleDriveSuppliers_(cutoff, log);
  } catch(e) { log.push('ERROR (simple Drive suppliers): ' + e.message); }

  // ── PFD Foods (Gmail Sales Order PDFs)
  try {
    updates += scanPfdFromGmail_(cutoff, log);
  } catch(e) { log.push('ERROR (PFD): ' + e.message); }

  // ── Faire (Gmail order confirmations — The Broth Sisters etc.)
  try {
    updates += scanFaireFromGmail_(cutoff, log);
  } catch(e) { log.push('ERROR (Faire): ' + e.message); }

  // ── WF Plastic (Gmail tax invoices — printed greaseproof → P5)
  try {
    updates += scanWfPlasticFromGmail_(cutoff, log);
  } catch(e) { log.push('ERROR (WF Plastic): ' + e.message); }

  // ── Abicor (Gmail Tax Invoice PDFs)
  log.push('\n--- ABICOR / TRIO SUPPLIES ---');
  try {
    updates += scanAbicorFromGmail_(log);
  } catch(e) { log.push('ERROR (Abicor): ' + e.message); }

  Logger.log(log.join('\n'));
  return updates;
}

// ─── NEWER DRIVE SUPPLIERS (SIMPLE_DRIVE_SUPPLIERS config array) ──────────────

function scanSimpleDriveSuppliers_(cutoff, log) {
  const root = getDriveFolder_(DRIVE_ROOT_FOLDER);
  if (!root) { log.push(`Drive folder "${DRIVE_ROOT_FOLDER}" not found — skipping`); return 0; }

  let updates = 0;
  for (const supplier of SIMPLE_DRIVE_SUPPLIERS) {
    const folder = getFolderByName_(root, supplier.name);
    if (!folder) { log.push(`\n[${supplier.name}] Folder not found — skipping`); continue; }

    const pdfs = getRecentPDFs_(folder, cutoff);
    if (pdfs.length === 0) { log.push(`\n[${supplier.name}] No new PDFs since last scan`); continue; }

    log.push(`\n[${supplier.name}] ${pdfs.length} PDF(s)`);
    for (const pdf of pdfs) {
      if (!supplier.filter.test(pdf.getName())) { log.push(`  Skipped: ${pdf.getName()}`); continue; }
      const text = extractPdfText(pdf.getId()); if (!text) continue;

      for (const item of supplier.items) {
        const price = item.extract(text);
        if (!isValidPrice_(price)) { log.push(`  [${item.label}] no match in ${pdf.getName()}`); continue; }
        if (updateSheetPrice_(item.sheetSearch, price, item.label, log)) updates++;
      }
    }
  }
  return updates;
}

// ─── MANUAL RE-SCAN HELPER ────────────────────────────────────────────────────
// Forces the COFFEE scan to re-read recent invoices, even ones already processed,
// by passing a backdated cutoff (14 days). Use after a parser fix to make the
// scanner re-pull and re-write prices from invoices it has already seen.
// Does NOT touch the normal last-scan timestamp, so scheduled runs are unaffected.
// Run this from the editor's Run button, then check the COFFEE sheet (e.g. D8 oat).
function rescanThisWeek() {
  const backdated = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  return scanCoffeeSuppliers(backdated);
}

// Wider one-off backfill (35 days) — use to capture an item that only appears on
// an older invoice, e.g. honey (FHON3) which is only ordered every ~2 months. Same as
// rescanThisWeek but a longer window; does NOT touch the last-scan timestamp.
function rescanLast35Days() {
  const backdated = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000);
  return scanCoffeeSuppliers(backdated);
}

// ─── COFFEE SCANNER ───────────────────────────────────────────────────────────

function scanCoffeeSuppliers(cutoffOverride) {
  const cutoff      = cutoffOverride || getLastScanTime();
  const coffeeSheet = SpreadsheetApp.openById(SS_COFFEE).getSheetByName(SHEET_COFFEE);
  const foodSheet   = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  if (!coffeeSheet) throw new Error(`Sheet "${SHEET_COFFEE}" not found in Coffee Costings`);

  const log = scanLiveLog_([`\n=== COFFEE Scan: ${new Date().toLocaleString('en-AU')} ===`,
               `Cutoff: ${cutoff.toLocaleString('en-AU')}`, '']);
  let updates = 0;

  // ── Seven Seeds (B5 GG 3KG ÷3, B7 Chai /6L, B8 F.Bomb, B9 Decaf)
  log.push('--- SEVEN SEEDS ---');
  try {
    const files = getSortedPdfs(FOLDER_SEVEN_SEEDS, 'Invoice INV', cutoff);
    log.push(`${files.length} invoice(s)`);
    files.forEach(f => {
      const text   = extractPdfText(f.getId()); if (!text) return;
      const prices = parseSevenSeedsText(text);
      ihNoteRead_('Seven Seeds', f.getName(), Object.keys(prices).length);
      Object.keys(prices).forEach(cell => {
        if (validateAndUpdate(coffeeSheet, cell, prices[cell], 'Seven Seeds', log, COFFEE_CELL_META)) updates++;
      });
    });
  } catch(e) { log.push('ERROR (Seven Seeds): ' + e.message); }

  // ── Mörk Chocolate (B6)
  log.push('\n--- MORK CHOCOLATE ---');
  try {
    const files = getSortedPdfs(FOLDER_MORK, null, cutoff)  // any PDF: names changed to "Mork MOR…" in Oct 2026;
    log.push(`${files.length} invoice(s)`);
    files.forEach(f => {
      const text   = extractPdfText(f.getId()); if (!text) return;
      const prices = parseMorkText(text);
      ihNoteRead_('Mörk', f.getName(), Object.keys(prices).length);
      Object.keys(prices).forEach(cell => {
        if (validateAndUpdate(coffeeSheet, cell, prices[cell], 'Mork Dark Choc 1KG', log, COFFEE_CELL_META)) updates++;
      });
    });
  } catch(e) { log.push('ERROR (Mork): ' + e.message); }

  // ── Matsu Tea (B10)
  log.push('\n--- MATSU TEA ---');
  try {
    const files = getSortedPdfs(FOLDER_MATSU, 'invoice_pdf', cutoff);
    log.push(`${files.length} invoice(s)`);
    files.forEach(f => {
      const text   = extractPdfText(f.getId()); if (!text) return;
      const prices = parseMatsuText(text);
      ihNoteRead_('Matsu', f.getName(), Object.keys(prices).length);
      Object.keys(prices).forEach(cell => {
        if (validateAndUpdate(coffeeSheet, cell, prices[cell], 'Matsu Matcha 500G', log, COFFEE_CELL_META)) updates++;
      });
    });
  } catch(e) { log.push('ERROR (Matsu): ' + e.message); }

  // ── Redi Milk (D5–D9 Coffee sheet; also cross-writes FOOD R12 — Drive then Gmail fallback)
  log.push('\n--- REDI MILK ---');
  try {
    const files = getSortedPdfs(FOLDER_REDI_MILK, 'Weekly Invoice', cutoff);
    log.push(`${files.length} Drive invoice(s)`);
    files.forEach(f => {
      const text   = extractPdfText(f.getId()); if (!text) return;
      const prices = parseRediMilkText(text, log);
      ihNoteRead_('Redi Milk', f.getName(), Object.keys(prices).length);
      Object.keys(prices).forEach(cell => {
        if (validateAndUpdate(coffeeSheet, cell, prices[cell], 'Redi Milk', log, COFFEE_CELL_META)) updates++;
      });
      // Cross-write Sungold Full Cream to FOOD sheet R12
      if (prices['D5'] && foodSheet) {
        validateAndUpdate(foodSheet, 'R12', prices['D5'], 'Redi Milk Sungold Full Cream 2LT (FOOD)', log, FOOD_CELL_META);
      }
      // Cross-write DVDL Thick Cream to FOOD sheet N12 (used in food recipes; D10 is the coffee-side capture cell)
      if (prices['D10'] && foodSheet) {
        validateAndUpdate(foodSheet, 'N12', prices['D10'], 'Redi Milk DVDL Thick Cream 3LT (FOOD)', log, FOOD_CELL_META);
      }
    });
  } catch(e) { log.push('ERROR (Redi Milk): ' + e.message); }

  // ── 5Ways coffee items (F5 Bundaberg Sugar)
  log.push('\n--- 5WAYS (Coffee items) ---');
  try {
    const files = getSortedPdfs(FOLDER_5WAYS, 'TAX INVOICE', cutoff);
    log.push(`${files.length} invoice(s)`);
    const seen = {};
    files.forEach(f => {
      const text  = extractPdfText(f.getId()); if (!text) return;
      const items = parse5WaysLines(text);
      items.forEach(item => {
        FIVEWAYS_COFFEE_MAP.forEach(map => {
          // Files run oldest → newest, so let every match write — the newest invoice wins.
          if (matchesAny(item.itemCode, map.match)) {
            if (validateAndUpdate(coffeeSheet, map.cell, map.convert(item.unitPrice), map.note, log, COFFEE_CELL_META)) updates++;
          }
        });
      });
    });
  } catch(e) { log.push('ERROR (5Ways/Coffee): ' + e.message); }

  // ── Planetware (H5 Cup Small, H6 Cup Large, H7 Lid)
  log.push('\n--- PLANETWARE ---');
  try {
    const files = getSortedPdfsDeep(FOLDER_PLANETWARE, 'Sales Order', cutoff);
    log.push(`${files.length} invoice(s)`);
    files.forEach(f => {
      const text   = extractPdfText(f.getId()); if (!text) return;
      const parsed = parsePlanetwareText(text);
      ihNoteRead_('Planetware', f.getName(), Object.keys(parsed).length);
      Object.keys(parsed).forEach(cell => {
        const label = cell === 'H5' ? 'Planetware Cup 6oz /1000'
                    : cell === 'H6' ? 'Planetware Cup 12oz Slim /1000'
                    : cell === 'H7' ? 'Planetware Lid 8oz CPLA /1000'
                    : 'Planetware';
        const { price, pack } = parsed[cell];
        const expectedPack = (COFFEE_CELL_META[cell] && COFFEE_CELL_META[cell].pack) || 1000;
        // Sheet convention is price-per-expectedPack. Normalise so recipe
        // formulas (which divide by 1000) stay correct even if the carton
        // size changes — then flag the change for the TIGEROS dashboard.
        const normalised = (pack === expectedPack) ? price : r2(price / pack * expectedPack);
        trackPackChange_(coffeeSheet, cell, pack, price, normalised, label, log);
        if (validateAndUpdate(coffeeSheet, cell, normalised, label, log, COFFEE_CELL_META)) updates++;
      });
    });
  } catch(e) { log.push('ERROR (Planetware): ' + e.message); }

  Logger.log(log.join('\n'));
  return updates;
}

// ─── GMAIL SUPPLIERS ──────────────────────────────────────────────────────────

// PFD Foods — Gmail Sales Order PDFs
function scanPfdFromGmail_(cutoff, log) {
  log.push('\n--- PFD FOODS (Gmail Sales Orders) ---');
  const sheet = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  let updates = 0;

  const daysBack = Math.ceil((Date.now() - cutoff.getTime()) / 86400000);
  const query    = `from:${GMAIL_PFD} subject:"Sales Order" has:attachment newer_than:${daysBack}d`;
  let threads;
  try { threads = GmailApp.search(query, 0, 20); }
  catch(e) { log.push('ERROR searching Gmail (PFD): ' + e.message); return 0; }

  if (!threads || threads.length === 0) { log.push('No PFD Sales Order emails found'); return 0; }

  const messages = [];
  threads.forEach(t => t.getMessages().forEach(m => messages.push(m)));
  messages.sort((a, b) => b.getDate() - a.getDate());
  log.push(`${messages.length} email(s)`);

  const pfdEffective = withScannerMap_(PFD_MAP, 'PFD Foods', 'food');
  const needed = {};
  pfdEffective.forEach(m => { needed[m.cell] = true; });

  for (const msg of messages) {
    if (Object.keys(needed).length === 0) break;
    log.push(`\n${msg.getSubject()} (${msg.getDate().toLocaleDateString('en-AU')})`);

    const pdfBlob = getPdfBlob_(msg); if (!pdfBlob) { log.push('  SKIP: no PDF'); continue; }
    const text    = extractPdfTextFromBlob_(pdfBlob); if (!text) { log.push('  WARN: extraction failed'); continue; }
    const items   = parsePfdSalesOrderText_(text, log);
    ihNoteRead_('PFD Foods', msg.getSubject(), items.length);

    items.forEach(item => {
      pfdEffective.forEach(map => {
        if (!needed[map.cell]) return;
        if (!matchesAny(item.description, map.match)) return;
        const price = map.convert(item.unitPrice, item.uom);
        if (price && price > 0) {
          if (updateIfChanged(sheet, map.cell, price, map.note, log)) updates++;
          delete needed[map.cell];
        }
      });
    });
    recordUnmappedItems_('PFD Foods', items, function (it) {
      return pfdEffective.some(function (m) { return matchesAny(it.description, m.match); });
    }, log);
  }

  if (Object.keys(needed).length > 0)
    log.push('  WARN: prices not found for cells: ' + Object.keys(needed).join(', '));

  return updates;
}

// Faire — Gmail "Thanks for your order!" confirmations (no PDF; prices in the body).
// Body line looks like: "Fermented Chilli 150g $358.20 Qty: 36" (line total ex-GST).
function scanFaireFromGmail_(cutoff, log) {
  log.push('\n--- FAIRE (Gmail order confirmations) ---');
  const sheet = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  let updates = 0;

  const daysBack = Math.max(1, Math.ceil((Date.now() - cutoff.getTime()) / 86400000));
  const query    = `from:${GMAIL_FAIRE} subject:"Thanks for your order" newer_than:${daysBack}d`;
  let threads;
  try { threads = GmailApp.search(query, 0, 20); }
  catch(e) { log.push('ERROR searching Gmail (Faire): ' + e.message); return 0; }
  if (!threads || threads.length === 0) { log.push('No Faire order emails found'); return 0; }

  const messages = [];
  threads.forEach(t => t.getMessages().forEach(m => messages.push(m)));
  messages.sort((a, b) => b.getDate() - a.getDate());   // newest first — newest price wins
  log.push(`${messages.length} email(s)`);

  const faireEffective = withScannerMap_(FAIRE_MAP, 'Faire', 'food');
  const needed = {};
  faireEffective.forEach(m => { needed[m.cell] = true; });

  for (const msg of messages) {
    if (Object.keys(needed).length === 0) break;
    log.push(`\n${msg.getSubject()} (${msg.getDate().toLocaleDateString('en-AU')})`);
    const items = parseFaireOrderText_(msg.getPlainBody() || msg.getBody().replace(/<[^>]+>/g, ' '));
    ihNoteRead_('Faire', msg.getSubject(), items.length);
    if (!items.length) { log.push('  WARN: no line items parsed — run printFaireOrderText()'); continue; }

    items.forEach(item => {
      faireEffective.forEach(map => {
        if (!needed[map.cell]) return;
        if (!matchesAny(item.description, map.match)) return;
        if (validateAndUpdate(sheet, map.cell, item.unitPrice, map.note, log, FOOD_CELL_META)) updates++;
        delete needed[map.cell];
      });
    });
    recordUnmappedItems_('Faire', items, function (it) {
      return faireEffective.some(function (m) { return matchesAny(it.description, m.match); });
    }, log);
  }
  return updates;
}

// ─── WF PLASTIC (printed greaseproof) ─────────────────────────────────────────
// Tax invoice emails (body, no PDF needed): one table row per product —
//   QTY / CODE / NAME / UNIT PRICE / DISCOUNTS / TAX / SUBTOTAL — then
//   "Shipping Cost: $x", "Product Subtotal:", "Discount:", "GST:", "Grand Total:".
// P5 = LANDED cost ex GST per 20,000 sheets: greaseproof line subtotal (after
// discount) + its share of freight, normalised to 20,000 sheets.
// e.g. #61845 (27 Oct 2025): $1,440 − $240 + $105.97 freight = $1,305.97.
function scanWfPlasticFromGmail_(cutoff, log) {
  log.push('\n--- WF PLASTIC (Gmail tax invoices) ---');
  const sheet = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  const daysBack = Math.max(1, Math.ceil((Date.now() - cutoff.getTime()) / 86400000));
  const query = `from:${GMAIL_WFPLASTIC} subject:"Tax Invoice" -subject:"Dispatch" newer_than:${daysBack}d`;
  let threads;
  try { threads = GmailApp.search(query, 0, 20); }
  catch (e) { log.push('ERROR searching Gmail (WF Plastic): ' + e.message); return 0; }
  if (!threads || !threads.length) { log.push('No WF Plastic invoices in window'); return 0; }
  const msgs = [];
  threads.forEach(t => t.getMessages().forEach(m => msgs.push(m)));
  msgs.sort((a, b) => b.getDate() - a.getDate());          // newest invoice wins
  for (const m of msgs) {
    const r = parseWfPlasticInvoice_(m.getPlainBody() || m.getBody().replace(/<[^>]+>/g, '\n'));
    if (!r) continue;
    log.push(`${m.getSubject()} (${m.getDate().toLocaleDateString('en-AU')}): line $${r.line} + freight $${r.freight} ` +
             `for ${r.sheets} sheets → $${r.per20k} /20,000 ex GST`);
    return validateAndUpdate(sheet, 'P5', r.per20k, 'Greaseproof printed /20,000 (WF Plastic)', log, FOOD_CELL_META) ? 1 : 0;
  }
  log.push('No greaseproof line found on WF Plastic invoices');
  return 0;
}

function parseWfPlasticInvoice_(text) {
  const L = String(text || '').split(/\n/).map(s => s.replace(/&nbsp;/g, ' ').trim()).filter(Boolean);
  const money = s => { const m = /^-?\$?(-?[\d,]+\.\d{2})$/.exec(s); return m ? Math.abs(parseFloat(m[1].replace(/,/g, ''))) : null; };
  const after = label => { const i = L.findIndex(l => l.toLowerCase() === label); return i >= 0 ? money(L[i + 1] || '') : null; };
  const gi = L.findIndex(l => /greaseproof/i.test(l) && /sheets?/i.test(l));
  if (gi === -1) return null;
  // Row after NAME: UNIT PRICE, DISCOUNTS, TAX %, SUBTOTAL
  const nums = [];
  for (let k = gi + 1; k < Math.min(gi + 8, L.length) && nums.length < 4; k++) {
    if (/%$/.test(L[k])) { nums.push('tax'); continue; }
    const v = money(L[k]); if (v !== null) nums.push(v);
  }
  const vals = nums.filter(n => n !== 'tax');
  if (vals.length < 3) return null;
  const line = vals[2];                                   // SUBTOTAL (after discount)
  const prod = after('product subtotal:'), disc = after('discount:') || 0;
  const ship = after('shipping cost:') || after('shipping subtotal:') || 0;
  const netProducts = prod !== null ? prod - disc : line;
  const freight = netProducts > 0 ? Math.round(ship * line / netProducts * 100) / 100 : ship;
  const sm = /\(([\d,]+)\s*Sheets\)/i.exec(L[gi]) || /([\d,]+)\s*(?:Half\s*)?Sheets/i.exec(L[gi]);
  const sheets = sm ? parseInt(sm[1].replace(/,/g, ''), 10) : 20000;
  const per20k = Math.round((line + freight) * 20000 / sheets * 100) / 100;
  return { line: line, freight: freight, sheets: sheets, per20k: per20k };
}

// One-off backfill (15 months) — WF Plastic reorders about yearly.
function rescanWfPlastic() {
  const log = [];
  scanWfPlasticFromGmail_(new Date(Date.now() - 450 * 24 * 60 * 60 * 1000), log);
  Logger.log(log.join('\n'));
}

// "<desc> $<total> Qty: <n>" → [{ description, unitPrice, qty, total }]
function parseFaireOrderText_(text) {
  const flat = String(text || '')
    .replace(/<[^>]*>/g, ' ¦ ')          // Gmail plain body wraps links as <https://…> — treat as a break
    .replace(/https?:\/\/\S+/g, ' ¦ ')
    .replace(/[|\u034f\u00a0\[\]()]/g, ' ¦ ')
    .replace(/\s+/g, ' ');
  const re = /([A-Za-z][^$¦]{2,80}?)\s*\$\s*([\d,]+\.\d{2})\s*Qty:\s*(\d+)/gi;
  const out = [];
  let m;
  while ((m = re.exec(flat)) !== null) {
    const total = parseFloat(m[2].replace(/,/g, ''));
    const qty   = parseInt(m[3], 10);
    if (!qty || !total) continue;
    out.push({ description: m[1].trim(), unitPrice: r2(total / qty), qty: qty, total: total });
  }
  return out;
}

// One-off: re-read the last 7 days of FOOD invoices (oldest → newest, so the newest
// price wins). Doesn't touch the last-scan timestamp. Used 23 Nov 2026 to correct
// Fennel H10 after a "Box (20)" line was written as a per-each price.
function rescanFoodLast7Days() {
  return scanFoodSuppliers(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
}

// One-off: re-read 5Ways FOOD invoices only, over the last 90 days (oldest → newest,
// newest wins). Used 23 Nov 2026 after adding item codes (HTK, BCPO4, AMSRF12.5,
// BSB15, PCS, WV4) and un-crossing brown/raw sugar. Doesn't touch the last-scan time.
function rescan5WaysFood90Days() {
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const sheet  = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  const maps   = withScannerMap_(FIVEWAYS_MAP, '5Ways', 'food');
  const log    = ['--- 5WAYS FOOD (90-day rescan) ---'];
  let updates  = 0;
  const files  = getSortedPdfs(FOLDER_5WAYS, 'TAX INVOICE', cutoff);
  log.push(`${files.length} invoice(s)`);
  files.forEach(f => {
    const text = extractPdfText(f.getId()); if (!text) return;
    parse5WaysLines(text).forEach(item => {
      maps.forEach(map => {
        if (matchesAny(item.itemCode, map.match)) {
          if (updateIfChanged(sheet, map.cell, map.convert(item.unitPrice), map.note, log)) updates++;
        }
      });
    });
  });
  Logger.log(log.join('\n') + `\n\n${updates} price change(s).`);
}

// One-off backfill for Faire only (food side). Doesn't touch the last-scan timestamp.
function rescanFaire() {
  const log = [];
  const n = scanFaireFromGmail_(new Date(Date.now() - 60 * 24 * 60 * 60 * 1000), log);
  Logger.log(log.join('\n') + `\n\n${n} price(s) updated.`);
}

// One-off: log what the parser sees in the latest Faire order email.
function printFaireOrderText() {
  const t = GmailApp.search(`from:${GMAIL_FAIRE} subject:"Thanks for your order"`, 0, 1)[0];
  if (!t) { Logger.log('No Faire order email found'); return; }
  const msg = t.getMessages().pop();
  Logger.log(JSON.stringify(parseFaireOrderText_(msg.getPlainBody()), null, 2));
}

// Trio Supplies (formerly Abicor) — Gmail Tax Invoice PDFs
// ⚠ Run printAbicorInvoiceText() first time to verify line format still matches.
function scanAbicorFromGmail_(log, days) {
  days = days || ABICOR_DAYS;
  const cutoff  = new Date(); cutoff.setDate(cutoff.getDate() - days);
  const dateStr = Utilities.formatDate(cutoff, Session.getScriptTimeZone(), 'yyyy/MM/dd');
  const threads = GmailApp.search(`from:${GMAIL_ABICOR} ${ABICOR_SUBJECTS} after:${dateStr}`)
                           .sort((a, b) => a.getLastMessageDate() - b.getLastMessageDate());

  if (threads.length === 0) { log.push('No Trio Supplies invoice emails in last ' + days + ' days'); return 0; }

  let updates = 0;
  threads.forEach(th => {
    const msg = th.getMessages()[0];
    log.push(`  Processing: ${msg.getSubject()} (${msg.getDate()})`);
    const pdfBlob = getPdfBlob_(msg); if (!pdfBlob) { log.push('  No PDF found'); return; }
    const text    = extractPdfTextFromBlob_(pdfBlob); if (!text) return;
    updates += scanAbicorText_(text, log, msg.getSubject() + ' ' + msg.getDate().toISOString().slice(0, 10));
  });
  return updates;
}

function scanAbicorText_(text, log, label) {

  const sheet       = SpreadsheetApp.openById(SS_FOOD).getSheetByName(SHEET_FOOD);
  const coffeeSheet = SpreadsheetApp.openById(SS_COFFEE).getSheetByName(SHEET_COFFEE);
  let updates = 0;

  const abicorFoodEffective = withScannerMap_(ABICOR_MAP, 'Trio Supplies', 'food');

  // Confirmed format (Apr 2026): "...product desc... GST $ tax $ unitPrice $ extended"
  const blob = text.replace(/\r/g, ' ').replace(/\n/g, ' ').replace(/\s+/g, ' ');
  const re   = /GST\s+\$\s*([\d.]+)\s+\$\s*([\d.]+)\s+\$\s*([\d.]+)/g;
  const items = [];
  // Start after the column headers ("… Unit Price Extended Price"), so the first line's
  // description isn't prefixed with Trio's address block.
  const hdr = /Extended\s+Price/i.exec(blob);
  let lastEnd = hdr ? hdr.index + hdr[0].length : 0, m;
  re.lastIndex = lastEnd;
  while ((m = re.exec(blob)) !== null) {
    const unitPrice = parseFloat(m[2]);
    if (unitPrice > 0 && unitPrice < 10000) {
      const desc = blob.substring(lastEnd, m.index).trim();
      if (desc) items.push({ description: desc, unitPrice: unitPrice });
    }
    lastEnd = m.index + m[0].length;
  }
  log.push(`  ${items.length} line(s) parsed`);
  ihNoteRead_('Trio Supplies', label || 'Trio invoice', items.length);

  // Food sheet items (Napkins → P8, Trays → P9, + any widget-added custom items)
  items.forEach(item => {
    abicorFoodEffective.forEach(map => {
      if (!matchesAny(item.description, map.match)) return;
      const price = map.convert(item.unitPrice);
      if (price > 0 && updateIfChanged(sheet, map.cell, price, map.note, log)) updates++;
    });
  });

  // Coffee sheet items (Paper Straw → H10)
  items.forEach(item => {
    ABICOR_COFFEE_MAP.forEach(map => {
      if (!matchesAny(item.description, map.match)) return;
      const price = map.convert(item.unitPrice);
      if (price > 0 && validateAndUpdate(coffeeSheet, map.cell, price, map.note, log, COFFEE_CELL_META)) updates++;
    });
  });

  // Log unmatched lines for future mapping
  items.forEach(item => {
    if (item.unitPrice <= 0.50) return;
    if (/FUEL\s+LEVY/i.test(item.description)) return;   // delivery surcharge, not a product
    const inFoodMap   = abicorFoodEffective.some(map => matchesAny(item.description, map.match));
    const inCoffeeMap = ABICOR_COFFEE_MAP.some(map => matchesAny(item.description, map.match));
    if (!inFoodMap && !inCoffeeMap) {
      log.push(`  NO MAP: ${item.description.substring(0, 80)} | $${item.unitPrice}`);
      recordUnmappedSku_('Trio Supplies', item.description, item.unitPrice);
    }
  });

  return updates;
}

// Diagnostic: run once to confirm Abicor invoice line formats
function printAbicorInvoiceText() {
  const cutoff  = new Date(); cutoff.setDate(cutoff.getDate() - ABICOR_DAYS);
  const dateStr = Utilities.formatDate(cutoff, Session.getScriptTimeZone(), 'yyyy/MM/dd');
  const threads = GmailApp.search(`from:${GMAIL_ABICOR} ${ABICOR_SUBJECTS} after:${dateStr}`);
  if (threads.length === 0) { Logger.log('No Abicor invoice emails found'); return; }
  const msg     = threads[0].getMessages()[0];
  const pdfBlob = getPdfBlob_(msg);
  if (!pdfBlob) { Logger.log('No PDF in: ' + msg.getSubject()); return; }
  Logger.log('Email: ' + msg.getSubject() + ' | ' + msg.getDate());
  Logger.log('--- PDF TEXT ---');
  Logger.log(extractPdfTextFromBlob_(pdfBlob) || '(conversion failed)');
  Logger.log('--- END ---');
}

// Diagnostic: dump the newest 5Ways invoice's raw Apps Script OCR so we can see
// where the product-description column sits and enrich parse5WaysLines to return
// names, not just item codes. Run from the editor, then paste the log.
function print5WaysInvoiceText() {
  const cutoff = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000);
  const files  = getSortedPdfs(FOLDER_5WAYS, 'TAX INVOICE', cutoff);  // oldest→newest
  if (!files.length) { Logger.log('No 5Ways invoices in last 35 days'); return; }
  const f = files[files.length - 1];  // newest
  Logger.log('File: ' + f.getName());
  Logger.log('--- OCR TEXT ---');
  Logger.log(extractPdfText(f.getId()) || '(conversion failed)');
  Logger.log('--- END ---');
}

// ─── PARSERS: COMPLEX SUPPLIERS ───────────────────────────────────────────────

// 5Ways — column-based OCR layout
function parse5WaysLines(text) {
  const items = [];
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim());

  let tcStart = -1, n = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^[DRWF]$/.test(lines[i])) {
      if (tcStart === -1) tcStart = i; n++;
    } else if (n >= 3 || (n >= 1 && /^\d+(?:\.\d+)?\s+[A-Z]+$/.test(lines[i]))) {
      // 1- and 2-line invoices (13 in 2026, e.g. 21 Aug Odessa oil + Swiss) used to
      // be skipped entirely — accept them when the next line is a quantity ("1.00 DRUM").
      break;
    } else { tcStart = -1; n = 0; }
  }
  if (n < 1) return items;

  const SKIP = {KG:1,CTN:1,TIN:1,BAG:1,PKT:1,JAR:1,DRUM:1,BLK:1,UNIT:1,EACH:1,BTL:1,BOX:1,
                EA:1,PK:1,PCE:1,LTR:1,VIC:1,PTY:1,LTD:1,ABN:1,BSB:1,GST:1,INC:1,REF:1,
                PAGE:1,TAX:1,AND:1,OF:1};
  // '.' allowed — e.g. AMSRF12.5 (SR flour). Without it the whole code column
  // breaks on that line and every item on the invoice is missed.
  const codeRe = /^[A-Z][A-Z0-9\/.]{1,11}$/;
  let icStart = -1, icLines = [];
  for (let i = tcStart + n + n; i < lines.length; i++) {
    const l = lines[i]; if (!l) continue;
    if (codeRe.test(l) && !SKIP[l]) {
      if (icStart === -1) icStart = i; icLines.push(l);
      if (icLines.length === n) break;
    } else if (icStart !== -1 && l) { icStart = -1; icLines = []; }
  }
  if (icLines.length === 0) return items;

  const priceRe = /^\d{1,6}\.\d{2,4}$/;
  const prLines = [];
  for (let i = icStart + icLines.length; i < lines.length && prLines.length < icLines.length; i++) {
    if (!lines[i]) continue;
    if (priceRe.test(lines[i])) prLines.push(parseFloat(lines[i])); else break;
  }

  // Product-name column sits between the type codes and the item codes (interleaved
  // with quantity + pack-size lines and the odd note/levy). Names start with a
  // letter and aren't a size/qty (those start with a digit or a unit word) or junk.
  // If the extracted name count lines up with the codes, pair positionally; if not,
  // fall back to codes so a misparse can never attach a WRONG name.
  const SIZE_RE = /^\d|^(?:KG|LT|ML|GM)\b/i;
  const JUNK_RE = /request|fuel levy|alternate|delivery|item code|unit price|ex-gst|amount|line total|^page\b/i;
  const names = lines.slice(tcStart + n, icStart)
    .filter(function (l) { return l && !SIZE_RE.test(l) && !JUNK_RE.test(l) && !SKIP[l.toUpperCase()]; });
  const useNames = names.length === icLines.length;

  items.freeLines = 0;   // $0 lines (e.g. the Dec 2026 XMAS HAMPER freebie) — not priced
  for (let i = 0; i < icLines.length; i++) {
    const price = prLines[i] || 0; if (price <= 0) { items.freeLines++; continue; }
    // qty: the n quantity lines ("1.00 TIN", "2.29 KG") sit straight after the n
    // type codes, in the same order as the item codes. Used by FryerOil.js.
    const qm  = /^(\d+(?:\.\d+)?)\s/.exec(lines[tcStart + n + i] || '');
    items.push({ itemCode: icLines[i], description: useNames ? names[i] : icLines[i], unitPrice: price,
                 qty: qm ? parseFloat(qm[1]) : null });
  }
  return items;
}

// Sciclunas — Fresho format (OCR collapses to one mega-line)
function parseSciclunasLines(text) {
  const items  = [];
  const joined = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ');
  const re = /([\d.]+)\s+([A-Z][A-Z0-9]{1,10})\s+(.*?)\s+\$([\d,]+\.?\d*)\s+\$([\d,]+\.?\d*)(?=\s+[\d]|\s*[A-Z][\w]|\s*$)/g;
  let m;
  while ((m = re.exec(joined)) !== null) {
    const unitPrice = parseFloat(m[4].replace(',', ''));
    if (isNaN(unitPrice) || unitPrice <= 0) continue;
    const descAndUnit = m[3].trim();
    if (/back order/i.test(descAndUnit)) continue;
    const unitMatch = descAndUnit.match(/^(.+?)\s+((?:(?:Box|Tray)\s*\([^)]+\))|Kg|Each|Pn|Bunch|Box|Tray|Carton)\s*$/i);
    items.push({
      description: unitMatch ? unitMatch[1].trim() : descAndUnit,
      unit:        unitMatch ? unitMatch[2].trim() : '',
      unitPrice
    });
  }
  return items;
}

// Uncle's — Ordermentum format
function parseUnclesLines(text) {
  const items = [];
  text.replace(/\r/g, '').split('\n').forEach(line => {
    const m = line.trim().match(/^(.+?)\s+\d+\s+[\d.]+kg\s+\$([\d.]+)\s+\$[\d.]+\s*$/i);
    if (m) { const p = parseFloat(m[2]); if (p > 0) items.push({ description: m[1].trim(), unitPrice: p }); }
  });
  return items;
}

// Woolworths — eReceipt format
function parseWoolworthsLines(text) {
  const items = [];
  const lines = text.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].trim().replace(/^[#^]+/, '').trim();
    let m = clean.match(/^(.+?)\s+Qty\s+\d+\s+@\s+\$([\d.]+)\s+each/i);
    if (m) { const p = parseFloat(m[2]); if (p > 0) { items.push({ description: m[1].trim(), unitPrice: p }); continue; } }
    if (i + 1 < lines.length) {
      const nc = lines[i+1].trim().replace(/^[#^]+/, '').trim();
      const qm = nc.match(/^Qty\s+\d+\s+@\s+\$([\d.]+)\s+each/i);
      if (qm && clean && !/^\d/.test(clean)) {
        const p = parseFloat(qm[1]); if (p > 0) { items.push({ description: clean, unitPrice: p }); i++; continue; }
      }
    }
    m = clean.match(/^(.+?)\s+[\d.]+\s+kg\s+NET\s+@\s+\$([\d.]+)\/kg/i);
    if (m) { const p = parseFloat(m[2]); if (p > 0) items.push({ description: m[1].trim(), unitPrice: p, isPerKg: true }); }
  }
  return items;
}

// Dench Bakers — Xero Tax Invoice: cost = Amount ÷ Qty (discount already applied)
function parseDenchLines(text) {
  const items  = [];
  const lineRe = /^(\S+)\s+(.+?)\s+([\d.]+)\s+[\d.]+\s+[\d.]+%\s+(?:GST Free|\d+(?:\.\d+)?%|GST)\s+([\d.,]+)\s*$/;   // tax col: "GST Free", "10%", or "0%" (Xero, Dec 2026)
  text.replace(/\r/g, '').split('\n').forEach(line => {
    const m = lineRe.exec(line.trim());
    if (!m) return;
    const code = m[1], desc = m[2].trim(), qty = parseFloat(m[3]), amount = parseFloat(m[4].replace(/,/g, ""));
    if (code === 'DEL' || qty <= 0 || amount <= 0) return;
    const perUnit = r2(amount / qty); if (perUnit <= 0) return;
    items.push({ itemCode: code, description: desc, unitPrice: perUnit });
  });
  if (items.length) return items;

  // Fallback (Dec 2026): the Doc conversion can put each table cell on its own line,
  // so no single line holds a whole row. Read the text as one stream instead (the
  // way the sweets scanner reads these same Xero invoices):
  //   <CODE> <description> <qty> <unit> [<disc%>] [<tax: 0% / 10% / GST Free / GST>] <amount>
  let flat = text.replace(/\s+/g, ' ');
  // Start after the table header ('… Quantity … Amount') so row 1 doesn't swallow the address block.
  const hq = flat.search(/\bQuantity\b/i);
  if (hq >= 0) { const ha = flat.slice(hq).search(/\bAmount\b/i); if (ha >= 0) flat = flat.slice(hq + ha + 6); }
  const rowRe = /(?:^|\s)([A-Z][A-Za-z0-9]{2,15})\s+([A-Za-z][^$]{1,60}?)\s(\d+(?:\.\d+)?)\s\$?(\d[\d,]*\.\d{2})\s(?:(?:\d+(?:\.\d+)?%|GST Free|NO GST|GST)\s)*\$?(\d[\d,]*\.\d{2})(?=\s|$)/g;
  let m;
  while ((m = rowRe.exec(flat)) !== null) {
    const code = m[1], desc = m[2].trim(), qty = parseFloat(m[3]);
    const unit = parseFloat(m[4].replace(/,/g, '')), amount = parseFloat(m[5].replace(/,/g, ''));
    if (code === 'DEL' || !(qty > 0) || !(amount > 0) || !(unit > 0)) continue;
    const perUnit = r2(amount / qty);
    if (Math.abs(perUnit - unit) / unit > 0.25) continue;   // misparse guard (discount is ~3.5%)
    items.push({ itemCode: code, description: desc, unitPrice: perUnit });
  }
  return items;
}

// PFD Sales Order — block structure, unit price at nums[1] after "*** end of details ***"
function parsePfdSalesOrderText_(text, log) {
  const items     = [];
  const lines     = text.replace(/\r/g, '').split('\n');
  const END_RE    = /\*{3,}\s*end of details\s*\*{3,}/i;
  const HEADER_RE = /Net\s*Value|G\.S\.T\.|^\(Incl\.|^Value\s*$/i;

  for (let i = 0; i < lines.length; i++) {
    if (!END_RE.test(lines[i])) continue;
    let productLine = '';
    for (let b = i - 1; b >= Math.max(0, i - 6); b--) {
      const bl = lines[b].trim();
      if (bl && !HEADER_RE.test(bl)) { productLine = bl; break; }
    }
    if (!productLine) continue;
    const nums = [];
    for (let j = i + 1; j < lines.length && nums.length < 6; j++) {
      const nl = lines[j].trim(); if (!nl) continue;
      if (END_RE.test(nl)) break;
      const num = parseFloat(nl.replace(',', ''));
      if (!isNaN(num) && num >= 0) nums.push(num); else break;
    }
    if (nums.length < 2) continue;
    const unitPrice = nums[1]; if (unitPrice <= 0 || unitPrice > 10000) continue;
    const uomMatch  = productLine.match(/\b(KG|EA|CTN|UNIT|EACH|PK|PKT|JAR|TIN|BTL|BOX|BG|BAG|CS|CASE)\b/i);
    items.push({ description: productLine, unitPrice, uom: uomMatch ? uomMatch[1].toUpperCase() : '', qty: nums[0] });
  }
  return items;
}

// ─── PARSERS: COFFEE SUPPLIERS ────────────────────────────────────────────────

function parseSevenSeedsText(text) {
  // Strategy v8 (positional FIFO) — handles Seven Seeds' 2026 invoice template.
  //
  // Why v7 (anchor/event) died: the new template's OCR separates product CODES
  // (one block) from PRICES (another block) and stacks multiple "qty unit GST
  // Free total" tuples onto a single line, e.g.:
  //   GG-BL-1KG ... pricing_group_A
  //   GG-BL-3KG ... pricing_group_A
  //   6.00 36.00 GST Free 216.00 10.00 108.00 GST Free 1,080.00
  // v7 attributed each price to the text immediately before it, so every rule
  // saw BOTH codes before the price block and rejected the match as ambiguous —
  // returning {} and silently going stale.
  //
  // v8: locate every product code AND every price tuple by their POSITION in the
  // text, walk them in document order, and assign each price tuple to the OLDEST
  // unfilled product seen before it (FIFO). Because the price block lists prices
  // in the SAME order as the code block, the Nth product gets the Nth price. This
  // is newline-agnostic and works for BOTH the new separated layout and the old
  // inline layout (code + price on one line).
  //
  // cell:null means "detected only to keep the ordering aligned — don't write a
  // cell" (sizes/variants we don't track, e.g. 250G).
  //
  // GG (B5) is 3KG-ONLY as of 2026-06-19 — Jonathan buys the 3KG bag and the
  // 1kg/3kg per-kg prices are diverging, so the 1KG line must NOT feed B5. The
  // 1KG/250G GG lines are still detected (to consume their own price tuples and
  // keep alignment) but map to null. ÷N converts a pack price to the sheet's
  // per-unit basis (recipes are costed per gram, so B5 stores a per-kg cost).
  //
  // LIMITATION: alignment relies on detecting EVERY line item. If Seven Seeds
  // adds a SKU not listed below and it has no inline price, its price tuple could
  // shift onto the wrong product. The min/max guard in validateAndUpdate is the
  // backstop (a wrong value usually lands out of range and is rejected, flagging
  // stale rather than writing a bad price). Add new SKUs here when they appear.
  const r2 = n => Math.round(n * 100) / 100;

  const products = [
    { re: /GG[\s\-]*BL[\s\-]*3\s*KG/gi,           cell: 'B5', conv: p => r2(p / 3) },
    { re: /GG[\s\-]*BL[\s\-]*1\s*KG/gi,           cell: null },  // 3kg-only: ignore 1kg
    { re: /GG[\s\-]*BL[\s\-]*250\s*G/gi,          cell: null },
    { re: /F[_\s]*BOMB[\s\-]*BL[\s\-]*3\s*KG/gi,  cell: 'B8', conv: p => r2(p / 3) },
    { re: /F[_\s]*BOMB[\s\-]*BL[\s\-]*1\s*KG/gi,  cell: 'B8' },
    { re: /F[_\s]*BOMB[\s\-]*BL[\s\-]*250\s*G/gi, cell: null },
    { re: /CHAI[\s\-]*FH[\s\-]*6\s*X\s*1\s*L/gi,  cell: 'B7', conv: p => r2(p / 6) },
    { re: /DECAF[\s\-]*MTMBO[\s\-]*3\s*KG/gi,     cell: 'B9', conv: p => r2(p / 3) },
    { re: /DECAF[\s\-]*MTMBO[\s\-]*1\s*KG/gi,     cell: 'B9' },
    { re: /(?:LA[_\s]*SER|COLOMBIA)[\s\-]*DECAF[\s\-]*3\s*KG/gi, cell: 'B9', conv: p => r2(p / 3) },
    { re: /(?:LA[_\s]*SER|COLOMBIA)[\s\-]*DECAF[\s\-]*1\s*KG/gi, cell: 'B9' },
    // Single-origin beans, billed as "<ORIGIN>-S/O_<size>" (e.g. MTMBO-S/O_1KG).
    // We don't track single origins, but they MUST be detected so they consume
    // their own price tuple and don't shift the next product's price. (Undetected,
    // Matambo single-origin's $55 was polluting B9/B8 on mixed invoices.)
    { re: /[A-Z][A-Z0-9_]*[\s\-]*S\s*\/\s*O[_\s\-]*\d+\s*(?:KG|G)\b/gi, cell: null },
    // Brew filter papers (FIL_PAP-BREW-FLAT_…) — not tracked, kept for alignment.
    { re: /FIL[_\s]*PAP/gi, cell: null },
  ];

  // Collect product-code markers and price tuples, each with its text position.
  const markers = [];
  products.forEach(p => {
    let m; p.re.lastIndex = 0;
    while ((m = p.re.exec(text)) !== null) {
      markers.push({ index: m.index, kind: 'product', cell: p.cell, conv: p.conv });
    }
  });
  // A price tuple = "qty unit TAX total". Group 2 is the unit price.
  //   old template: "6.00 36.00 GST Free 216.00"
  //   Nov 2026 on:  "8 46.00 0% 368.00"   (integer qty, tax as 0% / 10%)
  // Requiring a tax column excludes SHIPPING/TOTAL lines, which carry no tuple.
  const tupleRe = /(\d[\d,]*(?:\.\d{2})?)\s+(\d[\d,]*\.\d{2})\s+(?:GST(?:\s+Free)?|\d+(?:\.\d+)?\s*%)\s+(\d[\d,]*\.\d{2})/gi;
  let t;
  while ((t = tupleRe.exec(text)) !== null) {
    markers.push({ index: t.index, kind: 'price', unit: parseFloat(t[2].replace(/,/g, '')) });
  }

  markers.sort((a, b) => a.index - b.index);

  // Walk in document order; each price fills the oldest pending product (FIFO).
  // Last write wins for a cell (e.g. if both 1KG and 3KG feed B8, the later 3KG).
  const results = {};
  const queue = [];
  for (const mk of markers) {
    if (mk.kind === 'product') {
      queue.push(mk);
    } else if (queue.length) {
      const prod = queue.shift();
      if (prod.cell) results[prod.cell] = prod.conv ? prod.conv(mk.unit) : mk.unit;
    }
  }
  return results;
}

function parseMorkText(text) {
  const results = {};
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const up = line.toUpperCase();
    if (up.includes('DARK') && (up.includes('JUNIOR') || up.includes('CHOCOLATE') || up.includes('50%'))) {
      const m = line.match(/\$(\d+\.\d{2})/); if (m) { results['B6'] = parseFloat(m[1]); break; }
    }
  }
  return results;
}

function parseMatsuText(text) {
  const results = {};
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const up = line.toUpperCase();
    if (up.includes('MATCHA') && up.includes('500')) {
      const m = line.match(/\$(\d+\.\d{2})/); if (m) { results['B10'] = parseFloat(m[1]); break; }
    }
  }
  return results;
}

function parsePlanetwareText(text) {
  // Invoice format (single-line OCR collapse):
  //   QTY  ITEMCODE  DESCRIPTION  / 1000  UNITPRICE  LINETOTAL  GSTAMOUNT
  // We anchor on the item code, then capture the pack divisor AND the price.
  //
  // v2 (Jun 2026): the old regex hardcoded "/ 1000" — if Planetware ever
  // changed carton size (e.g. /800), the parser silently stopped matching and
  // the price went stale with no warning. Now we capture ANY "/ N" pack size,
  // return { price, pack } per cell, and let the caller normalise back to the
  // sheet's per-1000 convention + flag the pack change.
  const results = {};
  const items = [
    { code: 'PW6WPC-GDT',   cell: 'H5', alt: '6OZ COMPOSTABLE' },
    { code: 'PW12WPCS-GDT', cell: 'H6', alt: '12OZ SLIM' },
    { code: 'PWHL6812',     cell: 'H7', alt: '8OZ CPLA' },
  ];
  const upper = text.toUpperCase();
  for (const item of items) {
    let idx = upper.indexOf(item.code);
    if (idx === -1) idx = upper.indexOf(item.alt);
    if (idx === -1) continue;
    const window = text.substring(idx, idx + 300);
    const m = window.match(/\/\s*(\d{2,5})\s+(\d+\.\d{2})/);
    if (m) results[item.cell] = { price: parseFloat(m[2]), pack: parseInt(m[1], 10) };
  }
  return results;
}

function parseRediMilkText(text, log) {
  // Redi Milk invoice rows look like:
  //   <supplier_id> <unit> <PRODUCT> [(pack)] <qty> <qty> [<sc%>] <unit_price> <line_total>
  // After PDF OCR all rows are concatenated onto one line. Approach:
  //   1. Locate the keyword (product name)
  //   2. Within the text after it, take the FIRST money value (exactly 2 dp) as
  //      the unit price. Day/qty columns are whole numbers, and the SC% column
  //      (e.g. "10.3500", 4 dp) is excluded by a negative lookahead — so the
  //      first 2-dp value is always the unit price. Works for every layout:
  //         Alt.Dairy:  [unit, total]              → first 2dp = unit  ✓
  //         Sungold:    [sc%, unit, total]         → first 2dp = unit  ✓ (sc% skipped)
  //         Happy Soy:  [unit, total]              → first 2dp = unit  ✓
  //      ...and for qty 1 (unit == total) as well as qty > 1.
  //
  //   The previous version bounded the row at the next "<int> <int>LT/KG/ML"
  //   marker and took the second-to-last decimal. But the Simple Juicery Orange
  //   row has NO unit token, so the boundary skipped past it — Oat's segment
  //   swallowed Orange's decimals and the second-to-last landed on Orange's
  //   $33.60. Taking the first 2-dp value removes the dependence on detecting
  //   the next row at all, so a unit-less neighbour can't bleed in. Fixed.
  const results = {};
  const blob    = text.replace(/\r/g, ' ').replace(/\n/g, ' ').replace(/\s+/g, ' ');

  // keyword may be a string OR an array of aliases (Redi Milk renames products,
  // e.g. Alternative Dairy → Alt.Dairy.Co → ADC). Tries each alias in order and
  // returns the first that resolves to a plausible unit price.
  function findUnitPrice(keyword) {
    const aliases = Array.isArray(keyword) ? keyword : [keyword];
    for (const alias of aliases) {
      const idx = blob.toUpperCase().indexOf(alias.toUpperCase());
      if (idx === -1) continue;
      // Cap the window so a missing keyword can't scan half the invoice; the
      // unit price always sits within ~120 chars of the product name.
      const after = blob.substring(idx + alias.length, idx + alias.length + 120);
      const nums = after.match(/\d+\.\d{2}(?!\d)/g);   // 2-dp money only; excludes 4-dp SC%
      if (!nums || nums.length === 0) continue;
      const price = parseFloat(nums[0]);               // first money value = unit price
      if (price > 0.5 && price < 500) return price;
    }
    return null;
  }

  // Single source of truth: cell ↔ product keyword.
  const RM_KEYWORDS = {
    D5: 'SUNGOLD JERSEY',
    D6: 'SUNGOLD LOWFAT',
    D7: 'HAPPY HAPPY SOY',
    // Aliases tried in order; bare 'OAT'/'ALMOND' are a catch-all so a future
    // brand rename (Alternative Dairy → Alt.Dairy.Co → ADC → ?) still matches.
    // Safe because no other Redi Milk line contains those words. If they ever add
    // a SECOND oat/almond product, tighten these back to the specific names.
    D8: ['ADC OAT', 'ALT.DAIRY.CO OAT', 'OAT'],
    D9: ['ADC ALMOND', 'ALT.DAIRY.CO ALMOND', 'ALMOND'],
    // Same 3L product, two invoice names: "DVDL THICK CREAM" and (from late 2026)
    // "DEVONDALE THICKENED CREAM" — both $20.36.
    D10: ['DVDL THICK CREAM', 'DEVONDALE THICKENED CREAM']
  };
  Object.keys(RM_KEYWORDS).forEach(cell => {
    const price = findUnitPrice(RM_KEYWORDS[cell]);
    if (price) results[cell] = price;
  });

  // Cross-line bleed alarm: the classic parser failure reads a price off a
  // NEIGHBOURING product's row (that's how Oat once picked up Orange's $33.60).
  // Fingerprint: a captured price exactly matches the unit price on a DIFFERENT
  // product line. This only LOGS a ⚠ warning — it never blocks the write (the
  // parser change is the real fix; this is an early-warning net for future
  // invoice-format surprises). A rare false positive is possible if two SKUs
  // genuinely share a price, hence "verify" rather than "rejected".
  flagRediMilkBleed_(text, results, RM_KEYWORDS, log);

  // New-SKU alarm: Redi Milk is the one supplier whose parser captures only a
  // fixed keyword list, so a brand-new product on the invoice is dropped without
  // a trace (that's how DVDL Thick Cream went unnoticed). Record anything that
  // looks like a product row but matches none of the known keywords.
  flagRediMilkNewSkus_(text, RM_KEYWORDS, log);

  return results;
}

// New-SKU detector — records (and logs) any Redi Milk invoice line that looks
// like a product row but matches none of RM_KEYWORDS, so it surfaces on the
// dashboard via recordUnmappedSku_ → syncDriftToNotion instead of vanishing.
// Conservative by design: only lines starting with a short numeric supplier ID
// (1–3 digits) that carry a 2-dp unit price and aren't a footer/summary row.
// Records only; never blocks the scan.
function flagRediMilkNewSkus_(text, keywords, log) {
  if (!text) return;
  const known = [];
  Object.keys(keywords).forEach(function (c) {
    const v = keywords[c];
    (Array.isArray(v) ? v : [v]).forEach(function (k) { known.push(k.toUpperCase()); });
  });
  // Footer/summary rows that slip through the uppercase filter (belt & braces).
  const IGNORE = /fuel|levy|total|balance|gst|eft|bsb|cba|account|bank|paid|outstanding|transaction|surcharge|previous|docket|adjustment|reference|printed|page|amount|terms|customer|week|delivery|invoice|remittance/i;
  // OCR concatenates all product rows onto one line, so work on the collapsed blob.
  const blob = text.replace(/\r/g, ' ').replace(/\n/g, ' ').replace(/\s+/g, ' ');
  // A product row reads: <supplierId 1-3 digits> [<qty><unit>] <PRODUCT NAME> <numbers...>.
  // Names are ALL CAPS (footer rows are mixed case, so uppercase-only excludes
  // them). The name ends at the first " (" (pack) or " <digit>" (qty column).
  const rowRe = /\b(\d{1,3})\s+(?:\d+\s?(?:LT|ML|KG|GM|L)\s+)?([A-Z][A-Z0-9.\-\/&' ]{2,38}?)\s+(?=[\d(])/g;
  const seen = {};
  let m;
  while ((m = rowRe.exec(blob)) !== null) {
    const name = m[2].trim();
    if (name.length < 3) continue;
    const up = name.toUpperCase();
    if (IGNORE.test(up)) continue;
    if (known.some(function (k) { return up.indexOf(k) !== -1 || k.indexOf(up) !== -1; })) continue; // already mapped
    if (seen[up]) continue;
    seen[up] = true;
    // Unit price = first 2-dp value after the name (excludes the 4-dp SC% column).
    const after = blob.substring(m.index + m[0].length, m.index + m[0].length + 120);
    const pm = after.match(/\d+\.\d{2}(?!\d)/);
    const price = pm ? parseFloat(pm[0]) : null;
    if (!price || !(price > 0.5 && price < 500)) continue;
    try { if (sweetsPriceFromScan_('Redi Milk', name, price, log)) continue; } catch (e) {}
    if (log) log.push('  NEW SKU (Redi Milk): ' + name + ' $' + price);
    recordUnmappedSku_('Redi Milk', name, price);
  }
}

// Soft detector — see note in parseRediMilkText. Logs only, never throws.
function flagRediMilkBleed_(text, results, keywords, log) {
  if (!log || !text) return;
  // Each invoice line that carries a money value → its first 2-dp price + text.
  const lineOwners = [];
  text.split(/[\r\n]+/).forEach(line => {
    const m = line.match(/\d+\.\d{2}(?!\d)/);   // exclude 4-dp SC%
    // A numbers-only line (OCR split "1 1 20.36 20.36" off its product name) can't
    // belong to a different product — skip it.
    if (m && /[A-Za-z]{3,}/.test(line)) lineOwners.push({ price: parseFloat(m[0]), desc: line.trim() });
  });
  Object.keys(results).forEach(cell => {
    const price = results[cell];
    const kwVal = keywords[cell];
    const kws   = (Array.isArray(kwVal) ? kwVal : [kwVal || '']).map(k => String(k).toUpperCase());
    const kw    = kws[0];
    // Foreign = same price on a line naming none of this cell's products (e.g. DVDL/DEVONDALE are one cream).
    const foreign = lineOwners.find(o =>
      Math.abs(o.price - price) < 0.005 && !kws.some(k => k && o.desc.toUpperCase().indexOf(k) !== -1));
    if (foreign) {
      log.push(`  ⚠ BLEED CHECK ${cell} [${kw}]: $${price} also appears on a ` +
               `different line ("${foreign.desc.substring(0, 45)}") — possible ` +
               `cross-line misread, verify.`);
    }
  });
}

// ─── CELL UPDATERS ────────────────────────────────────────────────────────────

// validateAndUpdate — wraps updateIfChanged with two defensive layers:
//   1. Sanity range check (block captured prices outside expected min/max)
//   2. Drift tracking (mark cell as "last seen" on successful update)
// Pass the relevant meta table (COFFEE_CELL_META or FOOD_CELL_META).
// Cells without metadata fall through to plain updateIfChanged (backwards compat).
function validateAndUpdate(sheet, cell, newPrice, label, log, meta) {
  // Layer 1: guard — reject prices outside expected range
  if (newPrice !== null && !isNaN(newPrice) && newPrice > 0 && meta && meta[cell]) {
    const m = meta[cell];
    if (newPrice < m.min || newPrice > m.max) {
      if (log) log.push(`  ⚠ GUARD ${cell} [${m.label}]: $${newPrice} outside expected $${m.min}-$${m.max} — NOT written`);
      return false;
    }
  }
  // Layer 2: drift tracking — stamp lastSeen on ANY successful in-range capture,
  // even if the cell value didn't change. The signal we want is "did an invoice
  // mention this item recently?", NOT "did the price move?". Stable prices that
  // are unchanged for weeks should NOT trigger drift warnings.
  if (newPrice !== null && !isNaN(newPrice) && newPrice > 0) {
    markCellSeen_(cell, sheet && sheet.getName ? sheet.getName() : '');
  }
  return updateIfChanged(sheet, cell, newPrice, label, log);
}

// Drift tracking: stamp cell with current time on successful update.
// Keyed by sheet AND cell: FOOD H10 (fennel) and COFFEE H10 (paper straws) are
// different items, and one used to refresh the other's clock (fixed Dec 2026).
function markCellSeen_(cell, sheetName) {
  const key = sheetName ? `lastSeen.${sheetName}.${cell}` : `lastSeen.${cell}`;
  PropertiesService.getScriptProperties().setProperty(key, Date.now().toString());
}

// When a cell was last seen on an invoice. Falls back to the old sheet-less key
// (stamps from before Dec 2026) until this sheet's cell is stamped again.
function cellLastSeen_(props, sheetName, cell) {
  return props.getProperty(`lastSeen.${sheetName}.${cell}`) || props.getProperty(`lastSeen.${cell}`);
}

// ─── PACK-SIZE CHANGE TRACKING ────────────────────────────────────────────────
// Suppliers sometimes shrink the carton while holding (or even lowering) the
// carton price — the invoice looks cheaper but the per-unit cost rises.
// trackPackChange_ compares the pack size on this invoice against the last
// one seen (Script Property `packSize.<cell>`), and on a change records a
// structured warning (`packChange.<cell>`) that syncDriftToNotion() ships to
// the TIGEROS dashboard. Warnings expire after PACK_CHANGE_TTL_DAYS or can be
// cleared manually with clearPackChange('H6').

const PACK_CHANGE_TTL_DAYS = 30;

function trackPackChange_(sheet, cell, pack, cartonPrice, normalisedPrice, label, log) {
  if (!pack || pack <= 0) return;
  const props   = PropertiesService.getScriptProperties();
  const prevStr = props.getProperty(`packSize.${cell}`);
  const prev    = prevStr ? parseInt(prevStr, 10) : null;

  if (prev !== null && prev !== pack) {
    // Per-unit cost before/after. The sheet currently holds the normalised
    // per-expectedPack price from the PREVIOUS invoice — read it before
    // validateAndUpdate overwrites it.
    const expectedPack = (COFFEE_CELL_META[cell] && COFFEE_CELL_META[cell].pack) || 1000;
    const prevSheet    = parseFloat(sheet.getRange(cell).getValue()) || 0;
    const oldUnit      = prevSheet > 0 ? prevSheet / expectedPack : null;
    const newUnit      = normalisedPrice / expectedPack;
    const pctChange    = oldUnit ? r2((newUnit - oldUnit) / oldUnit * 100) : null;

    const warning = {
      cell: cell,
      label: label,
      oldPack: prev,
      newPack: pack,
      cartonPrice: cartonPrice,
      oldUnitCost: oldUnit !== null ? r2(oldUnit * 100) / 100 : null,  // $ per unit
      newUnitCost: r2(newUnit * 100) / 100,
      unitCostPct: pctChange,
      date: new Date().toISOString(),
    };
    props.setProperty(`packChange.${cell}`, JSON.stringify(warning));
    if (log) log.push(`  ⚠ PACK CHANGE ${cell} [${label}]: /${prev} → /${pack}` +
                      (pctChange !== null ? ` (unit cost ${pctChange > 0 ? '+' : ''}${pctChange}%)` : ''));
    // Don't wait for Monday's weekly drift sync — push this to the dashboard now.
    try { syncDriftToNotion(); } catch (e) { if (log) log.push('  WARN: immediate drift sync failed: ' + e.message); }
  }
  props.setProperty(`packSize.${cell}`, String(pack));
}

// Collect non-expired pack-change warnings for the drift payload.
function collectPackChanges_() {
  const props  = PropertiesService.getScriptProperties();
  const all    = props.getProperties();
  const cutoff = Date.now() - PACK_CHANGE_TTL_DAYS * 86400000;
  const out    = [];
  for (const key in all) {
    if (key.indexOf('packChange.') !== 0) continue;
    try {
      const w = JSON.parse(all[key]);
      if (new Date(w.date).getTime() >= cutoff) out.push(w);
      else props.deleteProperty(key);  // expired — clean up
    } catch (e) { props.deleteProperty(key); }
  }
  out.sort(function(a, b) { return b.date.localeCompare(a.date); });
  return out;
}

// Manual: clear a pack-change warning once actioned, e.g. clearPackChange('H6').
function clearPackChange(cell) {
  PropertiesService.getScriptProperties().deleteProperty(`packChange.${cell}`);
  Logger.log('Cleared pack-change warning for ' + cell);
}

// ─── UNMAPPED SKU TRACKING ────────────────────────────────────────────────────
// Parsers already log "NO MAP" lines, but those logs are only visible in the
// Apps Script editor. recordUnmappedSku_ persists recent unmapped invoice
// lines (deduped, capped) so the dashboard can surface "new SKU on an invoice
// that isn't wired to any ingredient cell".

const UNMAPPED_SKU_TTL_DAYS      = 14;

// Invoice lines that are never worth a NEW SKU tile — products we don't cost,
// plus notes/address/levy lines the parsers pick up. Matched (case-insensitive
// "contains") against the line's description and item code. Checked when a SKU
// is recorded AND when the list is read, so adding here clears existing tiles.
const NEW_SKU_IGNORE = {
  '5Ways':         ['PBP40', 'PAPER BAKING PAK', 'SS500', 'SAUERKRAUT', 'AV11', 'JMQP1', 'BV11', 'BVE500', 'BIS1',
                    // 9 Dec 2026 — not costed
                    'GCVPFL', 'SRWV', 'GVPBXLC', 'TNCC', 'BHS750', 'SBSM1', 'KMCI5', 'IVDB5', 'DCBT', 'ADCBA', 'ADCBO',
                    'MAYO JAPANESE KEWPIE', 'SUGAR CASTER', 'SEEDS PUMPKIN', 'NUTS WALNUT', 'OIL CANOLA SPRAY',
                    'CLING WRAP', 'GLOVE VINYL', 'DETERGENT'],
  'Trio Supplies': ['CHUX', 'FUEL LEVY', 'PTY LTD', 'ABN:'],
  'Sciclunas':     ['PASSIONFRUIT PULP', 'SENDING ', 'NOTE '],
  'Redi Milk':     ['DEVONDALE THICKENED CREAM'],   // mapped to D10 since 9 Dec 2026
};

function newSkuIgnored_(supplier, description, code) {
  const words = NEW_SKU_IGNORE[supplier];
  if (words && (matchesAny(description, words) || (code && matchesAny(String(code), words)))) return true;
  // Bought-in products priced on the SWEETS tab (costings → Other) aren't new.
  try { if (sweetsTracksLine_(supplier, code, description)) return true; } catch (e) {}
  return false;
}
const UNMAPPED_SKU_CAP           = 60;  // global ceiling across all suppliers
const UNMAPPED_SKU_PER_SUPPLIER  = 10;  // fairness cap: one supplier can't evict others

function recordUnmappedSku_(supplier, description, price, code) {
  if (!description || description.length < 4) return;
  if (newSkuIgnored_(supplier, description, code)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    let list = [];
    try { list = JSON.parse(props.getProperty('unmappedSkus') || '[]'); } catch (e) {}
    const cutoff = Date.now() - UNMAPPED_SKU_TTL_DAYS * 86400000;
    list = list.filter(function(s) { return new Date(s.date).getTime() >= cutoff; });

    const sig = (supplier + '|' + description.substring(0, 40)).toUpperCase();
    const existing = list.find(function(s) { return s.sig === sig; });
    if (existing) { existing.date = new Date().toISOString(); existing.price = price; if (code) existing.code = String(code); }
    else {
      list.push({ sig: sig, supplier: supplier, description: description.substring(0, 80),
                  price: price, code: code ? String(code) : '', date: new Date().toISOString() });
    }
    list.sort(function(a, b) { return b.date.localeCompare(a.date); });

    // Per-supplier fairness — keep only the newest N of each supplier so a single
    // high-volume invoice can't flood the cap and evict other suppliers' new SKUs.
    const perCount = {};
    list = list.filter(function(s) {
      perCount[s.supplier] = (perCount[s.supplier] || 0) + 1;
      return perCount[s.supplier] <= UNMAPPED_SKU_PER_SUPPLIER;
    });
    props.setProperty('unmappedSkus', JSON.stringify(list.slice(0, UNMAPPED_SKU_CAP)));
  } catch (e) { /* never let bookkeeping break a scan */ }
}

// Shared "new SKU" detector for the line-item parsers. ADDITIVE — call it AFTER
// the existing price-capture loop; it never touches capture. For each parsed
// invoice line, `matched(item)` returns true when the line corresponds to a
// tracked cell (checked against the supplier's map directly, so already-captured
// items don't falsely flag). Anything unmatched (and not in `ignore`) is recorded
// as an unmapped SKU. Only wire this into suppliers whose invoice lines are mostly
// trackable ingredients — NOT supermarket receipts (Woolies) where most lines are
// untracked, and NOT the fixed-product coffee parsers with messy OCR.
function recordUnmappedItems_(supplier, items, matched, log, ignore) {
  (items || []).forEach(function (item) {
    const desc = String(item.description || item.itemCode || '').trim();
    if (desc.length < 4) return;
    if (matched(item)) return;
    if (ignore && matchesAny(desc, ignore)) { log.push('  IGNORED (' + supplier + '): ' + desc); return; }
    log.push('  NEW SKU (' + supplier + '): ' + desc + ' $' + item.unitPrice);
    recordUnmappedSku_(supplier, desc, item.unitPrice, item.itemCode);
  });
}

// One-shot: wipe all stored unmapped SKUs. Run after a parser change (e.g. the
// 5Ways code→name enrichment) so stale entries don't linger out their TTL next to
// the new ones. Next scan + syncDriftToNotion() repopulates cleanly.
function clearUnmappedSkus() {
  PropertiesService.getScriptProperties().deleteProperty('unmappedSkus');
  Logger.log('Cleared all stored unmapped SKUs.');
}

function collectUnmappedSkus_() {
  try {
    const list   = JSON.parse(PropertiesService.getScriptProperties().getProperty('unmappedSkus') || '[]');
    const cutoff = Date.now() - UNMAPPED_SKU_TTL_DAYS * 86400000;
    return list.filter(function(s) {
      return new Date(s.date).getTime() >= cutoff && !newSkuIgnored_(s.supplier, s.description, s.code);
    });
  } catch (e) { return []; }
}

// Drop a SKU from the unmapped cache the moment it's added as a tracked
// ingredient — so its "NEW SKU" badge clears on the next sync instead of
// lingering out the 14-day TTL. Called by addCustomIngredient_. Matches on the
// stored sig; falls back to a supplier+description match if no sig was passed.
function removeUnmappedSku_(sig, supplier, description) {
  try {
    const props = PropertiesService.getScriptProperties();
    let list = JSON.parse(props.getProperty('unmappedSkus') || '[]');
    const target = sig ? String(sig).toUpperCase()
      : (supplier && description ? (supplier + '|' + String(description).substring(0, 40)).toUpperCase() : '');
    if (!target) return false;
    const before = list.length;
    list = list.filter(function(s) { return s.sig !== target; });
    if (list.length === before) return false;
    props.setProperty('unmappedSkus', JSON.stringify(list));
    return true;
  } catch (e) { return false; }
}

// Maps tracked sheet cells to ingredient keys used by SyncIngredientPrices.gs.
// Used by the TIGEROS Supplier Prices widget to render drift badges on the
// matching ingredient card. Cells with no obvious match are null — they still
// appear in the drift JSON for future use, just without a visual badge.
const CELL_TO_INGREDIENT_KEY = {
  // COFFEE sheet — keys must match SyncIngredientPrices.js coffeeIngredients
  B5:  'coffee_beans',         // GG Espresso 1KG (Seven Seeds)
  B6:  'chocolate',            // Mörk Dark Chocolate 1KG
  B7:  'chai',                 // Fly High Chai (Seven Seeds)
  B8:  'fbomb',                // F.Bomb Filter Blend 1KG (Seven Seeds)
  B9:  'decaf_beans',          // La Serrania Decaf 1KG (Seven Seeds)
  B10: 'matcha',               // Matsu Matcha 500G
  D5:  'sungold_jersey_fc',    // Sungold Jersey FC 2LT
  D6:  'sungold_lowfat',       // Sungold Lowfat 2LT
  D7:  'happy_soy',            // Happy Happy Soy Boy 6L
  D8:  'alt_dairy_oat',        // Alternative Dairy Oat 12LT
  D9:  'alt_dairy_almond',     // Alternative Dairy Almond 12LT
  F6:  'honey',                // Honey Pure Blend 90/10 3KG (5Ways FHON3) — matcha; mirrors FOOD R14
  F5:  'bundaberg_raw_sugar',  // Bundaberg Raw Sugar 15KG
  H5:  'cup_small_6oz',        // Planetware 6oz Slim Cup /1000
  H6:  'cup_large_12oz',       // Planetware 12oz Slim Cup /1000
  H7:  'lid_hot',              // Planetware Hot Lid /1000
  H8:  'cup_detpak_16oz',      // G'Day Tiger clear 16oz cup /1000 (5Ways DGTCC)
  H9:  'lid_sipper',           // Trio Sipper Lid /1000
  H10: 'straw',                // Trio Paper Straw 2500
  // FOOD sheet
  R12: 'sungold_jersey_fc',    // Sungold FC 2LT cross-write — same ingredient as D5
  N12: 'dvdl_thick_cream',     // DVDL Thick Cream 3LT — Redi Milk cross-write from D10
  R14: 'honey',                // Honey Pure Blend 90/10 3KG (5Ways FHON3) — kitchen + matcha
  R15: 'pinenuts',             // Pinenuts Kernel 1KG (5Ways)
  R17: 'fryer_oil',            // Fryer Oil Cottonseed 20L (5Ways SCO / OCO20)
  // Sheet-qualified keys, for cells used on BOTH sheets (H10 is straws on COFFEE, fennel on FOOD).
  'FOOD:H10': 'fennel',        // Fennel /each (Sciclunas)
  'FOOD:H19': 'cucumber',      // Cucumber /each (Sciclunas)
};

// Ingredient key for a sheet's cell: the sheet-qualified entry first; the plain cell entry
// only when no other sheet tracks the same cell (so FOOD H10 never badges the straws card).
function cellIngredientKey_(sheetName, cell) {
  const q = CELL_TO_INGREDIENT_KEY[sheetName + ':' + cell];
  if (q) return q;
  // Plain entries are coffee-side for shared cells (H10 = straws), so a FOOD cell that
  // COFFEE also tracks needs its own 'FOOD:<cell>' entry above to get a badge.
  if (sheetName === SHEET_FOOD && COFFEE_CELL_META[cell]) return null;
  return CELL_TO_INGREDIENT_KEY[cell] || null;
}

// Compute severity tier from days-stale vs expected refresh window.
function driftSeverity_(daysStale, refreshDays) {
  if (daysStale >= refreshDays * 2) return 'red';
  if (daysStale >= refreshDays * 1.5) return 'amber';
  return 'yellow'; // just past expected refresh
}

// checkPriceDrift — diagnostic. Run from Apps Script editor anytime OR via
// syncDriftToNotion() on a weekly trigger. Flags cells that haven't been
// updated in longer than their refreshDays window. Most common cause: supplier
// renamed the SKU and the parser silently stopped matching.
//
// Returns structured warnings array:
//   [{ cell, label, daysStale, refreshDays, severity, ingredientKey, neverSeen }]
// severity is one of: 'yellow' (just over), 'amber' (1.5×), 'red' (2×+).
// neverSeen=true means no successful invoice capture has ever stamped this cell.
function checkPriceDrift() {
  const props = PropertiesService.getScriptProperties();
  const now   = Date.now();
  const warnings = [];

  // Each sheet checked against its own table — merging them let FOOD H10 (fennel)
  // overwrite COFFEE H10 (paper straws).
  const tables = [[SHEET_COFFEE, COFFEE_CELL_META], [SHEET_FOOD, FOOD_CELL_META]];
  let tracked = 0;
  for (const [sheetName, metaTable] of tables) for (const cell in metaTable) {
    tracked++;
    const m = metaTable[cell];
    if (m.manual) continue;  // cell is maintained manually — skip drift check
    const seenStr = cellLastSeen_(props, sheetName, cell);
    const ingredientKey = cellIngredientKey_(sheetName, cell);

    if (!seenStr) {
      warnings.push({
        cell: cell,
        sheet: sheetName,
        label: m.label,
        daysStale: null,
        refreshDays: m.refreshDays,
        severity: 'red',
        ingredientKey: ingredientKey,
        neverSeen: true,
      });
      continue;
    }
    const ageDays = Math.round((now - parseInt(seenStr)) / (1000 * 60 * 60 * 24));
    if (ageDays > m.refreshDays) {
      warnings.push({
        cell: cell,
        sheet: sheetName,
        label: m.label,
        daysStale: ageDays,
        refreshDays: m.refreshDays,
        severity: driftSeverity_(ageDays, m.refreshDays),
        ingredientKey: ingredientKey,
        neverSeen: false,
      });
    }
  }

  // Preserve existing log output for backwards compat and Apps Script editor use.
  if (warnings.length === 0) {
    Logger.log(`Price drift check: OK — all ${tracked} tracked cells within refresh windows.`);
  } else {
    const lines = warnings.map(function(w) {
      if (w.neverSeen) return `${w.sheet} ${w.cell} [${w.label}]: NEVER updated by scanner (manual entry only?)`;
      return `${w.sheet} ${w.cell} [${w.label}]: ${w.daysStale}d stale (expected refresh within ${w.refreshDays}d, severity=${w.severity}) — supplier may have renamed SKU`;
    });
    Logger.log('Price drift check: ' + warnings.length + ' warning(s):\n  ' + lines.join('\n  '));
  }
  return warnings;
}

// ─── PRICE DRIFT → NOTION SYNC ────────────────────────────────────────────────
// Writes the structured output of checkPriceDrift() to the TIGEROS Notion OS
// page as a JSON code block tagged `price_drift_warnings`. The TIGEROS widget
// reads this block via /api/price-drift and renders inline badges on the
// affected ingredient cards. Same chunked-rich_text pattern as
// SyncIngredientPrices.gs.
//
// Constants reused via Apps Script's flat namespace:
//   SIP_NOTION_API_KEY, SIP_NOTION_PAGE_ID  (defined in SyncIngredientPrices.gs)

function syncDriftToNotion() {
  const warnings    = checkPriceDrift();
  const packChanges = collectPackChanges_();
  const unmapped    = collectUnmappedSkus_();
  let layoutWarnings = [];
  try { layoutWarnings = ihCollectWarnings_(); } catch (e) { Logger.log('ihCollectWarnings_ failed: ' + e.message); }
  const payload = {
    type: 'price_drift_warnings',
    updated: new Date().toISOString(),
    warnings: warnings,
    packChanges: packChanges,
    unmappedSkus: unmapped,
    layoutWarnings: layoutWarnings,
  };
  driftWriteToNotion_(payload);
  Logger.log('Drift sync → Notion: ' + warnings.length + ' drift, ' +
             packChanges.length + ' pack change(s), ' + unmapped.length + ' unmapped SKU(s).');
}

function driftWriteToNotion_(payload) {
  const json = JSON.stringify(payload);
  const headers = {
    'Authorization': 'Bearer ' + SIP_NOTION_API_KEY,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json',
  };

  // Find existing price_drift_warnings block on the page.
  let allBlocks = [];
  let cursor = null;
  do {
    let url = 'https://api.notion.com/v1/blocks/' + SIP_NOTION_PAGE_ID + '/children?page_size=100';
    if (cursor) url += '&start_cursor=' + cursor;
    const res  = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
    const data = JSON.parse(res.getContentText());
    allBlocks  = allBlocks.concat(data.results || []);
    cursor     = data.has_more ? data.next_cursor : null;
  } while (cursor);

  const existingBlock = allBlocks.find(function(b) {
    if (b.type !== 'code') return false;
    const text = (b.code && b.code.rich_text || []).map(function(r) { return r.plain_text; }).join('');
    return text.indexOf('"price_drift_warnings"') !== -1;
  });

  // Same 2000-char rich_text chunking as ingredient_prices.
  const chunks = [];
  for (let i = 0; i < json.length; i += 1900) {
    chunks.push({ type: 'text', text: { content: json.slice(i, i + 1900) } });
  }

  const blockBody = JSON.stringify({
    type: 'code',
    code: {
      language: 'json',
      rich_text: chunks,
    },
  });

  if (existingBlock) {
    UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + existingBlock.id, {
      method: 'PATCH',
      headers: headers,
      payload: blockBody,
      muteHttpExceptions: true,
    });
  } else {
    UrlFetchApp.fetch('https://api.notion.com/v1/blocks/' + SIP_NOTION_PAGE_ID + '/children', {
      method: 'PATCH',
      headers: headers,
      payload: JSON.stringify({ children: [JSON.parse(blockBody)] }),
      muteHttpExceptions: true,
    });
  }
}

// Run once to set up the weekly drift sync (Mondays ~7am).
function createDriftSyncTrigger() {
  ScriptApp.newTrigger('syncDriftToNotion')
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.MONDAY)
    .atHour(7)
    .create();
  Logger.log('Weekly drift sync trigger created (Mondays 7am).');
}

// updateIfChanged — writes to a specific cell address in a known sheet
function updateIfChanged(sheet, cell, newPrice, label, log) {
  if (newPrice === null || isNaN(newPrice) || newPrice <= 0) {
    if (log) log.push(`  SKIP ${cell} [${label}]: invalid price (${newPrice})`);
    return false;
  }
  const current = parseFloat(sheet.getRange(cell).getValue()) || 0;
  if (Math.abs(current - newPrice) < 0.005) return false;
  sheet.getRange(cell).setValue(newPrice).setNumberFormat('$#,##0.00');
  SpreadsheetApp.flush();
  if (log) log.push(`  ✔ ${cell} [${label}]: $${current} → $${newPrice}`);
  return true;
}

// updateSheetPrice_ — searches BOTH sheets by label text (used for newer/simpler suppliers)
// Updates ALL matching rows (handles same ingredient appearing in Food + Coffee sheets).
function updateSheetPrice_(searchText, newPrice, label, log) {
  const upper = searchText.toUpperCase();
  let updated = false;

  for (const ssId of [SS_FOOD, SS_COFFEE]) {
    try {
      const ss     = SpreadsheetApp.openById(ssId);
      const ssName = ss.getName();
      for (const sheet of ss.getSheets()) {
        const data = sheet.getDataRange().getValues();
        for (let r = 0; r < data.length; r++) {
          for (let c = 0; c < data[r].length; c++) {
            if (!String(data[r][c]).toUpperCase().includes(upper)) continue;
            for (let pc = c + 1; pc < data[r].length; pc++) {
              const val = data[r][pc];
              if (typeof val !== 'number' || val <= 0) continue;
              if (Math.abs(val - newPrice) < 0.02) {
                if (log) log.push(`  [${label}] unchanged at $${newPrice} (${ssName} › ${sheet.getName()})`);
              } else {
                if (log) log.push(`  [${label}] $${val} → $${newPrice} (${ssName} › ${sheet.getName()}, R${r+1}C${pc+1})`);
                sheet.getRange(r + 1, pc + 1).setValue(newPrice);
                SpreadsheetApp.flush();
                updated = true;
              }
              break; // first number in row after label = the price cell
            }
          }
        }
      }
    } catch(e) {
      if (log) log.push(`  [${label}] error searching ${ssId}: ${e}`);
    }
  }

  if (!updated && log) log.push(`  [${label}] "${searchText}" not found in either spreadsheet`);
  return updated;
}

// ─── PDF EXTRACTION ───────────────────────────────────────────────────────────

// Extract text from a Drive PDF (converts to temporary Google Doc, reads, deletes)
function extractPdfText(fileId) {
  let tmp;
  if (scanOverBudget_()) return '';
  const t0 = Date.now();
  try {
    Utilities.sleep(1500); // throttle OCR — avoids Drive rate-limit errors
    tmp = Drive.Files.copy(
      { title: '_tmp_scan_' + fileId, mimeType: 'application/vnd.google-apps.document' },
      fileId
    );
    return DocumentApp.openById(tmp.id).getBody().getText();
  } catch(e) {
    Logger.log('extractPdfText failed for ' + fileId + ': ' + e.message);
    return '';
  } finally {
    if (tmp && tmp.id) try { Drive.Files.remove(tmp.id); } catch(e2) {}
    if (Date.now() - t0 > 30000) Logger.log('[' + scanElapsed_() + 's] slow PDF (' + Math.round((Date.now() - t0) / 1000) + 's): ' + fileId);
  }
}

// Extract text from a Gmail PDF blob
function extractPdfTextFromBlob_(blob) {
  let tempId = null, docId = null;
  if (scanOverBudget_()) return '';
  const t0 = Date.now();
  try {
    blob.setName('_tmp_scan_' + Date.now() + '.pdf');
    const tempFile = DriveApp.createFile(blob);
    tempId = tempFile.getId();
    const converted = Drive.Files.copy(
      { title: '_tmp_scan_doc_' + Date.now(), mimeType: 'application/vnd.google-apps.document' },
      tempId, { ocr: true, ocrLanguage: 'en' }
    );
    docId = converted.id;
    return DocumentApp.openById(docId).getBody().getText();
  } catch(e) {
    Logger.log('extractPdfTextFromBlob_ error: ' + e.message);
    return '';
  } finally {
    if (tempId) try { Drive.Files.remove(tempId); } catch(e2) {}
    if (docId)  try { Drive.Files.remove(docId);  } catch(e2) {}
    if (Date.now() - t0 > 30000) Logger.log('[' + scanElapsed_() + 's] slow Gmail PDF (' + Math.round((Date.now() - t0) / 1000) + 's)');
  }
}

// Get first PDF blob from a Gmail message
function getPdfBlob_(message) {
  const atts = message.getAttachments();
  const att  = atts.find(a => a.getContentType() === 'application/pdf' ||
                               a.getContentType() === 'application/octet-stream' ||
                               a.getName().toLowerCase().endsWith('.pdf'));
  return att ? att.copyBlob() : null;
}

// ─── EXTRACT HELPERS (simple Drive suppliers) ─────────────────────────────────

function firstDecimal_(text, anchorPattern) {
  const m = text.match(new RegExp(anchorPattern.source + '[\\s\\S]*?(\\d+\\.\\d{2})', anchorPattern.flags));
  return m ? parseFloat(m[1]) : null;
}

function threeDecimalMiddle_(text, anchorPattern) {
  const m = text.match(new RegExp(
    anchorPattern.source + '[\\s\\S]*?(\\d+\\.\\d{2})\\s+(\\d+\\.\\d{2})\\s+(\\d+\\.\\d{2})',
    anchorPattern.flags
  ));
  return m ? parseFloat(m[2]) : null;
}

function isValidPrice_(price) {
  return price !== null && !isNaN(price) && price > 0;
}

// ─── SHARED HELPERS ───────────────────────────────────────────────────────────

function r2(n) { return Math.round(n * 100) / 100; }

function matchesAny(text, keywords) {
  const up = (text || '').toUpperCase();
  return keywords.some(k => up.includes(k.toUpperCase()));
}

// ─── SCAN HISTORY ─────────────────────────────────────────────────────────────

function getLastScanTime() {
  const stored = PropertiesService.getScriptProperties().getProperty('invoiceLastScan');
  if (!stored) {
    const d = new Date(); d.setDate(d.getDate() - FALLBACK_DAYS); return d;
  }
  return new Date(parseInt(stored));
}

function setLastScanTime() {
  PropertiesService.getScriptProperties().setProperty('invoiceLastScan', Date.now().toString());
}

function resetScanHistory() {
  PropertiesService.getScriptProperties().deleteProperty('invoiceLastScan');
  Logger.log('Scan history reset — next run will process last ' + FALLBACK_DAYS + ' days.');
}

// ─── DRIVE HELPERS ────────────────────────────────────────────────────────────

// Get PDFs from a folder ID, sorted oldest→newest (so latest invoice wins on duplicate)
// Saved invoices are named "YYYY-MM-DD — Supplier — …" with the INVOICE date.
// Old invoices back-filled into Drive (Dec 2026: 600+ Noisette PDFs from 2025)
// land after the cutoff but must not be OCR'd — or overwrite current prices.
// So: skip a file whose name date is more than PDF_NAME_GRACE_DAYS before the
// cutoff (the grace allows invoices filed a few weeks late), and process files
// in invoice-date order so the latest invoice always wins.
const PDF_NAME_GRACE_DAYS = 21;
function pdfNameDate_(name) { const m = String(name || '').match(/^(\d{4}-\d{2}-\d{2})/); return m ? m[1] : ''; }
function pdfTooOld_(f, cutoff) {
  const d = pdfNameDate_(f.getName());
  if (!d) return false;
  const floor = Utilities.formatDate(new Date(cutoff.getTime() - PDF_NAME_GRACE_DAYS * 86400000), 'Australia/Melbourne', 'yyyy-MM-dd');
  return d < floor;
}
function pdfOrder_(a, b) {
  const da = pdfNameDate_(a.getName()), db = pdfNameDate_(b.getName());
  if (da && db && da !== db) return da < db ? -1 : 1;
  return a.getLastUpdated() - b.getLastUpdated();
}

function getSortedPdfs(folderId, nameFilter, cutoff) {
  const folder  = DriveApp.getFolderById(folderId);
  const iter    = folder.getFilesByType('application/pdf');
  const bucket  = [];
  while (iter.hasNext()) {
    const f = iter.next();
    if (f.getLastUpdated() < cutoff || pdfTooOld_(f, cutoff)) continue;
    if (nameFilter && !f.getName().includes(nameFilter)) { ihNoteSkippedFile_(folderId, f.getName()); continue; }
    bucket.push(f);
  }
  bucket.sort(pdfOrder_);
  return bucket;
}

// Same as getSortedPdfs but recurses one level into subfolders.
// Use this for suppliers saved via SaveInvoicesToDrive (year-subfolder structure).
function getSortedPdfsDeep(folderId, nameFilter, cutoff) {
  const root   = DriveApp.getFolderById(folderId);
  const bucket = [];

  function collectFrom(folder) {
    const files = folder.getFilesByType('application/pdf');
    while (files.hasNext()) {
      const f = files.next();
      if (f.getLastUpdated() < cutoff || pdfTooOld_(f, cutoff)) continue;
      if (nameFilter && !f.getName().includes(nameFilter)) { ihNoteSkippedFile_(folderId, f.getName()); continue; }
      bucket.push(f);
    }
  }

  collectFrom(root);
  const subs = root.getFolders();
  while (subs.hasNext()) collectFrom(subs.next());

  bucket.sort(pdfOrder_);
  return bucket;
}

// Get PDFs from a folder object (for newer suppliers using folder names)
function getRecentPDFs_(folder, cutoff) {
  const results = [];
  const files   = folder.getFilesByType(MimeType.PDF);
  while (files.hasNext()) { const f = files.next(); if (f.getLastUpdated() >= cutoff && !pdfTooOld_(f, cutoff)) results.push(f); }
  const subs = folder.getFolders();
  while (subs.hasNext()) {
    const sub = subs.next(); const sf = sub.getFilesByType(MimeType.PDF);
    while (sf.hasNext()) { const f = sf.next(); if (f.getLastUpdated() >= cutoff && !pdfTooOld_(f, cutoff)) results.push(f); }
  }
  return results.sort(pdfOrder_);
}

function getDriveFolder_(name) {
  const f = DriveApp.getFoldersByName(name); return f.hasNext() ? f.next() : null;
}

function getFolderByName_(parent, name) {
  const f = parent.getFoldersByName(name); return f.hasNext() ? f.next() : null;
}

// ─── TRIGGER SETUP ────────────────────────────────────────────────────────────
// Run createScanTrigger() once. Deletes any existing scanAllSuppliers / scanInvoices
// / scanAllInvoices triggers first, so it's safe to re-run.

function createScanTrigger() {
  const toRemove = ['scanAllSuppliers', 'scanInvoices', 'scanAllInvoices', 'scanCoffeeInvoices'];
  ScriptApp.getProjectTriggers()
    .filter(t => toRemove.includes(t.getHandlerFunction()))
    .forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('scanAllSuppliers').timeBased().everyHours(1).create();
  Logger.log('Trigger created: scanAllSuppliers runs every hour.');
}

// ─── SHEET SETUP ──────────────────────────────────────────────────────────────
// Run addCandiedBakeryPriceRows() ONCE to add new bakery items to FOOD price table.
// ⚠ Confirm B9, B10, B11 are empty in column B before running.
// ⚠ Uncomment Brownie Slab extractor in SIMPLE_DRIVE_SUPPLIERS once pricing unit confirmed.

function addCandiedBakeryPriceRows() {
  const ss     = SpreadsheetApp.openById(SS_FOOD);
  const sheets = ss.getSheets();
  let sheet    = null;
  for (const s of sheets) {
    const data = s.getDataRange().getValues();
    if (data.some(row => row.some(cell => String(cell).toUpperCase().includes('DENCH SOURDOUGH')))) {
      sheet = s; break;
    }
  }
  if (!sheet) { Logger.log('ERROR: Could not find FOOD price table sheet (searched for DENCH SOURDOUGH)'); return; }

  sheet.getRange('B9').setValue('CHOC MARSHMALLOW COOKIE (UNIT) (B9)');
  sheet.getRange('B10').setValue('BROWNIE SLAB (UNIT) (B10)');
  sheet.getRange('B11').setValue('CANDIED PIE (UNIT) (B11)');
  SpreadsheetApp.flush();
  Logger.log(`Rows added to "${sheet.getName()}": B9 Choc Marshmallow, B10 Brownie Slab, B11 Candied Pie`);
  Logger.log('Prices blank — scanner will populate on next Candied Bakery invoice.');
}

// ─── DIAGNOSTICS ──────────────────────────────────────────────────────────────

function debugSheetLabels() {
  const targets = [
    'ALTERNATIVE DAIRY', 'HAPPY HAPPY SOY', 'SUNGOLD',
    'GOLDEN GATE', 'F BOMB', 'JNR DARK', 'MORK', 'MÖRK',
    'NAPKIN', 'WHITE/BROWN TRAY', 'CIABATTA', 'SAUERKRAUT',
    'CHICKEN', 'MCLURES', 'CROISSANT', 'CHOC MARSHMALLOW', 'BROWNIE', 'CANDIED PIE'
  ];
  for (const ssId of [SS_FOOD, SS_COFFEE]) {
    const ss = SpreadsheetApp.openById(ssId);
    Logger.log(`\n=== ${ss.getName()} ===`);
    Logger.log('Sheets: ' + ss.getSheets().map(s => s.getName()).join(', '));
    for (const sheet of ss.getSheets()) {
      const data = sheet.getDataRange().getValues();
      for (let r = 0; r < data.length; r++) {
        for (let c = 0; c < data[r].length; c++) {
          const val = String(data[r][c]).toUpperCase();
          for (const t of targets) {
            if (val.includes(t.toUpperCase()))
              Logger.log(`  FOUND [${sheet.getName()} R${r+1}C${c+1}] "${data[r][c]}"`);
          }
        }
      }
    }
  }
  Logger.log('\nSearch complete.');
}

// ─── SQUARE → SPREADSHEET RETAIL PRICE SYNC ──────────────────────────────────
// Pulls live retail prices from Square and writes to FOOD sheet "Retail Price" rows.
// Run syncSquarePricesToSheet() manually or set a separate trigger.
//
// SETUP: Project Settings → Script Properties → SQUARE_ACCESS_TOKEN = <token>

const SQUARE_MODIFIER_LIST_ID = 'EOKJLY2L367QS3OAPDLTTA4F';

const SQUARE_RETAIL_MAP = [
  { recipe: 'H+C CROISSANT',                   squareItem: 'Filled Croissant', variation: null, modifier: null,            cell: 'F60'  },
  { recipe: 'H+C SANDWICH',                    squareItem: 'H+C',              variation: null, modifier: null,            cell: 'F114' },
  { recipe: 'H+C SANDWICH (TIGER STYLE)',       squareItem: 'H+C',              variation: null, modifier: 'TIGER STYLE',  cell: 'F140' },
  { recipe: 'CAPONATA SANDWICH',               squareItem: 'Caponata',         variation: null, modifier: null,            cell: 'F167' },
  { recipe: 'CAPONATA SANDWICH (WITH CHEESE)',  squareItem: 'Caponata',         variation: null, modifier: 'Add Cheese',   cell: 'F195' },
  { recipe: 'MUSHROOM SANDWICH',               squareItem: 'Mushroom',         variation: null, modifier: null,            cell: 'F223' },
  { recipe: 'TUNA SANDWICH',                   squareItem: 'Tuna',             variation: null, modifier: null,            cell: 'F251' },
  { recipe: 'SALAMI PANINI',                   squareItem: 'Autogrill',        variation: 'Salami', modifier: null,        cell: 'F88'  },
  { recipe: 'CHICKEN SCHNITTA',                squareItem: 'Schnitta',         variation: null, modifier: null,            cell: 'F307' },
  { recipe: 'BEEF SANDWICH',                   squareItem: 'Beef',             variation: null, modifier: null,            cell: 'F279' },
  { recipe: 'BANANA BREAD',                    squareItem: 'Banana Bread',     variation: null, modifier: null,            cell: 'F333' },
];

function syncSquarePricesToSheet() {
  const token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
  if (!token) { Logger.log('ERROR: SQUARE_ACCESS_TOKEN not set in Script Properties.'); return; }

  const ss    = SpreadsheetApp.openById(SS_FOOD);
  const sheet = ss.getSheetByName(SHEET_FOOD);
  if (!sheet) { Logger.log('ERROR: FOOD sheet not found'); return; }

  const log = ['=== syncSquarePricesToSheet() ' + new Date().toISOString() + ' ==='];

  const items          = squareFetchAllItems_(token, log);    if (!items) { Logger.log(log.join('\n')); return; }
  const modifierPrices = squareFetchModifierPrices_(token, SQUARE_MODIFIER_LIST_ID, log);
  log.push(`Fetched ${items.length} catalog items, ${Object.keys(modifierPrices).length} modifiers`);

  SQUARE_RETAIL_MAP.forEach(map => {
    try {
      const item = squareFindItem_(items, map.squareItem);
      if (!item) { log.push(`WARN: Square item not found for "${map.recipe}"`); return; }

      const baseCents = squareGetVariationPrice_(item, map.variation);
      if (baseCents === null) { log.push(`WARN: No variation price for "${map.recipe}"`); return; }

      let totalCents = baseCents;
      if (map.modifier) {
        const modKey = map.modifier.toUpperCase();
        let resolvedKey = (modKey in modifierPrices) ? modKey : null;
        if (!resolvedKey) {
          for (const k in modifierPrices) { if (k.indexOf(modKey) === 0) { resolvedKey = k; break; } }
        }
        if (!resolvedKey) { log.push(`WARN: Modifier "${map.modifier}" not found for "${map.recipe}"`); return; }
        totalCents += modifierPrices[resolvedKey];
      }

      updateIfChanged(sheet, map.cell, r2(totalCents / 100), 'Square: ' + map.recipe, log);
    } catch(e) { log.push('ERROR processing "' + map.recipe + '": ' + e.message); }
  });

  Logger.log(log.join('\n'));
}

function squareFetchAllItems_(token, log) {
  const items = []; let cursor = null;
  for (let page = 0; page < 10; page++) {
    const payload = { object_types: ['ITEM'], include_deleted_objects: false };
    if (cursor) payload.cursor = cursor;
    const resp = UrlFetchApp.fetch('https://connect.squareup.com/v2/catalog/search', {
      method: 'post', contentType: 'application/json',
      headers: { 'Authorization': 'Bearer ' + token, 'Square-Version': '2024-01-18' },
      payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      log.push('ERROR: Square catalog/search HTTP ' + resp.getResponseCode()); return null;
    }
    const data = JSON.parse(resp.getContentText());
    if (data.objects) data.objects.forEach(o => items.push(o));
    if (data.cursor) { cursor = data.cursor; } else { break; }
  }
  return items;
}

function squareFetchModifierPrices_(token, modifierListId, log) {
  const prices = {};
  const resp   = UrlFetchApp.fetch(`https://connect.squareup.com/v2/catalog/object/${modifierListId}`, {
    headers: { 'Authorization': 'Bearer ' + token, 'Square-Version': '2024-01-18' },
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) { log.push('WARN: Could not fetch modifier list'); return prices; }
  const data = JSON.parse(resp.getContentText());
  const mods = (data.object && data.object.modifier_list_data && data.object.modifier_list_data.modifiers) || [];
  mods.forEach(mod => {
    const name  = (mod.modifier_data && mod.modifier_data.name || '').toUpperCase();
    const cents = mod.modifier_data && mod.modifier_data.price_money && mod.modifier_data.price_money.amount || 0;
    if (name) prices[name] = cents;
  });
  return prices;
}

function squareFindItem_(items, squareItem) {
  const target = squareItem.toUpperCase();
  return items.find(obj => {
    const name = (obj.item_data && obj.item_data.name || '').toUpperCase();
    return name.includes(target) || target.includes(name);
  }) || null;
}

function squareGetVariationPrice_(item, variationName) {
  const variations = (item.item_data && item.item_data.variations) || [];
  if (variations.length === 0) return null;
  let variation;
  if (variationName) {
    variation = variations.find(v => {
      const name = (v.item_variation_data && v.item_variation_data.name || '').toUpperCase();
      return name.includes(variationName.toUpperCase());
    });
  }
  variation = variation || variations[0];
  const pm = variation && variation.item_variation_data && variation.item_variation_data.price_money;
  return pm ? pm.amount : null;
}