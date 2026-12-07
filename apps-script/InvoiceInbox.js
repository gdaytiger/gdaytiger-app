// InvoiceInbox.js
// ─────────────────────────────────────────────────────────────────────────────
// G'DAY TIGER — INVOICE INBOX
// One engine for every paper/PDF invoice, whichever way it arrives:
//   • Scanner button  → Canon G6065 saves to the Drive-synced "_Scan Inbox" folder
//                       → processScanInbox() (5-min trigger) picks it up
//   • Phone photo     → TigerOS /invoices "Snap" → /api/invoice-inbox → doPost
//   • Drag & drop     → TigerOS /invoices drop zone → same route
//
// For each file:
//   1. Claude reads supplier, ABN, invoice no., date, lines, total, paid/account
//   2. Emails gday@ — subject "<Supplier> Invoice Number: <No.> Date: <dd/MM/yyyy>"
//      with the invoice attached as a PDF (labelled invoice-saved so
//      SaveInvoicesToDrive never double-files it)
//   3. Files the PDF in Drive: Supplier Invoices/<Supplier>/<Year>/
//   4. Logs it to the "Invoice Inbox" tab (dupes, gaps, corrections, history)
//   5. Feeds known prices into FOOD costings (INBOX_PRICE_RULES)
// Anything doubtful is HELD: filed in Drive and logged (status 'held'), but NOT emailed and no
// prices pushed. It waits in TigerOS → Suppliers → Invoices → "Needs a look"; Approve & send
// (after fixing supplier / number / date if needed) sends the normal email. No CHECK emails.
//
// SETUP (once):
//   1. Script Properties → add ANTHROPIC_API_KEY (same key as Vercel)
//   2. Run setupInvoiceInbox() → creates folders, log tab, 5-min trigger
//   3. Redeploy the web app (Deploy → Manage deployments → edit → New version)
// ─────────────────────────────────────────────────────────────────────────────

const INBOX_EMAIL_TO        = 'gday@gdaytiger.com.au';
const INBOX_ROOT_FOLDER     = 'Supplier Invoices';          // same root as SaveInvoicesToDrive
const INBOX_SCAN_FOLDER     = '_Scan Inbox';                // scanner drops files here
const INBOX_DONE_FOLDER     = '_Done';                      // originals after processing
const INBOX_FAILED_FOLDER   = '_Needs attention';           // originals that failed
const INBOX_FOOD_SHEET_ID   = '1nZvWNFaQTrJAt-ilYihZjYZKBzHd6x3qIrjFhdNQqAU';
const INBOX_LOG_TAB         = 'Invoice Inbox';
const INBOX_MODEL           = 'claude-sonnet-5';
const INBOX_ALIAS_PROP      = 'INBOX_SUPPLIER_ALIASES';     // learned from your corrections
const INBOX_LOG_HEADERS = [
  'Processed', 'Source', 'Supplier', 'Invoice No', 'Invoice Date', 'Total', 'Payment',
  'Confidence', 'Flags', 'Subject', 'Drive URL', 'Drive File ID', 'Status', 'ABN', 'Raw Supplier', 'Lines JSON',
];

// Canonical names, keyed by ABN (digits only) or lower-case name as read.
// subject = what goes in the email subject; folder = Drive folder under Supplier Invoices.
const INBOX_SUPPLIER_SEED = {
  '41574816844': { subject: 'Pauls Eggs (PKD Family Trust)', folder: "Paul's Eggs" },
};

