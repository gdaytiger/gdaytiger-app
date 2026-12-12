// ═══════════════════════════════════════════════════════════════════════════════
//  InvoiceHealth.gs — spots when a supplier changes its invoices so the scanner
//  stops reading them. Shown in TigerOS → Supplier Prices as "Invoice changed?" tiles.
//
//  Three checks, one per way the scanner has gone quiet before:
//    unreadable   — an invoice was found but its parser read 0 lines/prices
//                   (Seven Seeds, Nov 2026: new "0%" tax column).
//    fewer        — the latest invoice read far fewer lines than that supplier's usual
//                   (part of the layout changed; some items silently missed).
//    skippedFile  — a new PDF landed in the supplier's Drive folder but its name doesn't
//                   match the scanner's filter (Mörk, Oct 2026: "Mork MOR…" not "invoice_pdf").
//    skippedEmail — the supplier emailed a PDF whose subject the scanner doesn't search for
//                   (Trio, mid 2026: "Your order has shipped" not "Invoice from Trio").
//
//  Each scanner calls ihNoteRead_(supplier, file, count) after parsing an invoice;
//  getSortedPdfs / getSortedPdfsDeep call ihNoteSkippedFile_ for filtered-out PDFs;
//  scanAllSuppliers runs ihCheckGmail_() at the end. syncDriftToNotion ships
//  ihCollectWarnings_() as `layoutWarnings` in the price_drift_warnings block.
//
//  Statements, credit notes, remittances and Sciclunas "POF…" purchase orders are
//  expected non-invoices: IH_IGNORE keeps them out. Add to it if a false alarm shows up.
// ═══════════════════════════════════════════════════════════════════════════════

var IH_IGNORE = /statement|stat-email|credit\s*note|remittance|\bPOF\d|dispatch/i;
var IH_SKIP_TTL_DAYS = 21;      // a skipped file/email stays flagged this long
var IH_READS_KEPT = 8;          // invoice reads remembered per supplier
var IH_GMAIL_DAYS = 14;

// Gmail suppliers: what the scanner searches for. Anything else from them with a PDF
// attachment (and not IH_IGNORE) is flagged as skippedEmail.
function ihGmailSuppliers_() {
  return [
    { supplier: 'Trio Supplies', from: GMAIL_ABICOR, subjects: ABICOR_SUBJECTS },
    { supplier: 'PFD Foods', from: 'pfdfoods.com.au', subjects: 'subject:"Sales Order"' },
    { supplier: 'WF Plastic', from: GMAIL_WFPLASTIC, subjects: 'subject:"Tax Invoice"' },
  ];
}

// Drive folders → supplier names (for skipped-file warnings from getSortedPdfs).
function ihFolderNames_() {
  var m = {};
  m[FOLDER_5WAYS] = '5Ways'; m[FOLDER_SCICLUNAS] = 'Sciclunas'; m[FOLDER_UNCLES] = "Uncle's";
  m[FOLDER_WOOLWORTHS] = 'Woolworths'; m[FOLDER_DENCH] = 'Dench'; m[FOLDER_SEVEN_SEEDS] = 'Seven Seeds';
  m[FOLDER_MORK] = 'Mörk'; m[FOLDER_MATSU] = 'Matsu'; m[FOLDER_REDI_MILK] = 'Redi Milk';
  m[FOLDER_PLANETWARE] = 'Planetware';
  return m;
}

// ─── Recording ────────────────────────────────────────────────────────────────

// After parsing one invoice: how many lines (or prices) the parser got out of it.
// A rescan of the same file replaces its earlier read rather than adding another.
function ihNoteRead_(supplier, file, count) {
  try {
    var props = PropertiesService.getScriptProperties();
    var key = 'ih.read.' + supplier;
    var reads = JSON.parse(props.getProperty(key) || '[]');
    var f = String(file || '').slice(0, 60);
    reads = reads.filter(function (r) { return r.f !== f; });
    reads.push({ at: new Date().toISOString(), f: f, n: Number(count) || 0 });
    props.setProperty(key, JSON.stringify(reads.slice(-IH_READS_KEPT)));
    // Read fine → any earlier "skipped" entry for this file is resolved.
    if (count > 0) ihDropSkip_(supplier, f);
  } catch (e) { Logger.log('ihNoteRead_ failed: ' + e.message); }
}

function ihNoteSkippedFile_(folderId, name) {
  if (IH_IGNORE.test(name)) return;
  var supplier = ihFolderNames_()[folderId];
  if (supplier) ihAddSkip_(supplier, 'skippedFile', name);
}

function ihAddSkip_(supplier, kind, name) {
  try {
    var props = PropertiesService.getScriptProperties();
    var skips = JSON.parse(props.getProperty('ih.skips') || '[]');
    var f = String(name).slice(0, 60);   // same length as ihNoteRead_, so a later good read clears it
    if (skips.some(function (s) { return s.supplier === supplier && s.f === f; })) return;
    skips.push({ supplier: supplier, kind: kind, f: f, at: new Date().toISOString() });
    props.setProperty('ih.skips', JSON.stringify(ihFreshSkips_(skips).slice(-40)));
  } catch (e) { Logger.log('ihAddSkip_ failed: ' + e.message); }
}

