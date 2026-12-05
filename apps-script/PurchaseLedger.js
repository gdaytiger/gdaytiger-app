// ─────────────────────────────────────────────────────────────────────────────
//  PURCHASE LEDGER — what we actually BOUGHT, dated by the invoice itself.
//
//  Why: Xero has no supplier bills — COGS is coded straight off bank payments, so
//  Xero dates purchases when they're PAID (monthly statements, direct debits)
//  and carries no stock adjustment. That's why Xero GM swings 65%↔81% month to
//  month. Every supplier invoice already lands in Drive › "Supplier Invoices"
//  (SaveInvoicesToDrive.js), so we read the totals at source, by invoice date.
//
//  One row per invoice in the PURCHASES tab of the Food Costings sheet:
//    key | supplier | invoiceNo | invoiceDate | total(inc GST) | gst | exGst |
//    fileId | fileName | method | flag | scannedAt
//  Dedupe: by fileId (never re-OCR a file) AND by supplier+invoiceNo (suppliers
//  and our own forwards re-send old invoices — Mork/Matsu/Woolworths do).
//  Statements, order forms (Sciclunas POF = dup of the Fresho invoice), credit
//  notes and guides are skipped by filename, without OCR.
//
//  Publishes a `purchases` JSON block to the TIGEROS OS Notion page: ex-GST
//  purchases per Mon–Sun week (26 wks) and per calendar month (12 mths), by
//  supplier, plus flagged rows to check. Read by /api/weekly-flash.
//
//  Entry points:
//    runPurchaseLedger()      — hourly trigger; OCRs up to PL_BATCH new files then publishes.
//                               First runs work through the backlog from PL_START automatically.
//    dryRunPurchaseLedger()   — parse one month (PL_DRYRUN_MONTH) WITHOUT writing; logs every
//                               invoice + month total. Use to check parsers vs Xero.
//    installPurchaseLedger()  — installs the hourly trigger (idempotent).
//    printInvoiceText(fileId) — dump OCR text for one file when a parser needs work.
// ─────────────────────────────────────────────────────────────────────────────

var PL_ROOT_NAME    = 'Supplier Invoices';
var PL_SHEET        = 'PURCHASES';
var PL_START        = '2022-07-01';   // earliest invoice date we care about (FY23+ — covers the BAS review window)
var PL_BATCH        = 50;             // files OCR'd per run (≈4.5s each, stays under the 6-min limit)
var PL_GST_SHEET    = 'GST BY QUARTER';
var PL_KEY          = 'purchases';
var PL_DRYRUN_MONTH = '2026-10';
var PL_HEADERS = ['key', 'supplier', 'invoiceNo', 'invoiceDate', 'total', 'gst', 'exGst',
                  'fileId', 'fileName', 'method', 'flag', 'scannedAt'];

// Filenames that are never a purchase (checked before OCR).
var PL_SKIP_NAME = /statement|user guide|remittance|credit note|adjustment note|\bPOF\d|price ?list|catalogue|shipment-|packing ?slip|delivery ?docket/i;
// Stripe card receipts for Seven Seeds duplicate the Xero invoice — skip them (Woolworths "eReceipt" files are kept).
var PL_SKIP_RECEIPT = /— Seven Seeds Coffee — .*receipt/i;

// ── Parsing ──────────────────────────────────────────────────────────────────
// Pure functions (no Apps Script services) so they can be unit-tested in Node.

var PL_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