// Prices to push into FOOD costings when a matching line turns up.
// Uses validateAndUpdate() from ScanSuppliers.js so range guards + drift stamps apply.
const INBOX_PRICE_RULES = [
  { supplier: /paul'?s eggs|pkd family/i, line: /free range|egg/i, cell: 'N9', label: "Eggs /box (15 doz) — Paul's Eggs" },
];

// ─── ENTRY POINTS ────────────────────────────────────────────────────────────

// Called from AddProduct.js doPost when action === 'invoiceInbox'.
function invoiceInboxAction_(payload) {
  const op = payload && payload.op;
  if (op === 'process') {
    if (!payload.base64 || !payload.mimeType) return { ok: false, error: 'missing file' };
    const blob = Utilities.newBlob(Utilities.base64Decode(payload.base64), payload.mimeType, payload.filename || 'invoice');
    return inboxProcessBlob_(blob, payload.source || 'upload');
  }
  if (op === 'list') {
    const res = inboxList_(Number(payload.limit) || 40);
    res.scanner = scanHelperState_();
    return res;
  }
  if (op === 'correct')     return inboxCorrect_(payload);
  if (op === 'requestScan') return scanRequest_();
  if (op === 'scanStatus')  return scanStatus_(payload.jobId);
  return { ok: false, error: 'unknown op: ' + op };
}

// ─── SCAN BUTTON (TigerOS → helper on the café network → G6065) ──────────────
// TigerOS can't reach the printer, so a small helper (scan-helper/ in the repo,
// running on the Mac today, a Pi/server later) long-polls this web app. Tapping
// Scan in TigerOS queues a job here; the helper picks it up within ~1s, scans
// over eSCL (AirScan), and uploads the file back through 'upload', which runs
// the normal inboxProcessBlob_ pipeline. One job at a time (one scanner glass).
//
// Helper auth: its own SCAN_HELPER_SECRET (Script Property), only valid for
// action 'scanHelper' — it can't add products or read invoices. Create it with
// createScanHelperSecret() and paste the logged value into scan-helper/.env.

const SCAN_CACHE        = 'scan:';
const SCAN_ONLINE_MS    = 45 * 1000;     // helper counts as online if it polled this recently
const SCAN_POLL_HOLD_MS = 25 * 1000;     // long-poll hold per helper request
const SCAN_JOB_TTL_S    = 60 * 60;       // job status kept for an hour

function scanCache_() { return CacheService.getScriptCache(); }

function scanHelperState_() {
  const seen = Number(scanCache_().get(SCAN_CACHE + 'seen') || 0);
  return { online: Date.now() - seen < SCAN_ONLINE_MS, lastSeen: seen || null, host: scanCache_().get(SCAN_CACHE + 'host') || '' };
}

function scanGetJob_(id) {
  const raw = id && scanCache_().get(SCAN_CACHE + 'job:' + id);
  return raw ? JSON.parse(raw) : null;
}

function scanPutJob_(job) {
  job.updated = Date.now();
  scanCache_().put(SCAN_CACHE + 'job:' + job.id, JSON.stringify(job), SCAN_JOB_TTL_S);
  return job;
}

function scanRequest_() {
  if (!scanHelperState_().online) {
    return { ok: false, error: 'Scanner offline \u2014 is the Mac on and awake?' };
  }
  const cache = scanCache_();
  const activeId = cache.get(SCAN_CACHE + 'active');
  const active = scanGetJob_(activeId);
  if (active && ['queued', 'scanning', 'reading'].indexOf(active.status) !== -1 && Date.now() - active.updated < 2 * 60 * 1000) {
    return { ok: false, error: 'Scanner busy \u2014 one at a time', jobId: active.id };
  }
  const job = scanPutJob_({ id: Utilities.getUuid(), status: 'queued', created: Date.now() });
  cache.put(SCAN_CACHE + 'active', job.id, SCAN_JOB_TTL_S);
  cache.put(SCAN_CACHE + 'pending', job.id, 120);   // helper must claim within 2 min
  return { ok: true, jobId: job.id };
}

function scanStatus_(jobId) {
  const job = scanGetJob_(jobId);
  return job ? { ok: true, job: job } : { ok: false, error: 'job not found' };
}

// Called from doPost when action === 'scanHelper'.
function scanHelperAction_(p) {
  const cache = scanCache_();
  const op = p && p.op;
  cache.put(SCAN_CACHE + 'seen', String(Date.now()), 600);
  if (p.host) cache.put(SCAN_CACHE + 'host', String(p.host).slice(0, 60), 600);

  if (op === 'poll') {
    const until = Date.now() + Math.min(Number(p.holdMs) || SCAN_POLL_HOLD_MS, SCAN_POLL_HOLD_MS);
    while (true) {
      const id = cache.get(SCAN_CACHE + 'pending');
      if (id) {
        cache.remove(SCAN_CACHE + 'pending');
        const job = scanGetJob_(id);
        if (job) return { ok: true, job: scanPutJob_(Object.assign(job, { status: 'scanning' })) };
      }
      if (Date.now() >= until) return { ok: true, job: null };
      Utilities.sleep(1000);
      cache.put(SCAN_CACHE + 'seen', String(Date.now()), 600);
    }
  }
  if (op === 'update') {
    const job = scanGetJob_(p.jobId);
    if (!job) return { ok: false, error: 'job not found' };
    return { ok: true, job: scanPutJob_(Object.assign(job, { status: p.status, message: p.message || '' })) };
  }
  if (op === 'upload') {
    const job = scanGetJob_(p.jobId);
    if (job) scanPutJob_(Object.assign(job, { status: 'reading' }));
    let result;
    try {
      const blob = Utilities.newBlob(Utilities.base64Decode(p.base64), p.mimeType, p.filename || 'scan');
      result = inboxProcessBlob_(blob, 'scanner');
    } catch (e) {
      result = { ok: false, error: String(e && e.message || e) };
    }
    if (job) scanPutJob_(Object.assign(job, { status: result.ok ? 'done' : 'error', result: result, message: result.ok ? '' : result.error }));
    return result;
  }
  return { ok: false, error: 'unknown helper op: ' + op };
}

// Run once from the editor. Copy the logged secret into scan-helper/.env.
function createScanHelperSecret() {
  const secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('SCAN_HELPER_SECRET', secret);
  Logger.log('SCAN_HELPER_SECRET=' + secret);
  Logger.log('Web app URL: ' + ScriptApp.getService().getUrl());
}

// 5-minute trigger: process anything the scanner dropped in _Scan Inbox.
function processScanInbox() {
  // Run guard (inboxProcessBlob_ holds the script lock per file, so use a cache flag here)
  const cache = CacheService.getScriptCache();
  if (cache.get('inboxScanRunning')) return;   // previous run still going
  cache.put('inboxScanRunning', '1', 6 * 60);
  try {
    const scan   = inboxScanFolder_();
    const done   = inboxChildFolder_(scan, INBOX_DONE_FOLDER);
    const failed = inboxChildFolder_(scan, INBOX_FAILED_FOLDER);
    const files  = scan.getFiles();
    const started = Date.now();
    while (files.hasNext()) {
      if (Date.now() - started > 4.5 * 60 * 1000) break;   // stay under the 6-min limit
      const f = files.next();
      const mime = f.getMimeType();
      if (!/pdf|image\//i.test(mime)) continue;
      // Skip files still being written by Drive for desktop (modified < 30s ago)
      if (Date.now() - f.getLastUpdated().getTime() < 30 * 1000) continue;
      try {
        const res = inboxProcessBlob_(f.getBlob(), 'scanner');
        f.moveTo(res.ok ? done : failed);
      } catch (e) {
        Logger.log('Scan inbox error on ' + f.getName() + ': ' + e);
        f.moveTo(failed);
      }
    }
  } finally {
    cache.remove('inboxScanRunning');
  }
}

// Run once from the editor.
function setupInvoiceInbox() {
  inboxScanFolder_();
  inboxLogSheet_();
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'processScanInbox'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('processScanInbox').timeBased().everyMinutes(5).create();
  if (!PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY')) {
    Logger.log('⚠ Add ANTHROPIC_API_KEY to Script Properties before scanning.');
  }
  Logger.log('Invoice Inbox ready. Scan folder: My Drive/' + INBOX_ROOT_FOLDER + '/' + INBOX_SCAN_FOLDER);
}

// ─── CORE ────────────────────────────────────────────────────────────────────

function inboxProcessBlob_(blob, source) {
  const lock = LockService.getScriptLock();
  lock.waitLock(60 * 1000);   // serialise so dupe checks see each other
  try {
    const pdf = inboxToPdf_(blob);
    const ex  = inboxExtract_(blob, pdf);
    if (!ex.ok) return ex;
    const d = ex.data;

    if (d.is_invoice === false) {
      return { ok: false, error: 'Doesn’t look like an invoice or receipt' + (d.notes ? ' (' + d.notes + ')' : '') };
    }

    const names   = inboxResolveSupplier_(d);
    const invNo   = String(d.invoice_number || '').trim();
    const invDate = inboxParseDate_(d.invoice_date);
    const flags   = [];

    if (d.confidence === 'low') flags.push('Low-confidence read');
    if (!invNo)   flags.push('No invoice number found');
    if (!invDate) flags.push('No invoice date found');
    if (!names.known) flags.push('New supplier — check the name');
    const totalNum = Number(d.total);
    if (!isFinite(totalNum) || totalNum <= 0) flags.push('No total found');
    const lineSum = (d.line_items || []).reduce(function (s, l) { return s + (Number(l.line_total) || 0); }, 0);
    if (isFinite(totalNum) && lineSum > 0 && Math.abs(lineSum - totalNum) > 0.05 * totalNum + 0.5) {
      flags.push('Lines ($' + lineSum.toFixed(2) + ') don’t add to total ($' + totalNum.toFixed(2) + ')');
    }

    // Duplicate check
    const dupe = invNo ? inboxFindRow_(names.subject, invNo) : null;
    if (dupe) {
      return {
        ok: true, duplicate: true,
        supplier: names.subject, invoiceNumber: invNo,
        invoiceDate: invDate ? inboxFmt_(invDate, 'dd/MM/yyyy') : '',
        message: dupe.status === 'held'
          ? 'Already waiting for your check in TigerOS (scanned ' + dupe.processed + ').'
          : 'Already processed on ' + dupe.processed + ' — not emailed again.',
      };
    }

    // Gap check (regular suppliers)
    if (invDate) {
      const gap = inboxGapCheck_(names.subject, invDate);
      if (gap) flags.push(gap);
    }

    // Anything doubtful waits for approval in TigerOS (a likely-missed invoice alone doesn't).
    const needsCheck = flags.some(function (f) { return !/^Possible missed/.test(f); });
    const subject = inboxSubject_(names.subject, invNo, invDate, false);

    // File in Drive
    const year   = invDate ? inboxFmt_(invDate, 'yyyy') : inboxFmt_(new Date(), 'yyyy');
    const folder = inboxChildFolder_(inboxChildFolder_(inboxChildFolder_(DriveApp.getRootFolder(), INBOX_ROOT_FOLDER), names.folder), year);
    const ext    = inboxExt_(pdf);
    const fname  = inboxFileName_(names.folder, invNo, invDate, ext);
    const file   = folder.createFile(pdf.copyBlob().setName(fname));

    // Email + prices — only once it's clean. Held invoices do both on approval (inboxCorrect_).
    let priceLog = [];
    if (!needsCheck) {
      inboxSend_(subject, inboxBody_(names.subject, invNo, invDate, d, flags, file.getUrl()), file.getBlob().setName(inboxAttachName_(names.subject, invNo, invDate, ext)));
      priceLog = inboxApplyPrices_(names.subject + ' ' + (d.supplier_name || ''), d.line_items || []);
    }

    // Log
    const sheet = inboxLogSheet_();
    sheet.appendRow([
      new Date(), source, names.subject, invNo, invDate || '', isFinite(totalNum) ? totalNum : '',
      d.payment_status || 'unknown', d.confidence || '', flags.join(' | '), subject,
      file.getUrl(), file.getId(), needsCheck ? 'held' : 'sent', inboxAbn_(d.abn), d.supplier_name || '', JSON.stringify(d.line_items || []),
    ]);

    return {
      ok: true, row: sheet.getLastRow(), supplier: names.subject, invoiceNumber: invNo,
      invoiceDate: invDate ? inboxFmt_(invDate, 'dd/MM/yyyy') : '', total: isFinite(totalNum) ? totalNum : null,
      payment: d.payment_status || 'unknown', flags: flags, subject: subject, driveUrl: file.getUrl(), prices: priceLog,
      held: needsCheck,
    };
  } finally {
    lock.releaseLock();
  }
}

// Approve a held invoice (first send, then its prices) or fix one already sent (re-send):
// supplier / invoice no / date as given, rename the Drive file, update the log, and
// remember the supplier name.
function inboxCorrect_(p) {
  const sheet = inboxLogSheet_();
  const row = Number(p.row);
  if (!row || row < 2 || row > sheet.getLastRow()) return { ok: false, error: 'bad row' };
  const vals = sheet.getRange(row, 1, 1, INBOX_LOG_HEADERS.length).getValues()[0];
  const rec = inboxRowObj_(vals);

  const supplier = String(p.supplier || rec.supplier).trim();
  const invNo    = String(p.invoiceNumber || rec.invoiceNumber).trim();
  const invDate  = p.invoiceDate ? inboxParseDate_(p.invoiceDate) : (rec.invoiceDate instanceof Date ? rec.invoiceDate : null);
  if (!supplier || !invNo || !invDate) return { ok: false, error: 'supplier, invoice number and date are all needed' };

  // Learn the name for next time (keyed by ABN if we have one, else the raw name read)
  const key = rec.abn || String(rec.rawSupplier || '').toLowerCase().trim();
  if (key && supplier !== rec.supplier) {
    const aliases = inboxAliases_();
    aliases[key] = { subject: supplier, folder: aliases[key] && aliases[key].folder || supplier.replace(/\s*\(.*\)\s*$/, '') };
    PropertiesService.getScriptProperties().setProperty(INBOX_ALIAS_PROP, JSON.stringify(aliases));
  }

  const subject = inboxSubject_(supplier, invNo, invDate, false);
  const file = rec.driveFileId ? DriveApp.getFileById(rec.driveFileId) : null;
  const ext = file ? inboxExt_(file.getBlob()) : 'pdf';
  if (file) file.setName(inboxFileName_(supplier.replace(/\s*\(.*\)\s*$/, ''), invNo, invDate, ext));
  const lines = (function () { try { return JSON.parse(rec.linesJson || '[]'); } catch (e) { return []; } })();
  const held = rec.status === 'held';
  inboxSend_(subject,
    (held ? '' : 'Corrected — replaces "' + rec.subject + '".\n\n') +
      inboxBody_(supplier, invNo, invDate, { total: rec.total, payment_status: rec.payment, line_items: lines }, [], file ? file.getUrl() : ''),
    file ? file.getBlob().setName(inboxAttachName_(supplier, invNo, invDate, ext)) : null);

  sheet.getRange(row, 3, 1, 1).setValue(supplier);
  sheet.getRange(row, 4, 1, 1).setValue(invNo);
  sheet.getRange(row, 5, 1, 1).setValue(invDate);
  sheet.getRange(row, 9, 1, 1).setValue('');
  sheet.getRange(row, 10, 1, 1).setValue(subject);
  sheet.getRange(row, 13, 1, 1).setValue(held ? 'approved' : 'corrected');
  // Held invoices haven't fed FOOD costings yet — do it now the read is confirmed.
  const prices = held ? inboxApplyPrices_(supplier + ' ' + (rec.rawSupplier || ''), lines) : [];
  return { ok: true, row: row, subject: subject, prices: prices };
}

function inboxList_(limit) {
  const sheet = inboxLogSheet_();
  const last = sheet.getLastRow();
  if (last < 2) return { ok: true, items: [] };
  const n = Math.min(limit, last - 1);
  const vals = sheet.getRange(last - n + 1, 1, n, INBOX_LOG_HEADERS.length).getValues();
  const items = vals.map(function (v, i) {
    const r = inboxRowObj_(v);
    return {
      row: last - n + 1 + i,
      processed: r.processed instanceof Date ? inboxFmt_(r.processed, 'dd/MM HH:mm') : String(r.processed),
      source: r.source, supplier: r.supplier, invoiceNumber: String(r.invoiceNumber),
      invoiceDate: r.invoiceDate instanceof Date ? inboxFmt_(r.invoiceDate, 'dd/MM/yyyy') : String(r.invoiceDate || ''),
      total: r.total === '' ? null : Number(r.total), payment: r.payment,
      flags: r.flags ? String(r.flags).split(' | ') : [], subject: r.subject, driveUrl: r.driveUrl, status: r.status,
    };
  }).reverse();
  return { ok: true, items: items };
}

// ─── CLAUDE EXTRACTION ───────────────────────────────────────────────────────

function inboxExtract_(original, pdf) {
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) return { ok: false, error: 'ANTHROPIC_API_KEY not set in Script Properties' };

  const mime = original.getContentType() || '';
  // Claude takes images up to ~5MB; bigger scans go through as the PDF version.
  const isImage = /^image\/(jpeg|png|gif|webp)$/i.test(mime) && original.getBytes().length < 3.7 * 1024 * 1024;
  const src = isImage
    ? { type: 'image',    source: { type: 'base64', media_type: mime.toLowerCase(), data: Utilities.base64Encode(original.getBytes()) } }
    : { type: 'document', source: { type: 'base64', media_type: 'application/pdf',  data: Utilities.base64Encode(pdf.getBytes()) } };

  const prompt =
    'This is a supplier invoice, delivery docket or receipt for G’Day Tiger, a café in Cowes, Victoria, Australia. ' +
    'It may be handwritten on a printed form, photographed at an angle, or rotated. Read it carefully.\n\n' +
    'Return ONLY a JSON object, no prose, with these keys:\n' +
    '{\n' +
    '  "is_invoice": true/false,\n' +
    '  "supplier_name": trading name as printed (e.g. "Paul’s Eggs"),\n' +
    '  "legal_entity": the legal entity if different, e.g. from "X trading as Y" (else ""),\n' +
    '  "abn": ABN digits if shown (else ""),\n' +
    '  "invoice_number": invoice/docket/receipt number as printed (else ""),\n' +
    '  "invoice_date": "YYYY-MM-DD" — dates on Australian documents are DAY/MONTH/YEAR; if the year is missing use the most recent past date,\n' +
    '  "total": number incl. GST (else null),\n' +
    '  "gst": number (else null),\n' +
    '  "payment_status": "account" if marked on account/Acc/charge/due, "paid" if marked paid/cash/card/receipt, else "unknown",\n' +
    '  "line_items": [{"description": text including grade/pack, "qty": number, "unit_price": number, "line_total": number}],\n' +
    '  "confidence": "high" | "medium" | "low" — low if ANY of supplier, number, date or total is a guess,\n' +
    '  "notes": short note on anything odd (crossed out, illegible, arrows, partial) else ""\n' +
    '}\n' +
    'The bill-to customer is G’Day Tiger — never return that as the supplier.';

  const body = {
    model: INBOX_MODEL,
    max_tokens: 1500,
    messages: [{ role: 'user', content: [src, { type: 'text', text: prompt }] }],
  };

  let res;
  for (let attempt = 0; attempt < 3; attempt++) {
    res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code === 200) break;
    if (code !== 429 && code < 500) break;
    Utilities.sleep(2000 * (attempt + 1));
  }
  if (res.getResponseCode() !== 200) {
    return { ok: false, error: 'Claude API ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300) };
  }
  const text = (JSON.parse(res.getContentText()).content || []).map(function (c) { return c.text || ''; }).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { ok: false, error: 'Couldn’t read the invoice (no JSON back)' };
  try {
    return { ok: true, data: JSON.parse(m[0]) };
  } catch (e) {
    return { ok: false, error: 'Couldn’t parse the read: ' + e };
  }
}

// ─── HELPERS ─────────────────────────────────────────────────────────────────

function inboxToPdf_(blob) {
  const mime = blob.getContentType() || '';
  if (/pdf/i.test(mime)) return blob;
  // Photo → PDF: drop the image onto a temporary Google Doc page, export, bin the doc.
  // (Blob.getAs(PDF) on a JPEG fails silently on some phone photos.)
  let docFile = null;
  try {
    const doc = DocumentApp.create('tmp-invoice-' + Date.now());
    docFile = DriveApp.getFileById(doc.getId());
    const body = doc.getBody();
    body.setMarginTop(20).setMarginBottom(20).setMarginLeft(20).setMarginRight(20);
    const img = body.appendImage(blob);
    const maxW = body.getPageWidth() - 40, maxH = body.getPageHeight() - 60;
    const scale = Math.min(maxW / img.getWidth(), maxH / img.getHeight(), 1);
    img.setWidth(Math.round(img.getWidth() * scale)).setHeight(Math.round(img.getHeight() * scale));
    const first = body.getChild(0);
    if (first.getType() === DocumentApp.ElementType.PARAGRAPH && body.getNumChildren() > 1 && !first.asParagraph().getText()) {
      first.removeFromParent();
    }
    doc.saveAndClose();
    return docFile.getAs(MimeType.PDF);
  } catch (e) {
    Logger.log('PDF conversion failed (' + mime + '): ' + e);
    return blob;   // fall back to the original image (file names keep its real extension)
  } finally {
    if (docFile) docFile.setTrashed(true);
  }
}

function inboxExt_(blob) {
  const mime = blob.getContentType() || '';
  return /pdf/i.test(mime) ? 'pdf' : /png/i.test(mime) ? 'png' : /webp/i.test(mime) ? 'webp' : 'jpg';
}

// Invoice numbers like Bunnings' "6299/09242981" can't go in file names as-is.
function inboxSafe_(s) { return String(s || '').replace(/[\\/:*?"<>|]+/g, '-').trim(); }

function inboxAliases_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(INBOX_ALIAS_PROP) || '{}'); }
  catch (e) { return {}; }
}

function inboxAbn_(abn) { return String(abn || '').replace(/\D/g, ''); }

function inboxResolveSupplier_(d) {
  const abn = inboxAbn_(d.abn);
  const raw = String(d.supplier_name || '').trim();
  const learned = inboxAliases_();
  const hit = (abn && (learned[abn] || INBOX_SUPPLIER_SEED[abn])) || learned[raw.toLowerCase()] || INBOX_SUPPLIER_SEED[raw.toLowerCase()];
  if (hit) return { subject: hit.subject, folder: hit.folder || hit.subject, known: true };

  // Seen before in the log under this ABN / raw name?
  const sheet = inboxLogSheet_();
  if (sheet.getLastRow() > 1) {
    const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, INBOX_LOG_HEADERS.length).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      const r = inboxRowObj_(vals[i]);
      if ((abn && r.abn === abn) || (raw && String(r.rawSupplier).toLowerCase() === raw.toLowerCase())) {
        return { subject: r.supplier, folder: String(r.supplier).replace(/\s*\(.*\)\s*$/, ''), known: true };
      }
    }
  }

  const clean = raw.replace(/[‘’']/g, '') || 'Unknown Supplier';
  const entity = String(d.legal_entity || '').trim();
  const subject = entity && entity.toLowerCase() !== raw.toLowerCase() ? clean + ' (' + entity + ')' : clean;
  return { subject: subject, folder: raw || 'Unknown Supplier', known: false };
}

function inboxParseDate_(s) {
  if (!s) return null;
  if (s instanceof Date) return s;
  let m = String(s).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);     // dd/MM/yyyy from the TigerOS fix form
  if (m) return new Date(Number(m[3].length === 2 ? '20' + m[3] : m[3]), Number(m[2]) - 1, Number(m[1]));
  return null;
}

