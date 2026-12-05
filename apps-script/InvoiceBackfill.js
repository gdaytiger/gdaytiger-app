// ─────────────────────────────────────────────────────────────────────────────
//  INVOICE BACKFILL — copy historical supplier invoices from Gmail into Drive
//  › "Supplier Invoices" so PurchaseLedger.js can read their real GST.
//
//  Why: the hourly saver (SaveInvoicesToDrive.js) only started in Apr 2026 and
//  looks back 7 days. Checking past BAS claims needs invoices back to Jul 2023.
//
//  Window: BF_FROM → BF_TO (month by month). Resumable: progress is kept in
//  Script Properties, each run stops after ~4.5 min, and a 10-minute trigger
//  keeps going until every month is done, then removes itself.
//
//  Differences from the hourly saver (deliberate, backfill only):
//   - Files go in <supplier>/<year of the email>, not the current year.
//   - Fresho invoices are named by the supplier in the subject
//     ("Invoice F… - THU 28/9 - Uncles Smallgoods"), not all as Sciclunas.
//   - Extra cost-of-goods suppliers found in Gmail: Yumbo Soda, CF Coffee,
//     Abicor; Tea & Cake query fixed ("Tea & Cake", not just "Tea and Cake").
//   - Doesn't add the "invoice-saved" label (leaves the hourly saver alone).
//   - Skips a file if the same name already exists in ANY year folder.
//  Not cost of goods, deliberately excluded: Alsco, Securecorp, Cowes Electrical,
//  Raneye, MAV.TV, Paula Dover, Blackbird Logistics (freight).
//
//  Entry points: startInvoiceBackfill() (installs trigger + runs first batch),
//  runInvoiceBackfill() (trigger), invoiceBackfillStatus(), resetInvoiceBackfill().
// ─────────────────────────────────────────────────────────────────────────────

var BF_FROM        = '2022-07-01';   // extended 24 Nov 2026 to cover FY23 (BAS review window)
var BF_TO          = '2023-07-01';   // exclusive — Jul 2023+ already backfilled 23 Nov 2026
var BF_PROP        = 'INVOICE_BACKFILL_MONTH';
var BF_BUDGET_MS   = 270000;         // stop starting new work after 4.5 min

// Extra suppliers on top of SUPPLIERS / ORDERMENTUM_SUPPLIERS (SaveInvoicesToDrive.js).
var BF_EXTRA_SUPPLIERS = [
  { name: 'Yumbo Soda Co',     query: 'from:messaging-service@post.xero.com subject:"Yumbo Soda" -subject:Statement has:attachment filename:pdf' },
  { name: 'CF Coffee Company', query: 'from:messaging-service@post.xero.com subject:"CF COFFEE" -subject:Statement has:attachment filename:pdf' },
  { name: 'Abicor',            query: 'from:sales@abicorsouthern.com.au has:attachment filename:pdf' },
  // Added 23 Nov 2026 from the Xero COGS payee check (payees with no invoices in Drive).
  { name: 'Redi Milk',          query: 'from:service@redimilk.com.au subject:"Invoice for Period" has:attachment filename:pdf' },   // pre-May 2023 sender
  { name: 'Four Seasons Fruit', query: 'from:quickbooks@notification.intuit.com "Four Seasons Fruit" -subject:Statement has:attachment filename:pdf' },
  { name: 'Poultry Palace',     query: 'from:accounts@poultrypalace.com.au has:attachment filename:pdf' },
  { name: 'Premier Northpak',   query: 'from:accounts@premiernorthpak.com.au has:attachment filename:pdf' },
  { name: 'Bombora Supplies',   query: 'from:(bomborasupplies.com.au OR bcws.com.au) subject:invoice has:attachment filename:pdf' },
  { name: 'Small Batch Roasting Co', query: 'from:messaging-service@post.xero.com "Small Batch Roasting" -subject:Statement has:attachment filename:pdf' },
  { name: 'Acme Cups',          query: '(from:acmecups.com.au OR subject:"ACME Invoice") has:attachment filename:pdf' },
  { name: 'Durawear',           query: 'from:durawear.com.au has:attachment filename:pdf' },
  { name: 'Logos Unlimited',    query: 'from:logosunlimited.com.au has:attachment filename:pdf' },
];

// Suppliers whose invoice is the email body itself (no PDF) — saved body → PDF.
var BF_BODY_SUPPLIERS = [
  { name: 'Frank Green', query: 'from:system@sent-via.netsuite.com subject:"Frank Green" subject:Invoice' },
];

function startInvoiceBackfill() {
  // Window was extended earlier (FY23): restart from BF_FROM if the stored month is
  // outside it. Months already done re-run quickly — saved files are skipped.
  var props = PropertiesService.getScriptProperties();
  var cur = props.getProperty(BF_PROP);
  if (cur && (cur < BF_FROM.slice(0, 7) || cur >= BF_TO.slice(0, 7))) props.setProperty(BF_PROP, BF_FROM.slice(0, 7));
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runInvoiceBackfill') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runInvoiceBackfill').timeBased().everyMinutes(10).create();
  Logger.log('Backfill trigger installed (every 10 min). Running first batch now…');
  runInvoiceBackfill();
}

function resetInvoiceBackfill() {
  PropertiesService.getScriptProperties().deleteProperty(BF_PROP);
  Logger.log('Backfill progress reset — next run starts at %s.', BF_FROM);
}