function plMoney_(s) { if (s == null) return null; var n = parseFloat(String(s).replace(/[$,\s]/g, '')); return isFinite(n) ? n : null; }
function plPad_(n) { return (n < 10 ? '0' : '') + n; }
function plYmd_(y, m, d) {
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  return y + '-' + plPad_(m) + '-' + plPad_(d);
}
// "28-OCT-2026", "28 Oct 2026", "31 October 2026", "26 Oct 26"
function plWordDate_(s) {
  var m = /(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{2,4})/.exec(s || '');
  if (!m) return null;
  var mon = PL_MONTHS[m[2].toLowerCase()];
  return mon ? plYmd_(parseInt(m[3], 10), mon, parseInt(m[1], 10)) : null;
}
// dd/mm/yyyy or dd/mm/yy (Australian order)
function plSlashDate_(s) {
  var m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s || '');
  return m ? plYmd_(parseInt(m[3], 10), parseInt(m[2], 10), parseInt(m[1], 10)) : null;
}
function plAllWordDates_(text) {
  var out = [], re = /\b(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{4}|\d{2})\b/g, m;
  while ((m = re.exec(text))) { var d = plWordDate_(m[0]); if (d) out.push(d); }
  return out;
}
function plFirst_(re, text) { var m = re.exec(text); return m ? m[1] : null; }
function plLast_(re, text) {
  var g = new RegExp(re.source, re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g'), m, last = null;
  while ((m = g.exec(text))) last = m[1];
  return last;
}
// Largest run of three consecutive amounts (optional $) where a + b = c — the
// invoice totals box (ex GST, GST, total). Balances never satisfy the identity.
function plExGstTotalTriple_(text) {
  var re = /\$?\s?([\d,]+\.\d{2})\s+\$?\s?([\d,]+\.\d{2})\s+\$?\s?([\d,]+\.\d{2})/g, m, best = null;
  while ((m = re.exec(text))) {
    var a = plMoney_(m[1]), b = plMoney_(m[2]), c = plMoney_(m[3]);
    if (c > 0 && b <= c * 0.1 + 0.01 && Math.abs(a + b - c) < 0.015 && (!best || c > best.total)) best = { ex: a, gst: b, total: c };
    re.lastIndex = m.index + 1;   // overlapping scan
  }
  return best;
}
// Sum of item lines ending "amount gst lineTotal" where amount + gst = lineTotal.
function plLineSum_(text) {
  var total = 0, gst = 0, n = 0;
  String(text).split(/\n/).forEach(function (line) {
    var m = /([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s*$/.exec(line);
    if (!m) return;
    var a = plMoney_(m[1]), b = plMoney_(m[2]), c = plMoney_(m[3]);
    if (Math.abs(a + b - c) < 0.015 && c > 0 && b <= c * 0.1 + 0.01) { total += c; gst += b; n++; }
  });
  return n ? { total: Math.round(total * 100) / 100, gst: Math.round(gst * 100) / 100, lines: n } : null;
}
// Redi Milk weekly total. Text extraction scrambles label/amount order, so use the
// arithmetic: taxable lines (small) + non-taxable lines = the week's total, and that
// total is printed several times. Pick the a + b = c triple whose c repeats most.
// Never the "amount now due" / aged balances (they don't satisfy the identity).
function plRediTotal_(t) {
  var amts = (String(t).match(/\$?[\d,]+\.\d{2}/g) || []).map(plMoney_).filter(function (x) { return x != null; });
  var count = {};
  amts.forEach(function (x) { var k = x.toFixed(2); count[k] = (count[k] || 0) + 1; });
  var best = null;
  for (var i = 0; i < amts.length; i++) for (var j = 0; j < amts.length; j++) {
    var a = amts[i], b = amts[j];
    if (i === j || a > b || a > 0.25 * (a + b)) continue;
    var c = Math.round((a + b) * 100) / 100, k = c.toFixed(2);
    if (!count[k]) continue;
    if (!best || count[k] > best.n || (count[k] === best.n && c > best.c)) best = { c: c, n: count[k] };
  }
  if (best) return best.c;
  return plMoney_(plFirst_(/Total For All Items[\d\s]*?\s([\d,]+\.\d{2})/i, t));
}
// GST fallback when a label/amount regex misses (Drive OCR can split or reorder
// the totals box): the money amount nearest any "GST" label that is a plausible
// GST figure (> 0 and no more than 1/11 of the invoice total).
function plGstNear_(t, total) {
  if (!total) return 0;
  var labels = [], re = /GST/gi, m;
  while ((m = re.exec(t))) labels.push(m.index);
  if (!labels.length) return 0;
  var best = null, mre = /\$?([\d,]+\.\d{2})/g;
  while ((m = mre.exec(t))) {
    var v = plMoney_(m[1]);
    var d = Math.min.apply(null, labels.map(function (i) { return Math.abs(i - m.index); }));
    if (v === 0 && d <= 120 && (!best || d < best.d)) { best = { v: 0, d: d }; continue; }   // explicit $0.00 GST wins if nearer
    if (v == null || v <= 0 || v > total / 11 + 0.02) continue;
    if (d <= 120 && (!best || d < best.d)) best = { v: v, d: d };
  }
  return best ? best.v : 0;
}
function plAnySlashDate_(t) { return plSlashDate_(plFirst_(/\b(\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2}))\b/, t)); }
// Largest of the first n amounts after a label (OCR can put the GST figure
// between "TOTAL AUD" and the total itself).
function plMaxAfter_(t, labelRe, n) {
  var m = labelRe.exec(t); if (!m) return null;
  var rest = t.slice(m.index + m[0].length), re = /([\d,]+\.\d{2})/g, a, out = [];
  while ((a = re.exec(rest)) && out.length < n) out.push(plMoney_(a[1]));
  return out.length ? Math.max.apply(null, out) : null;
}
function plEarliest_(dates) { return dates.length ? dates.slice().sort()[0] : null; }

// Supplier profiles. Each returns { invoiceNo, date, total (inc GST), gst }.
// Totals are always the INVOICE total, never "balance owing" (5Ways and Redi
// Milk print the running account balance on the same page).
var PL_XERO_STYLE = function (t) {   // Xero-generated: Seven Seeds, Dench, Little Bertha, Candied
  return {
    invoiceNo: plFirst_(/\b(INV-?\d+|OMI\d+|\d{5,6})\b(?![\d.])/, t.replace(/Invoice number/i, '')),
    // Issue date always precedes due date, so the earliest printed date is the issue date.
    date: plEarliest_(plAllWordDates_(t)),
    // 2025+ layout: "Total 2,683.00". 2023–24 layout: "TOTAL AUD" with the amount
    // somewhere after it (first 2-decimal number following the label).
    total: plMoney_(plLast_(/(?:^|\n|\s)Total\s+\$?([\d,]+\.\d{2})/, t))
        || plMaxAfter_(t, /TOTAL AUD/i, 2),
    gst: plMoney_(plFirst_(/(?:Includes GST 10% of|Total GST 10%|Total GST)\s+\$?([\d,]+\.\d{2})/i, t))
      || plMoney_(plFirst_(/(?:INCLUDES|TOTAL) GST 10%[\s\S]*?([\d,]+\.\d{2})/i, t)) || 0,
  };
};

var PL_PROFILES = {
  '5Ways Foodservice': function (t, name) {
    // OCR layout varies, so use invariants instead of label positions:
    //  (a) first run of three amounts where ex + GST = total (the totals box);
    //  (b) else the sum of item lines ending "amount gst lineTotal" (amount + gst = lineTotal).
    // The account balance ($5,367.13 etc.) never satisfies either.
    // Item lines also satisfy a + b = c, so the totals box is the LARGEST such
    // triple; prefer it when it's at least the line sum, else trust the line sum.
    var tri = plExGstTotalTriple_(t);
    var lines = plLineSum_(t);
    var useTri = tri && (!lines || tri.total >= lines.total - 0.02);
    var total = useTri ? tri.total : lines ? lines.total : null;
    var gst = useTri ? tri.gst : lines ? lines.gst : null;
    return {
      invoiceNo: plFirst_(/TAX INVOICE\s*-\s*(\d+)/i, name) || plFirst_(/\b(1\d{6})\b/, t),
      date: plWordDate_(plFirst_(/(\d{1,2}-[A-Za-z]{3}-\d{4})/, t)),
      total: total,
      gst: gst,
    };
  },
  'Sciclunas Wholesale': function (t, name) {
    return {
      invoiceNo: plFirst_(/FreshoInvoice(F\d+)/i, name) || plFirst_(/Invoice Number\s+(F\d+)/i, t),
      date: plWordDate_(plFirst_(/Invoice Date\s+(\d{1,2} \w{3,9} \d{4})/i, t)) || plEarliest_(plAllWordDates_(t)),
      total: plMoney_(plFirst_(/Total \(incl GST\)\s*\$?([\d,]+\.\d{2})/i, t)),
      gst: plMoney_(plFirst_(/GST \(\\?\*?\)\s*\$?([\d,]+\.\d{2})/i, t)) || 0,
    };
  },
  'Noisette': function (t, name) {
    return {
      invoiceNo: plFirst_(/(PSI\d+)/, name) || plFirst_(/(PSI\d+)/, t),
      date: plWordDate_(plFirst_(/Document Date\s+(\d{1,2} \w+ \d{4})/i, t)) || plEarliest_(plAllWordDates_(t)),
      total: plMoney_(plFirst_(/Total \(Inc GST\)\s*\$?([\d,]+\.\d{2})/i, t)),
      gst: plMoney_(plFirst_(/Total GST\s*\$?([\d,]+\.\d{2})/i, t)) || 0,
    };
  },
  'Redi Milk': function (t, name) {
    // 2022–early 2023 layout (service@redimilk.com.au, "Invoice for Period ending"):
    // Taxable Sales … Total $x + Non taxable Sales $y = the week's invoice.
    if (/Non taxable Sales/i.test(t) && /Period from/i.test(t)) {
      var tax = plMoney_(plFirst_(/Taxable Sales \(excl Adjustments\)\s*\$?[\d,]*\.?\d*\s*GST\s*\$?[\d,]+\.\d{2}\s*Total\s*\$?([\d,]+\.\d{2})/i, t)) || 0;
      var non = plMoney_(plFirst_(/Non taxable Sales \(excl Adjustments\)\s*\$?([\d,]+\.\d{2})/i, t));
      var d = plFirst_(/Invoice Date\s*(\d{2}-\d{2}-\d{4})/i, t);
      return {
        invoiceNo: plFirst_(/Invoice No\.?\s*(\d+)/i, t) || name,
        date: d ? plSlashDate_(d.replace(/-/g, '/')) : null,
        total: non != null ? Math.round((non + tax) * 100) / 100 : plMoney_(plFirst_(/Total Nett Sales\s*\$?([\d,]+\.\d{2})/i, t)),
        gst: plMoney_(plFirst_(/Taxable Sales \(excl Adjustments\)\s*\$?[\d,]+\.\d{2}\s*GST\s*\$?([\d,]+\.\d{2})/i, t)) || 0,
      };
    }
    var wk = /(\d{2}\/\d{2}\/\d{4})\s*-\s*(\d{2}\/\d{2}\/\d{4})/.exec(t);
    // Filename fallback: "Weekly Invoice  - 28Sep2026 - 04Oct2026.pdf" → week-ended 04Oct2026.
    var fn = /-\s*(\d{1,2})([A-Za-z]{3})(\d{4})\.pdf$/i.exec(name || '');
    var fnDate = fn ? plWordDate_(fn[1] + ' ' + fn[2] + ' ' + fn[3]) : null;
    return {
      invoiceNo: plFirst_(/\b(WK\d+(?:-\d+)?)/, t) || (fnDate ? 'WE-' + fnDate : name),
      date: (wk ? plSlashDate_(wk[2]) : null) || fnDate,   // week-ended date
      // Taxable + non-taxable lines = the week's total (holds on 2024 and 2026 layouts);
      // "Total For All Items" as a fallback. Never "amount now due" (includes prior weeks).
      total: plRediTotal_(t),
      gst: plMoney_(plFirst_(/GST Value Included:?\s*\$?([\d,]+\.\d{2})/i, t)) || 0,
    };
  },
  'Planetware': function (t, name) {
    return {
      invoiceNo: plFirst_(/\b(SI-\d+)/, t) || plFirst_(/(SO-\d+)/, name),
      date: plSlashDate_(plFirst_(/Invoice Date:?\s*(\d{1,2}\/\d{1,2}\/\d{4})/i, t)),
      total: plMoney_(plLast_(/(?:^|\s)Total\s+\$?([\d,]+\.\d{2})/, t)),
      gst: plMoney_(plFirst_(/Tax Total\s+\$?([\d,]+\.\d{2})/i, t)) || 0,
    };
  },
  'Mork Chocolate': function (t) { return PL_OMI_STYLE(t); },
  'Matsu Tea': function (t) { return PL_OMI_STYLE(t); },
  'Woolworths': function (t, name) {
    var d = plSlashDate_(plFirst_(/TRANS\s+\d+\s+[\d:]+\s+(\d{2}\/\d{2}\/\d{4})/i, t)) || plSlashDate_(plFirst_(/(\d{2}\/\d{2}\/\d{2,4})/, t));
    var trans = plFirst_(/TRANS\s+(\d+)/i, t);
    return {
      invoiceNo: trans && d ? d + '-' + trans : plFirst_(/(eReceipt_[^.]+)/, name),
      date: d,
      total: plMoney_(plFirst_(/(?:^|\s)TOTAL\s+\$([\d,]+\.\d{2})/, t)),
      gst: plMoney_(plFirst_(/TOTAL includes GST\s+\$([\d,]+\.\d{2})/i, t)) || 0,
    };
  },
  'PFD Foods': function (t) {
    // Sales Order (PFD emails the order, not the invoice). OCR scrambles the
    // label/value columns, so take the largest $ amount = order total inc GST.
    var amts = (t.match(/\$[\d,]+\.\d{2}/g) || []).map(plMoney_);
    return {
      invoiceNo: plFirst_(/\b(V[A-Z]\d{6})\b/, t),
      date: plEarliest_(plAllWordDates_(t)),
      total: amts.length ? Math.max.apply(null, amts) : null,
      gst: 0,   // chicken/meat GST-free; fuel levy GST is cents
    };
  },
  'Seven Seeds Coffee': PL_XERO_STYLE,
  'Dench Bakers': PL_XERO_STYLE,
  'Little Bertha': PL_XERO_STYLE,
  'Candied Bakery': PL_XERO_STYLE,
  'Yumbo Soda Co': PL_XERO_STYLE,
  'CF Coffee Company': PL_XERO_STYLE,
  'Small Batch Roasting Co': PL_XERO_STYLE,
  // QuickBooks invoices. Fresh produce — GST total is printed as A$0.00.
  'Four Seasons Fruit': function (t) {
    return {
      invoiceNo: plFirst_(/INVOICE NO\.?\s*(\d+)/i, t),
      date: plSlashDate_(plFirst_(/DATE\s+(\d{1,2}\/\d{1,2}\/\d{4})/i, t)),
      total: plMoney_(plFirst_(/(?<!SUB)(?<!GST )TOTAL\s+A?\$?([\d,]+\.\d{2})/i, t)),
      gst: plMoney_(plFirst_(/GST total\s+A?\$?([\d,]+\.\d{2})/i, t)) || 0,
    };
  },
};
// Mork / Matsu (same invoicing platform): labelled dd/mm/yyyy INVOICE DATE.
function PL_OMI_STYLE(t) {
  return {
    invoiceNo: plFirst_(/INVOICE NUMBER\s+(\S+)/i, t),
    date: plSlashDate_(plFirst_(/INVOICE DATE\s+(\d{1,2}\/\d{1,2}\/\d{4})/i, t)),
    total: plMoney_(plLast_(/(?:^|\s)Total\s+\$([\d,]+\.\d{2})/, t)),
    gst: plMoney_(plFirst_(/\\?\*GST\s+\$([\d,]+\.\d{2})/i, t)) || 0,
  };
}
// Anything else (Uncles, Assembly, Product Distribution, Trio, WF Plastics…):
// best-effort generic read, always flagged for a human check.
function PL_GENERIC(t, name) {
  t = String(t).replace(/\*/g, '');
  return {
    invoiceNo: plFirst_(/Invoice (?:No\.?|Number|#)[:\s]*([A-Z0-9-]{3,})/i, t) || name,
    date: plSlashDate_(plFirst_(/(?:Invoice |Issue |Order )?Date[:\s]*(\d{1,2}\/\d{1,2}\/\d{2,4})/i, t))
       || plEarliest_(plAllWordDates_(t)) || plAnySlashDate_(t),
    total: plMoney_(plLast_(/(?:Total AUD Incl\.? GST|Total(?: \(?inc(?:l\.?|luding)? GST\)?)?|Order Total)[:\s]+(?:A?\$)?([\d,]+\.\d{2})/i, t)),
    gst: plMoney_(plFirst_(/(?:Total GST|GST Total|Tax Total|10% GST|(?<!Excl\.? )GST)[:\s]+(?:A?\$)?([\d,]+\.\d{2})/i, t)) || 0,
  };
}

// Parse one invoice. Returns a ledger record (no fileId/scannedAt yet).
function plParse_(supplier, fileName, text) {
  // Any supplier invoicing through Fresho (Sciclunas, Uncles, Meatsmith…) shares one layout.
  var profile = PL_PROFILES[supplier] || (/FreshoInvoice/i.test(fileName || '') ? PL_PROFILES['Sciclunas Wholesale'] : null);
  var r = (profile || PL_GENERIC)(text || '', fileName || '');
  if (!r.gst && r.total && (!profile || profile === PL_XERO_STYLE) && /GST\s*(?:10\s*%|total)|total\s*GST|includes\s*GST/i.test(text || '')) r.gst = plGstNear_(text, r.total);
  var flags = [];
  if (/STATEMENT PERIOD|CUSTOMER STATEMENT/i.test(text || '') && !/TAX INVOICE/i.test(text || '')) { r.total = null; flags.push('statement'); }
  if (!profile) flags.push('generic parser');
  if (r.total == null) flags.push('no total');
  if (!r.date) flags.push('no date');
  if (r.total != null && r.gst != null && r.gst > r.total * 0.1 + 0.05) flags.push('GST > 1/11 of total');
  if (r.total != null && (r.total <= 0 || r.total > 20000)) flags.push('total out of range');
  var gst = r.gst || 0;
  return {
    supplier: supplier,
    invoiceNo: r.invoiceNo ? String(r.invoiceNo).trim() : '',
    invoiceDate: r.date || '',
    total: r.total,
    gst: gst,
    exGst: r.total != null ? Math.round((r.total - gst) * 100) / 100 : null,
    method: profile ? 'profile' : 'generic',
    flag: flags.join('; '),
  };
}

// "2026-10-28 — 5Ways Foodservice — TAX INVOICE - 1463669.pdf" → supplier.
function plSupplierFromName_(fileName, folderName) {
  var parts = String(fileName).split(' — ');
  return parts.length >= 3 ? parts[1].trim() : (folderName || 'Unknown');
}

// ── Apps Script side ─────────────────────────────────────────────────────────

function runPurchaseLedger() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { Logger.log('Ledger already running — skipping.'); return; }
  try { plRun_(); } finally { lock.releaseLock(); }
}

function plRun_() {
  var sheet = plSheet_();
  var known = plKnown_(sheet);
  var files = plCandidateFiles_(known.fileIds);
  var batch = files.slice(0, PL_BATCH);
  var rows = [], dup = 0;
  batch.forEach(function (f) {
    var rec = plScanFile_(f);
    var key = (rec.supplier + '|' + rec.invoiceNo).toUpperCase();
    if (rec.invoiceNo && known.keys[key]) { rec.flag = (rec.flag ? rec.flag + '; ' : '') + 'duplicate'; dup++; }
    else if (rec.invoiceNo) known.keys[key] = true;
    rows.push(plRow_(rec, key));
  });
  var fresh = plKnown_(sheet).fileIds;                 // guard against an overlapping run
  rows = rows.filter(function (r) { return !fresh[r[7]]; });
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, PL_HEADERS.length).setValues(rows);
  var queued = Math.max(0, files.length - batch.length);
  Logger.log('Purchase ledger: %s new file(s) scanned (%s duplicate), %s still queued.', rows.length, dup, queued);
  plPublish_();
  plSetCadence_(queued > 0 ? 'fast' : 'hourly');
}

// Every 10 min while there's a backlog, hourly once caught up.
function plSetCadence_(mode) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('PL_CADENCE') === mode) return;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runPurchaseLedger') ScriptApp.deleteTrigger(t);
  });
  var tb = ScriptApp.newTrigger('runPurchaseLedger').timeBased();
  (mode === 'fast' ? tb.everyMinutes(10) : tb.everyHours(1)).create();
  props.setProperty('PL_CADENCE', mode);
  Logger.log('Ledger cadence → %s', mode);
}