function inboxFmt_(d, f) { return Utilities.formatDate(d, 'Australia/Melbourne', f); }

function inboxSubject_(supplier, invNo, invDate, needsCheck) {
  return (needsCheck ? 'CHECK – ' : '') + supplier +
    ' Invoice Number: ' + (invNo || '?') + ' Date: ' + (invDate ? inboxFmt_(invDate, 'dd/MM/yyyy') : '?');
}

function inboxFileName_(folderName, invNo, invDate) {
  const date = invDate ? inboxFmt_(invDate, 'yyyy-MM-dd') : 'undated';
  return date + ' — ' + folderName + ' — Invoice ' + (invNo || 'unknown') + '.pdf';
}

function inboxAttachName_(supplier, invNo, invDate, ext) {
  const s = supplier.replace(/\s*\(.*\)\s*$/, '').replace(/[^A-Za-z0-9]/g, '');
  return s + '_' + (inboxSafe_(invNo) || 'unknown') + '_' + (invDate ? inboxFmt_(invDate, 'yyyy-MM-dd') : 'undated') + '.' + (ext || 'pdf');
}

function inboxBody_(supplier, invNo, invDate, d, flags, driveUrl) {
  const lines = (d.line_items || []).map(function (l) {
    return '  ' + (l.qty != null ? l.qty + ' x ' : '') + (l.description || '') +
      (l.unit_price != null ? ' @ $' + Number(l.unit_price).toFixed(2) : '') +
      (l.line_total != null ? ' = $' + Number(l.line_total).toFixed(2) : '');
  });
  const total = d.total != null && d.total !== '' ? '$' + Number(d.total).toFixed(2) : '?';
  const pay = d.payment_status === 'account' ? 'On account' : d.payment_status === 'paid' ? 'Paid' : 'Not marked';
  return [
    supplier + ' — invoice ' + (invNo || '?') + ', ' + (invDate ? inboxFmt_(invDate, 'dd/MM/yyyy') : 'date unknown'),
    '',
    lines.length ? 'Lines:\n' + lines.join('\n') : '',
    'Total: ' + total + ' (' + pay + ')',
    flags && flags.length ? '\nCHECK:\n  - ' + flags.join('\n  - ') : '',
    driveUrl ? '\nDrive: ' + driveUrl : '',
    '\n— TigerOS Invoice Inbox',
  ].filter(function (x) { return x !== ''; }).join('\n');
}