function ihDropSkip_(supplier, f) {
  var props = PropertiesService.getScriptProperties();
  var skips = JSON.parse(props.getProperty('ih.skips') || '[]');
  var kept = skips.filter(function (s) { return !(s.supplier === supplier && s.f === f); });
  if (kept.length !== skips.length) props.setProperty('ih.skips', JSON.stringify(kept));
}

function ihFreshSkips_(skips) {
  var since = Date.now() - IH_SKIP_TTL_DAYS * 864e5;
  return skips.filter(function (s) { return Date.parse(s.at) >= since; });
}

// Emails from a Gmail supplier with a PDF that the scanner's subject search didn't pick up.
function ihCheckGmail_() {
  ihGmailSuppliers_().forEach(function (g) {
    try {
      var threads = GmailApp.search('from:' + g.from + ' has:attachment newer_than:' + IH_GMAIL_DAYS + 'd -' + g.subjects, 0, 20);
      threads.forEach(function (t) {
        var msg = t.getMessages()[0];
        var subject = msg.getSubject() || '(no subject)';
        if (IH_IGNORE.test(subject)) return;
        if (!getPdfBlob_(msg)) return;
        ihAddSkip_(g.supplier, 'skippedEmail', subject + ' · ' + Utilities.formatDate(msg.getDate(), 'Australia/Melbourne', 'd MMM'));
      });
    } catch (e) { Logger.log('ihCheckGmail_ ' + g.supplier + ': ' + e.message); }
  });
}

// ─── Reporting ────────────────────────────────────────────────────────────────

function ihCollectWarnings_() {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var out = [];

  Object.keys(all).forEach(function (k) {
    if (k.indexOf('ih.read.') !== 0) return;
    var supplier = k.slice(8);
    var reads = JSON.parse(all[k] || '[]');
    if (!reads.length) return;
    var last = reads[reads.length - 1];
    if (last.n === 0) {
      var zeros = 0;
      for (var i = reads.length - 1; i >= 0 && reads[i].n === 0; i--) zeros++;
      out.push({ supplier: supplier, kind: 'unreadable', since: reads[reads.length - zeros].at, files: [last.f],
        detail: (zeros > 1 ? 'Last ' + zeros + ' invoices' : 'Last invoice') + ' read 0 lines — the layout has probably changed.' });
      return;
    }
    var prior = reads.slice(0, -1).map(function (r) { return r.n; }).filter(function (n) { return n > 0; });
    if (prior.length >= 3) {
      var med = ihMedian_(prior);
      if (med >= 4 && last.n < med * 0.4) {
        out.push({ supplier: supplier, kind: 'fewer', since: last.at, files: [last.f],
          detail: 'Last invoice read ' + last.n + ' line' + (last.n === 1 ? '' : 's') + ', usually ' + Math.round(med) + ' — part of the layout may have changed.' });
      }
    }
  });

  // Old invoices back-filled into Drive (name dated 45+ days ago) aren't a layout change.
  var oldFloor = Utilities.formatDate(new Date(Date.now() - 45 * 86400000), 'Australia/Melbourne', 'yyyy-MM-dd');
  var skips = ihFreshSkips_(JSON.parse(props.getProperty('ih.skips') || '[]')).filter(function (s) {
    var d = (String(s.f || '').match(/^(\d{4}-\d{2}-\d{2})/) || [])[1];
    return !(s.kind === 'skippedFile' && d && d < oldFloor);
  });
  var groups = {};
  skips.forEach(function (s) {
    var g = groups[s.supplier + '|' + s.kind] || (groups[s.supplier + '|' + s.kind] = { supplier: s.supplier, kind: s.kind, since: s.at, files: [] });
    g.files.push(s.f);
    if (s.at < g.since) g.since = s.at;
  });
  Object.keys(groups).forEach(function (k) {
    var g = groups[k], n = g.files.length;
    g.detail = g.kind === 'skippedFile'
      ? n + ' new PDF' + (n === 1 ? '' : 's') + ' in Drive not scanned — the file name no longer matches.'
      : n + ' email' + (n === 1 ? '' : 's') + ' with a PDF not scanned — the subject no longer matches.';
    out.push(g);
  });

  var order = { unreadable: 0, skippedEmail: 1, skippedFile: 2, fewer: 3 };
  return out.sort(function (a, b) { return order[a.kind] - order[b.kind] || a.supplier.localeCompare(b.supplier); });
}

function ihMedian_(xs) {
  var s = xs.slice().sort(function (a, b) { return a - b; }), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Editor helper: log what the dashboard will show.
function previewInvoiceHealth() {
  ihCheckGmail_();
  Logger.log(JSON.stringify(ihCollectWarnings_(), null, 1));
}