function dryRunPurchaseLedger() {
  var month = PL_DRYRUN_MONTH;
  // Only files SAVED in that month (keeps OCR under the 6-min limit). Old invoices
  // re-saved later are excluded here but are picked up by the real ledger run.
  var mStart = new Date(month + '-01T00:00:00+10:00');
  var mEnd = new Date(mStart.getTime()); mEnd.setMonth(mEnd.getMonth() + 1);
  var files = plCandidateFiles_({}).filter(function (f) { return f.getDateCreated() >= mStart && f.getDateCreated() < mEnd; });
  Logger.log('%s candidate file(s) saved in %s', files.length, month);
  var seen = {}, total = 0, gst = 0, bySup = {}, n = 0;
  var other = [];
  files.forEach(function (f) {
    var rec = plScanFile_(f);
    if (rec.flag && !/generic parser$/.test(rec.flag)) {
      Logger.log('⚠ %s → %s\n----- OCR TEXT (first 2500 chars) -----\n%s\n-----', f.getName(), rec.flag, (rec._text || '').slice(0, 2500));
    }
    if (rec.invoiceDate.slice(0, 7) !== month) { other.push(f.getName() + ' → ' + (rec.invoiceDate || 'NO DATE')); return; }
    var key = (rec.supplier + '|' + rec.invoiceNo).toUpperCase();
    if (rec.invoiceNo && seen[key]) { Logger.log('  DUP  %s', f.getName()); return; }
    seen[key] = true; n++;
    if (rec.exGst != null) { total += rec.exGst; gst += rec.gst; bySup[rec.supplier] = (bySup[rec.supplier] || 0) + rec.exGst; }
    Logger.log('%s | %s | %s | inc $%s | GST $%s | ex $%s %s', rec.invoiceDate, rec.supplier, rec.invoiceNo, rec.total, rec.gst, rec.exGst, rec.flag ? '⚠ ' + rec.flag : '');
  });
  Logger.log('— Not counted in %s (other month / undated):\n   %s', month, other.join('\n   '));
  Logger.log('— %s: %s invoices, $%s ex-GST (GST $%s)', month, n, Math.round(total * 100) / 100, Math.round(gst * 100) / 100);
  Object.keys(bySup).sort(function (a, b) { return bySup[b] - bySup[a]; })
    .forEach(function (s) { Logger.log('   %s  $%s', s, Math.round(bySup[s] * 100) / 100); });
}