function inboxSend_(subject, body, attachment) {
  const opts = { name: 'TigerOS Invoices' };
  if (attachment) opts.attachments = [attachment];
  const msg = GmailApp.createDraft(INBOX_EMAIL_TO, subject, body, opts).send();
  // Stop SaveInvoicesToDrive's self-forward rules re-filing this one.
  try { msg.getThread().addLabel(stdGetOrCreateLabel_(STD_PROCESSED_LABEL)); } catch (e) { Logger.log('label: ' + e); }
  return msg;
}

function inboxApplyPrices_(supplierText, lineItems) {
  const out = [];
  const rules = INBOX_PRICE_RULES.filter(function (r) { return r.supplier.test(supplierText); });
  if (!rules.length) return out;
  const sheet = SpreadsheetApp.openById(INBOX_FOOD_SHEET_ID).getSheetByName('FOOD');
  rules.forEach(function (r) {
    const line = lineItems.find(function (l) { return r.line.test(l.description || ''); });
    if (!line) return;
    const price = Number(line.unit_price) || (Number(line.line_total) / (Number(line.qty) || 1));
    if (!isFinite(price) || price <= 0) return;
    const log = [];
    validateAndUpdate(sheet, r.cell, Math.round(price * 100) / 100, r.label, log, FOOD_CELL_META);
    out.push(r.label + ': $' + price.toFixed(2) + (log.length ? ' — ' + log.join(' ').trim() : ' (unchanged)'));
  });
  return out;
}

