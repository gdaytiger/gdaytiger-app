#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// G'DAY TIGER — SCAN HELPER
// Lets the TigerOS "Scan" button drive the Canon G6065 on the café network.
//
//   TigerOS Scan tap → Apps Script queues a job → this helper (long-polling)
//   picks it up → scans the glass over eSCL/AirScan → uploads the file back →
//   Apps Script runs the normal Invoice Inbox pipeline (read, email, Drive, log).
//
// Runs anywhere with Node 18+ on the café network: the Mac today, a Raspberry Pi
// or café server later (see README.md). No Canon software needed.
//
//   node helper.mjs            run the loop (what the LaunchAgent / systemd runs)
//   node helper.mjs --find     list scanners found on the network
//   node helper.mjs --test     scan the glass once → test-scan.<ext> (no upload)
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bonjour } from 'bonjour-service';

const HERE = dirname(fileURLToPath(import.meta.url));

// ─── config (.env next to this file) ─────────────────────────────────────────
function loadEnv() {
  const f = join(HERE, '.env');
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
loadEnv();

const WEBAPP_URL   = process.env.WEBAPP_URL || '';              // Apps Script web app …/exec
const SECRET       = process.env.SCAN_HELPER_SECRET || '';
const PRINTER_URL  = process.env.PRINTER_URL || '';             // optional, e.g. http://192.168.1.50:80/eSCL
const SCANNER_NAME = process.env.SCANNER_NAME || 'G6000';       // matched against the Bonjour name
const RESOLUTION   = Number(process.env.RESOLUTION || 300);
const ACTIVE_FROM  = Number(process.env.ACTIVE_FROM ?? 5);      // hour (Melbourne) to start listening
const ACTIVE_TO    = Number(process.env.ACTIVE_TO ?? 21);       // hour to stop
const TZ           = 'Australia/Melbourne';

const log = (...a) => console.log(new Date().toLocaleString('en-AU', { timeZone: TZ }), '·', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ─── scanner discovery (mDNS _uscan._tcp) ────────────────────────────────────
async function findScanners(waitMs = 4000) {
  const bonjour = new Bonjour();
  const found = new Map();
  const browser = bonjour.find({ type: 'uscan' }, svc => {
    const ip = (svc.addresses || []).find(a => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || svc.host;
    const rs = (svc.txt && svc.txt.rs) || 'eSCL';
    found.set(svc.name, { name: svc.name, url: `http://${ip}:${svc.port}/${String(rs).replace(/^\/+/, '')}` });
  });
  await sleep(waitMs);
  browser.stop();
  bonjour.destroy();
  return [...found.values()];
}

let scannerBase = PRINTER_URL.replace(/\/+$/, '');
async function scannerUrl(forceRefresh = false) {
  if (scannerBase && !forceRefresh) return scannerBase;
  if (PRINTER_URL && !forceRefresh) return (scannerBase = PRINTER_URL.replace(/\/+$/, ''));
  const list = await findScanners();
  const pick = list.find(s => s.name.toLowerCase().includes(SCANNER_NAME.toLowerCase())) || list[0];
  if (!pick) throw new Error('No scanner found on the network (is the printer on?)');
  scannerBase = pick.url;
  log('Scanner:', pick.name, '→', scannerBase);
  return scannerBase;
}

// ─── eSCL scan ───────────────────────────────────────────────────────────────
const tag = (xml, name) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}>([^<]*)</(?:\\w+:)?${name}>`, 'g'))].map(m => m[1]);

async function capabilities(base) {
  const r = await fetch(`${base}/ScannerCapabilities`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`ScannerCapabilities HTTP ${r.status}`);
  const xml = await r.text();
  // Platen section only (some models list an ADF too)
  const platen = (xml.match(/<(?:\w+:)?Platen>[\s\S]*?<\/(?:\w+:)?Platen>/) || [xml])[0];
  const formats = new Set([...tag(platen, 'DocumentFormatExt'), ...tag(platen, 'DocumentFormat')]);
  const res = tag(platen, 'XResolution').map(Number).filter(Boolean);
  return {
    maxW: Math.max(...tag(platen, 'MaxWidth').map(Number), 0) || 2550,
    maxH: Math.max(...tag(platen, 'MaxHeight').map(Number), 0) || 3507,
    format: formats.has('application/pdf') ? 'application/pdf' : 'image/jpeg',
    resolution: res.length ? res.reduce((b, x) => (Math.abs(x - RESOLUTION) < Math.abs(b - RESOLUTION) ? x : b)) : RESOLUTION,
  };
}

async function scanOnce() {
  let base = await scannerUrl();
  let cap;
  try {
    cap = await capabilities(base);
  } catch (e) {
    // IP may have changed (DHCP) — rediscover once
    if (PRINTER_URL) throw e;
    base = await scannerUrl(true);
    cap = await capabilities(base);
  }
  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.63</pwg:Version>
  <pwg:ScanRegions>
    <pwg:ScanRegion>
      <pwg:XOffset>0</pwg:XOffset><pwg:YOffset>0</pwg:YOffset>
      <pwg:Width>${Math.min(cap.maxW, 2550)}</pwg:Width><pwg:Height>${Math.min(cap.maxH, 3508)}</pwg:Height>
      <pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>
    </pwg:ScanRegion>
  </pwg:ScanRegions>
  <pwg:InputSource>Platen</pwg:InputSource>
  <scan:ColorMode>RGB24</scan:ColorMode>
  <scan:XResolution>${cap.resolution}</scan:XResolution>
  <scan:YResolution>${cap.resolution}</scan:YResolution>
  <pwg:DocumentFormat>${cap.format}</pwg:DocumentFormat>
  <scan:DocumentFormatExt>${cap.format}</scan:DocumentFormatExt>
</scan:ScanSettings>`;

  let job;
  for (let attempt = 0; attempt < 6; attempt++) {
    job = await fetch(`${base}/ScanJobs`, {
      method: 'POST', headers: { 'Content-Type': 'text/xml' }, body: settings,
      redirect: 'manual', signal: AbortSignal.timeout(20000),
    });
    if (job.status === 201) break;
    if (job.status === 503) { await sleep(2000); continue; }   // busy / warming up
    throw new Error(`Scanner refused the job (HTTP ${job.status})`);
  }
  if (job.status !== 201) throw new Error('Scanner busy — try again in a moment');
  const loc = job.headers.get('location');
  if (!loc) throw new Error('Scanner gave no job location');
  const jobUrl = new URL(loc, base + '/').href.replace(/\/+$/, '');

  for (let attempt = 0; attempt < 40; attempt++) {
    const doc = await fetch(`${jobUrl}/NextDocument`, { signal: AbortSignal.timeout(90000) });
    if (doc.status === 200) {
      const buf = Buffer.from(await doc.arrayBuffer());
      const mime = (doc.headers.get('content-type') || cap.format).split(';')[0].trim();
      fetch(jobUrl, { method: 'DELETE' }).catch(() => {});   // tidy up; some models need it
      return { buf, mime };
    }
    if (doc.status === 503 || (doc.status === 404 && attempt < 3)) { await sleep(1500); continue; }
    throw new Error(`Scan failed (HTTP ${doc.status})`);
  }
  throw new Error('Scan timed out');
}

// ─── Apps Script calls ───────────────────────────────────────────────────────
async function callApps(payload, timeoutMs = 40000) {
  const r = await fetch(`${WEBAPP_URL}?secret=${encodeURIComponent(SECRET)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'scanHelper', host: hostname(), ...payload }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`Apps Script returned non-JSON (HTTP ${r.status}): ${text.slice(0, 120)}`); }
}

function melbHour() {
  return Number(new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: 'numeric', hour12: false }).format(new Date()));
}

async function handleJob(job) {
  log('Scan requested — job', job.id.slice(0, 8));
  try {
    const { buf, mime } = await scanOnce();
    log(`Scanned ${(buf.length / 1024).toFixed(0)} KB (${mime}) — uploading`);
    await callApps({ op: 'update', jobId: job.id, status: 'reading' }).catch(() => {});
    const ext = mime.includes('pdf') ? 'pdf' : 'jpg';
    const res = await callApps({
      op: 'upload', jobId: job.id, mimeType: mime,
      filename: `scan-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`,
      base64: buf.toString('base64'),
    }, 120000);
    log(res.ok ? `Done: ${res.duplicate ? 'duplicate — ' + res.message : res.subject}` : `Failed: ${res.error}`);
  } catch (e) {
    log('Scan error:', e.message);
    await callApps({ op: 'update', jobId: job.id, status: 'error', message: e.message }).catch(() => {});
  }
}

async function loop() {
  if (!WEBAPP_URL || !SECRET) {
    console.error('Missing WEBAPP_URL or SCAN_HELPER_SECRET in scan-helper/.env');
    process.exit(1);
  }
  log(`Scan helper running on ${hostname()} — listening ${ACTIVE_FROM}:00–${ACTIVE_TO}:00`);
  scannerUrl().catch(e => log('Scanner not found yet:', e.message));
  let backoff = 2000;
  for (;;) {
    const h = melbHour();
    if (h < ACTIVE_FROM || h >= ACTIVE_TO) { await sleep(5 * 60 * 1000); continue; }
    try {
      const started = Date.now();
      const res = await callApps({ op: 'poll', holdMs: 25000 });
      backoff = 2000;
      if (!res.ok) { log('Poll error:', res.error); await sleep(10000); continue; }
      if (res.job) await handleJob(res.job);
      else if (Date.now() - started < 3000) await sleep(3000);   // never hammer if the server answers instantly
    } catch (e) {
      log('Connection problem:', e.message, `— retrying in ${backoff / 1000}s`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60000);
    }
  }
}

// ─── CLI ─────────────────────────────────────────────────────────────────────
const arg = process.argv[2];
if (arg === '--find') {
  const list = await findScanners(5000);
  console.log(list.length ? list.map(s => `${s.name}  →  ${s.url}`).join('\n') : 'No eSCL scanners found.');
  process.exit(0);
} else if (arg === '--test') {
  const { buf, mime } = await scanOnce();
  const out = join(HERE, `test-scan.${mime.includes('pdf') ? 'pdf' : 'jpg'}`);
  writeFileSync(out, buf);
  console.log(`Scanned ${(buf.length / 1024).toFixed(0)} KB (${mime}) → ${out}`);
  process.exit(0);
} else {
  await loop();
}