function installPurchaseLedger() {
  PropertiesService.getScriptProperties().deleteProperty('PL_CADENCE');
  plSetCadence_('fast');   // drops to hourly by itself once the backlog is cleared
  Logger.log('runPurchaseLedger installed — every 10 min until caught up, then hourly.');
}

function printInvoiceText(fileId) {
  Logger.log(extractPdfText(fileId));
}

function plScanFile_(f) {
  var supplier = plSupplierFromName_(f.getName(), f.__folder);
  var text = extractPdfText(f.getId());   // ScanSuppliers.js — Drive OCR, throttled
  var rec = plParse_(supplier, f.getName(), text);
  if (!text) rec.flag = (rec.flag ? rec.flag + '; ' : '') + 'OCR failed';
  rec._text = text;                       // dry-run diagnostics only; not written
  rec.fileId = f.getId();
  rec.fileName = f.getName();
  return rec;
}

function plRow_(r, key) {
  return [key, r.supplier, r.invoiceNo, r.invoiceDate, r.total, r.gst, r.exGst,
          r.fileId, r.fileName, r.method, r.flag, new Date().toISOString()];
}

function plSheet_() {
  var ss = SpreadsheetApp.openById(SS_FOOD);
  var sh = ss.getSheetByName(PL_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PL_SHEET);
    sh.getRange(1, 1, 1, PL_HEADERS.length).setValues([PL_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function plKnown_(sheet) {
  var fileIds = {}, keys = {};
  var n = sheet.getLastRow() - 1;
  if (n > 0) {
    sheet.getRange(2, 1, n, PL_HEADERS.length).getValues().forEach(function (r) {
      if (r[7]) fileIds[r[7]] = true;
      if (r[2] && String(r[10]).indexOf('duplicate') < 0) keys[String(r[0]).toUpperCase()] = true;
    });
  }
  return { fileIds: fileIds, keys: keys };
}

// All invoice PDFs under the root (recursive), not yet scanned, oldest first.
function plCandidateFiles_(knownIds) {
  var it = DriveApp.getFoldersByName(PL_ROOT_NAME);
  if (!it.hasNext()) throw new Error('Drive folder "' + PL_ROOT_NAME + '" not found');
  var start = new Date(PL_START + 'T00:00:00+10:00');
  var out = [];
  (function walk(folder) {
    var files = folder.getFilesByType('application/pdf');
    while (files.hasNext()) {
      var f = files.next();
      if (knownIds[f.getId()]) continue;
      if (f.getDateCreated() < start) continue;          // saved before the ledger window
      if (PL_SKIP_NAME.test(f.getName()) || PL_SKIP_RECEIPT.test(f.getName())) continue;
      f.__folder = folder.getName();
      out.push(f);
    }
    var subs = folder.getFolders();
    while (subs.hasNext()) walk(subs.next());
  })(it.next());
  out.sort(function (a, b) { return a.getDateCreated() - b.getDateCreated(); });
  return out;
}

// ── Publish summary to Notion ────────────────────────────────────────────────
// Drop repeat rows: same Drive file scanned twice, or the same supplier invoice
// saved as two files. First occurrence wins.
function plDedupe_(rows) {
  var files = {}, keys = {};
  return rows.filter(function (r) {
    if (String(r[10] || '').indexOf('duplicate') >= 0) return false;
    if (r[7]) { if (files[r[7]]) return false; files[r[7]] = true; }
    if (r[2] && r[4] !== '') {
      var k = String(r[0]).toUpperCase() + '|' + Number(r[4]).toFixed(2);
      if (keys[k]) return false; keys[k] = true;
    }
    return true;
  });
}

// One-off cleanup: physically remove repeat rows from PURCHASES.
function dedupePurchaseLedger() {
  var sheet = plSheet_();
  var n = sheet.getLastRow() - 1;
  if (n <= 0) return;
  var rows = sheet.getRange(2, 1, n, PL_HEADERS.length).getValues();
  var keep = plDedupe_(rows);
  sheet.getRange(2, 1, n, PL_HEADERS.length).clearContent();
  if (keep.length) sheet.getRange(2, 1, keep.length, PL_HEADERS.length).setValues(keep);
  Logger.log('Removed %s repeat row(s); %s kept.', n - keep.length, keep.length);
  plPublish_();
}

function plPublish_() {
  var sheet = plSheet_();
  var n = sheet.getLastRow() - 1;
  var rows = plDedupe_(n > 0 ? sheet.getRange(2, 1, n, PL_HEADERS.length).getValues() : []);
  var weeks = {}, months = {}, flagged = [];
  rows.forEach(function (r) {
    var date = r[3] instanceof Date ? Utilities.formatDate(r[3], GM_TZ, 'yyyy-MM-dd') : String(r[3]);
    var flag = String(r[10] || '');
    if (flag.indexOf('duplicate') >= 0) return;
    var ex = Number(r[6]);
    if (!date || !isFinite(ex) || r[6] === '' || date < PL_START) {
      if (flag) flagged.push({ supplier: r[1], file: r[8], flag: flag });
      return;
    }
    if (flag) flagged.push({ supplier: r[1], file: r[8], date: date, exGst: ex, flag: flag });
    var wk = plMonday_(date), mo = date.slice(0, 7);
    [[weeks, wk], [months, mo]].forEach(function (p) {
      var b = p[0][p[1]] || (p[0][p[1]] = { exGst: 0, invoices: 0, bySupplier: {} });
      b.exGst += ex; b.invoices++;
      b.bySupplier[r[1]] = (b.bySupplier[r[1]] || 0) + ex;
    });
  });
  function pack(obj, keep) {
    return Object.keys(obj).sort().reverse().slice(0, keep).map(function (k) {
      var b = obj[k], sup = {};
      Object.keys(b.bySupplier).forEach(function (s) { sup[s] = r2(b.bySupplier[s]); });
      return { period: k, exGst: r2(b.exGst), invoices: b.invoices, bySupplier: sup };
    });
  }
  plWriteGstByQuarter_(rows);
  gmWriteBlockKey_(PL_KEY, {
    type: PL_KEY, updated: new Date().toISOString(),
    weeks: pack(weeks, 26), months: pack(months, 12),
    flagged: flagged.slice(-20), flaggedCount: flagged.length,
  });
}

function plMonday_(ymd) {
  var d = new Date(ymd + 'T12:00:00Z');
  var dow = (d.getUTCDay() + 6) % 7;   // 0 = Mon
  return new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
}

// ── GST BY QUARTER tab — evidence for the BAS review ─────────────────────────
// One row per BAS quarter × supplier: invoices, total inc GST, actual GST on the
// invoices, ex-GST. Quarters are by INVOICE date; the BAS uses the cash method
// (date paid), so a few invoices near quarter-end land in the next BAS — totals
// over a year line up. Duplicates and unread invoices are left out and counted.
function plWriteGstByQuarter_(rows) {
  var agg = {}, unread = {};
  rows.forEach(function (r) {
    var flag = String(r[10] || '');
    if (flag.indexOf('duplicate') >= 0) return;
    var date = r[3] instanceof Date ? Utilities.formatDate(r[3], GM_TZ, 'yyyy-MM-dd') : String(r[3]);
    var total = Number(r[4]), gst = Number(r[5]);
    if (!date || r[4] === '' || !isFinite(total)) { unread[r[1]] = (unread[r[1]] || 0) + 1; return; }
    if (date < PL_START) return;
    var q = plQuarter_(date), k = date.slice(0, 4) + '-Q' + Math.ceil(parseInt(date.slice(5, 7), 10) / 3) + '|' + r[1];   // chronological sort key
    var a = agg[k] || (agg[k] = { q: q, sup: r[1], n: 0, total: 0, gst: 0, flagged: 0 });
    a.n++; a.total += total; a.gst += isFinite(gst) ? gst : 0;
    if (flag) a.flagged++;
  });
  var keys = Object.keys(agg).sort();
  var out = [['BAS quarter', 'Supplier', 'Invoices', 'Total inc GST', 'GST on invoices', 'Ex GST', 'GST % of total', 'Flagged to check']];
  var lastQ = null, qt = null;
  function pushQuarterTotal() {
    if (!qt) return;
    out.push([qt.q, 'QUARTER TOTAL', qt.n, r2(qt.total), r2(qt.gst), r2(qt.total - qt.gst), qt.total ? r2(100 * qt.gst / qt.total) + '%' : '', qt.flagged]);
    out.push(['', '', '', '', '', '', '', '']);
  }
  keys.forEach(function (k) {
    var a = agg[k];
    if (a.q !== lastQ) { pushQuarterTotal(); qt = { q: a.q, n: 0, total: 0, gst: 0, flagged: 0 }; lastQ = a.q; }
    out.push([a.q, a.sup, a.n, r2(a.total), r2(a.gst), r2(a.total - a.gst), a.total ? r2(100 * a.gst / a.total) + '%' : '', a.flagged]);
    qt.n += a.n; qt.total += a.total; qt.gst += a.gst; qt.flagged += a.flagged;
  });
  pushQuarterTotal();
  var unreadList = Object.keys(unread).map(function (s) { return s + ' (' + unread[s] + ')'; }).join(', ');
  out.push(['Not read (no total/date — check in PURCHASES tab):', unreadList || 'none', '', '', '', '', '', '']);
  out.push(['Updated', new Date().toISOString(), '', '', '', '', '', '']);

  var ss = SpreadsheetApp.openById(SS_FOOD);
  var sh = ss.getSheetByName(PL_GST_SHEET) || ss.insertSheet(PL_GST_SHEET);
  sh.clearContents();
  sh.getRange(1, 1, out.length, 8).setValues(out);
  sh.getRange(1, 1, 1, 8).setFontWeight('bold');
  sh.setFrozenRows(1);
}

// '2025-10-14' → 'Oct–Dec 2025'
function plQuarter_(ymd) {
  var y = ymd.slice(0, 4), m = parseInt(ymd.slice(5, 7), 10);
  return ['Jan–Mar', 'Apr–Jun', 'Jul–Sep', 'Oct–Dec'][Math.floor((m - 1) / 3)] + ' ' + y;
}

// ── One-off: re-read suppliers whose rows were parsed wrongly ────────────────
// Deletes their rows from PURCHASES so the next ledger runs re-scan those files
// with the current parsers (cake/muffin GST, generic-parser suppliers).
var PL_RESCAN_SUPPLIERS = ['Candied Bakery', 'Little Bertha'];
function rescanPurchaseLedger() {
  var sheet = plSheet_();
  var n = sheet.getLastRow() - 1;
  if (n <= 0) return;
  var rows = sheet.getRange(2, 1, n, PL_HEADERS.length).getValues();
  var keep = rows.filter(function (r) {
    return PL_RESCAN_SUPPLIERS.indexOf(r[1]) < 0 && String(r[9]) !== 'generic';
  });
  sheet.getRange(2, 1, n, PL_HEADERS.length).clearContent();
  if (keep.length) sheet.getRange(2, 1, keep.length, PL_HEADERS.length).setValues(keep);
  Logger.log('Removed %s row(s) for re-scan; %s kept.', n - keep.length, keep.length);
  PropertiesService.getScriptProperties().deleteProperty('PL_CADENCE');
  plSetCadence_('fast');
}