function inboxFindRow_(supplier, invNo) {
  const sheet = inboxLogSheet_();
  if (sheet.getLastRow() < 2) return null;
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, INBOX_LOG_HEADERS.length).getValues();
  for (let i = 0; i < vals.length; i++) {
    const r = inboxRowObj_(vals[i]);
    if (String(r.supplier) === supplier && String(r.invoiceNumber) === invNo) {
      return { processed: r.processed instanceof Date ? inboxFmt_(r.processed, 'dd/MM/yyyy') : String(r.processed), status: r.status };
    }
  }
  return null;
}

// Flags a likely missed invoice for suppliers that come on a regular rhythm
// (≥3 previous invoices): if the gap since the last one is ≥1.6× the usual gap.
function inboxGapCheck_(supplier, invDate) {
  const sheet = inboxLogSheet_();
  if (sheet.getLastRow() < 2) return null;
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, INBOX_LOG_HEADERS.length).getValues();
  const dates = vals.map(inboxRowObj_)
    .filter(function (r) { return r.supplier === supplier && r.invoiceDate instanceof Date && r.invoiceDate < invDate; })
    .map(function (r) { return r.invoiceDate.getTime(); })
    .sort(function (a, b) { return a - b; });
  if (dates.length < 3) return null;
  const gaps = [];
  for (let i = 1; i < dates.length; i++) gaps.push(dates[i] - dates[i - 1]);
  gaps.sort(function (a, b) { return a - b; });
  const usual = gaps[Math.floor(gaps.length / 2)];
  const since = invDate.getTime() - dates[dates.length - 1];
  if (usual > 0 && since >= usual * 1.6) {
    return 'Possible missed invoice between ' + inboxFmt_(new Date(dates[dates.length - 1]), 'dd/MM') + ' and ' + inboxFmt_(invDate, 'dd/MM');
  }
  return null;
}