function invoiceBackfillStatus() {
  var m = PropertiesService.getScriptProperties().getProperty(BF_PROP) || BF_FROM.slice(0, 7);
  Logger.log('Next month to process: %s (window %s → %s)', m, BF_FROM, BF_TO);
}

function runInvoiceBackfill() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { Logger.log('Backfill already running — skipping.'); return; }
  try {
    var t0 = Date.now();
    var props = PropertiesService.getScriptProperties();
    var month = props.getProperty(BF_PROP) || BF_FROM.slice(0, 7);
    var root = stdGetOrCreateFolder_(DriveApp.getRootFolder(), STD_ROOT_FOLDER_NAME);
    var saved = 0;

    while (month < BF_TO.slice(0, 7)) {
      if (Date.now() - t0 > BF_BUDGET_MS) break;
      var next = bfNextMonth_(month);
      var range = ' after:' + month.replace('-', '/') + '/01 before:' + next.replace('-', '/') + '/01';
      saved += bfSaveMonth_(root, range, t0);
      if (Date.now() - t0 > BF_BUDGET_MS + 60000) break;   // month may be partial — redo it next run (dedupe makes that safe)
      Logger.log('Backfilled %s', month);
      month = next;
      props.setProperty(BF_PROP, month);
    }

    if (month >= BF_TO.slice(0, 7)) {
      ScriptApp.getProjectTriggers().forEach(function (t) {
        if (t.getHandlerFunction() === 'runInvoiceBackfill') ScriptApp.deleteTrigger(t);
      });
      Logger.log('Backfill COMPLETE (%s new file(s) this run). Trigger removed.', saved);
    } else {
      Logger.log('Backfill paused at %s — %s new file(s) this run. Continues in 10 min.', month, saved);
    }
  } finally {
    lock.releaseLock();
  }
}

function bfSaveMonth_(root, range, t0) {
  var saved = 0;
  var attachmentSuppliers = SUPPLIERS.map(function (s) {
    // Tea & Cake fix: the live query only matches "Tea and Cake".
    if (s.name === 'Candied Bakery') {
      return { name: s.name, query: 'from:messaging-service@post.xero.com subject:("Tea & Cake" OR "Tea and Cake") -subject:Statement has:attachment filename:pdf' };
    }
    return s;
  }).concat(BF_EXTRA_SUPPLIERS);

  attachmentSuppliers.forEach(function (sup) {
    bfSearch_(sup.query + range).forEach(function (thread) {
      thread.getMessages().forEach(function (msg) {
        var name = sup.name;
        // Fresho sends for several suppliers — take the supplier from the subject.
        if (/fresho/i.test(msg.getFrom())) {
          var m = /-\s*([^-]+?)\s*$/.exec(msg.getSubject() || '');
          if (m && !/^\s*(MON|TUE|WED|THU|FRI|SAT|SUN)\b/i.test(m[1])) name = /scicluna/i.test(m[1]) ? 'Sciclunas Wholesale' : m[1].trim();
        }
        msg.getAttachments().forEach(function (att) {
          if (!isPDF(att)) return;
          var filename = buildFilename(name, msg.getDate(), att.getName());
          var folder = bfYearFolder_(root, name, msg.getDate());
          if (bfExistsAnyYear_(root, name, filename)) return;
          folder.createFile(att.copyBlob().setName(filename));
          saved++;
        });
      });
    });
  });

  // Ordermentum + body-only suppliers: email body → PDF (same as the hourly saver).
  ORDERMENTUM_SUPPLIERS.concat(BF_BODY_SUPPLIERS).forEach(function (sup) {
    bfSearch_(sup.query + range).forEach(function (thread) {
      thread.getMessages().forEach(function (msg) {
        var filename = buildFilename(sup.name, msg.getDate(), msg.getSubject());
        if (bfExistsAnyYear_(root, sup.name, filename)) return;
        var pdf = convertEmailToPDF(msg, sup.name);
        if (pdf) { bfYearFolder_(root, sup.name, msg.getDate()).createFile(pdf.setName(filename)); saved++; }
      });
    });
  });
  return saved;
}

function bfSearch_(query) {
  var out = [], start = 0, page;
  do {
    page = GmailApp.search(query, start, 100);
    out = out.concat(page);
    start += page.length;
  } while (page.length === 100);
  return out;
}

function bfYearFolder_(root, supplierName, date) {
  var sup = stdGetOrCreateFolder_(root, supplierName);
  return stdGetOrCreateFolder_(sup, Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy'));
}

var BF_EXISTS_CACHE = {};
function bfExistsAnyYear_(root, supplierName, filename) {
  if (!BF_EXISTS_CACHE[supplierName]) {
    var names = {};
    var it = root.getFoldersByName(supplierName);
    if (it.hasNext()) {
      (function walk(f) {
        var files = f.getFiles();
        while (files.hasNext()) names[files.next().getName()] = true;
        var subs = f.getFolders();
        while (subs.hasNext()) walk(subs.next());
      })(it.next());
    }
    BF_EXISTS_CACHE[supplierName] = names;
  }
  if (BF_EXISTS_CACHE[supplierName][filename]) return true;
  BF_EXISTS_CACHE[supplierName][filename] = true;   // reserve (we're about to create it)
  return false;
}

function bfNextMonth_(ym) {
  var y = parseInt(ym.slice(0, 4), 10), m = parseInt(ym.slice(5, 7), 10) + 1;
  if (m > 12) { m = 1; y++; }
  return y + '-' + (m < 10 ? '0' : '') + m;
}