function inboxRowObj_(v) {
  return {
    processed: v[0], source: v[1], supplier: v[2], invoiceNumber: v[3], invoiceDate: v[4], total: v[5],
    payment: v[6], confidence: v[7], flags: v[8], subject: v[9], driveUrl: v[10], driveFileId: v[11],
    status: v[12], abn: String(v[13] || ''), rawSupplier: v[14], linesJson: v[15],
  };
}

function inboxLogSheet_() {
  const ss = SpreadsheetApp.openById(INBOX_FOOD_SHEET_ID);
  let sh = ss.getSheetByName(INBOX_LOG_TAB);
  if (!sh) {
    sh = ss.insertSheet(INBOX_LOG_TAB);
    sh.getRange(1, 1, 1, INBOX_LOG_HEADERS.length).setValues([INBOX_LOG_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('D:D').setNumberFormat('@');          // keep invoice numbers as text
    sh.getRange('E:E').setNumberFormat('dd/MM/yyyy');
    sh.getRange('F:F').setNumberFormat('$#,##0.00');
  }
  return sh;
}

function inboxScanFolder_() {
  const root = inboxChildFolder_(DriveApp.getRootFolder(), INBOX_ROOT_FOLDER);
  return inboxChildFolder_(root, INBOX_SCAN_FOLDER);
}

function inboxChildFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

// Run once after updating: grants the Google Docs permission the photo→PDF step needs.
function authoriseInvoicePdf() {
  const f = DriveApp.getFileById(DocumentApp.create('tmp-auth').getId());
  f.setTrashed(true);
  Logger.log('Docs permission OK.');
}

// One-off: seed the log with the 13 Paul's Eggs invoices already emailed by hand
// on 30/11/2026, so dupe + missed-week checks work from day one. Run once.
function seedPaulsEggsHistory() {
  const sheet = inboxLogSheet_();
  const s = 'Pauls Eggs (PKD Family Trust)';
  const rows = [
    ['92242', '2026-08-27', 85, 'account'], ['92312', '2026-09-04', 85, 'unknown'], ['92380', '2026-09-11', 85, 'account'],
    ['92452', '2026-09-18', 85, 'account'], ['92516', '2026-09-24', 170, 'account'], ['92586', '2026-10-02', 85, 'unknown'],
    ['92659', '2026-10-09', 85, 'account'], ['92732', '2026-10-16', 85, 'account'], ['92798', '2026-10-23', 85, 'account'],
    ['92861', '2026-10-30', 170, 'account'], ['92921', '2026-11-06', 85, 'account'], ['93055', '2026-11-20', 85, 'account'],
    ['93122', '2026-11-27', 170, 'account'],
  ];
  rows.forEach(function (r) {
    if (inboxFindRow_(s, r[0])) return;
    const d = inboxParseDate_(r[1]);
    sheet.appendRow([new Date(2026, 10, 30), 'manual (chat)', s, r[0], d, r[2], r[3], 'high', '',
      inboxSubject_(s, r[0], d, false), '', '', 'sent', '41574816844', "Paul's Eggs", '']);
  });
  Logger.log('Seeded ' + rows.length + " Paul's Eggs invoices.");
}
