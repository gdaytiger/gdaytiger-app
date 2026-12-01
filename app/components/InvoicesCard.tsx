'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, FileUp, ScanLine, RefreshCw, AlertTriangle, CheckCircle2, Loader2, ExternalLink } from 'lucide-react';
import { glassTileStyle, glassButtonStyle, glassButtonActiveStyle, glassButtonPrimaryStyle } from '@/app/lib/theme';
import { Pill } from '@/app/components/ui';

// INVOICES tab of the Suppliers widget — scan, snap, drop or upload an invoice; Apps Script reads it with
// Claude, emails gday@ as "<Supplier> Invoice Number: <No.> Date: <dd/mm/yyyy>",
// files it in Drive and logs it. Scanner (Canon G6065) files arrive via the
// Drive "_Scan Inbox" folder and show up in the list below on their own.

type Job = {
  id: string;
  name: string;
  status: 'shrinking' | 'queued' | 'scanning' | 'reading' | 'done' | 'duplicate' | 'error';
  message?: string;
  subject?: string;
  flags?: string[];
  driveUrl?: string;
};

type LogItem = {
  row: number;
  processed: string;
  source: string;
  supplier: string;
  invoiceNumber: string;
  invoiceDate: string;
  total: number | null;
  payment: string;
  flags: string[];
  subject: string;
  driveUrl: string;
  status: string;
};

const LABEL: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' };
// Same highlight as the selected Prices / Invoices tab above
const TILE_H = 62;   // TigerOS standard tile height (same as the tabs above)
const SELECTED: React.CSSProperties = { background: 'rgba(251,205,173,0.12)', border: '1px solid var(--color-brand-peach)', boxShadow: 'var(--glass-shadow)' };
// Matches the Prices / Invoices tab labels above
const BTN_TEXT: React.CSSProperties = { fontFamily: '"stolzl", sans-serif', letterSpacing: '0.04em' };
const MAX_EDGE = 2200;      // px — plenty for handwriting, keeps uploads ~0.5MB
const UPLOAD_LIMIT = 4 * 1024 * 1024;

// Shrink phone photos before upload (Vercel caps requests at 4.5MB).
async function prepareFile(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024 && /jpeg|png/.test(file.type)) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob: Blob = await new Promise((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('encode failed'))), 'image/jpeg', 0.85));
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // e.g. HEIC on desktop Chrome — let the server reject it with a clear message
  }
}

export default function InvoicesCard({ active = true, onNeedsCheck }: { active?: boolean; onNeedsCheck?: (n: number) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [log, setLog] = useState<LogItem[] | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fixing, setFixing] = useState<number | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [scanner, setScanner] = useState<{ online: boolean; host?: string } | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const loadLog = useCallback(async () => {
    try {
      const r = await fetch('/api/invoice-inbox', { cache: 'no-store' });
      if (r.status === 401) { window.location.assign('/login'); return; }
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'failed');
      setLog(d.items);
      if (d.scanner) setScanner(d.scanner);
      setLogError(null);
    } catch (e) {
      setLogError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // Load on mount (for the tile badge) and again each time the tab is opened.
  useEffect(() => { void Promise.resolve().then(loadLog); }, [active, loadLog]);

  const patchJob = (id: string, p: Partial<Job>) => setJobs(js => js.map(j => (j.id === id ? { ...j, ...p } : j)));

  // One at a time, in order — keeps Apps Script's dupe/gap checks honest.
  const enqueue = useCallback((files: File[], source: 'photo' | 'upload') => {
    const fresh: Job[] = files.map(f => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: f.name, status: 'shrinking' }));
    setJobs(js => [...fresh, ...js]);
    files.forEach((file, i) => {
      const job = fresh[i];
      queue.current = queue.current.then(async () => {
        try {
          const ready = await prepareFile(file);
          if (ready.size > UPLOAD_LIMIT) {
            patchJob(job.id, { status: 'error', message: 'Over 4MB — email it to gday@ instead' });
            return;
          }
          patchJob(job.id, { status: 'reading' });
          const fd = new FormData();
          fd.append('file', ready);
          fd.append('source', source);
          const r = await fetch('/api/invoice-inbox', { method: 'POST', body: fd });
          const d = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
          if (!d.ok) patchJob(job.id, { status: 'error', message: d.error || 'Failed' });
          else if (d.duplicate) patchJob(job.id, { status: 'duplicate', message: `${d.supplier} #${d.invoiceNumber} — ${d.message}` });
          else patchJob(job.id, { status: 'done', subject: d.subject, flags: d.flags, driveUrl: d.driveUrl });
        } catch (e) {
          patchJob(job.id, { status: 'error', message: e instanceof Error ? e.message : String(e) });
        }
      });
    });
    queue.current = queue.current.then(loadLog);
  }, [loadLog]);

  // Scan button → Apps Script queues a job → scan helper on the café network scans the glass.
  const startScan = useCallback(async () => {
    const id = `scan-${Date.now()}`;
    setJobs(js => [{ id, name: 'Scanner glass', status: 'queued' }, ...js]);
    try {
      const r = await fetch('/api/invoice-inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'requestScan' }),
      });
      const d = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
      if (!d.ok) {
        patchJob(id, { status: 'error', message: d.error || 'Couldn\u2019t start the scan' });
        if (/offline/i.test(d.error || '')) setScanner(s => (s ? { ...s, online: false } : s));
        return;
      }
      const started = Date.now();
      while (Date.now() - started < 3 * 60 * 1000) {
        await new Promise(res => setTimeout(res, 2000));
        const sr = await fetch(`/api/invoice-inbox?job=${encodeURIComponent(d.jobId)}`, { cache: 'no-store' });
        const sd = await sr.json().catch(() => null);
        const job = sd?.job;
        if (!job) continue;
        if (job.status === 'queued' || job.status === 'scanning' || job.status === 'reading') {
          patchJob(id, { status: job.status });
          continue;
        }
        const res = job.result || {};
        if (job.status === 'done' && res.duplicate) patchJob(id, { status: 'duplicate', message: `${res.supplier} #${res.invoiceNumber} \u2014 ${res.message}` });
        else if (job.status === 'done') patchJob(id, { status: 'done', subject: res.subject, flags: res.flags, driveUrl: res.driveUrl });
        else patchJob(id, { status: 'error', message: job.message || res.error || 'Scan failed' });
        loadLog();
        return;
      }
      patchJob(id, { status: 'error', message: 'Timed out \u2014 check the scanner and the Recent list' });
    } catch (e) {
      patchJob(id, { status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, [loadLog]);

  const onPick = (e: React.ChangeEvent<HTMLInputElement>, source: 'photo' | 'upload') => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) enqueue(files, source);
  };

  // Page-wide drag & drop — only while this tab is showing
  useEffect(() => {
    if (!active) return;
    let depth = 0;
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { depth++; setDragging(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) enqueue(files, 'upload');
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [enqueue, active]);

  const busy = jobs.some(j => ['shrinking', 'queued', 'scanning', 'reading'].includes(j.status));
  const scanning = jobs.some(j => j.name === 'Scanner glass' && ['queued', 'scanning', 'reading'].includes(j.status));
  const needsCheck = (log || []).filter(i => i.status === 'sent' && i.flags.some(f => !f.startsWith('Possible missed')));
  useEffect(() => { onNeedsCheck?.(needsCheck.length); }, [needsCheck.length, onNeedsCheck]);

  return (
    <div className="flex flex-col gap-4">
        {/* Capture */}
        <div className="rounded-2xl flex flex-col gap-3" style={dragging ? { outline: '2px dashed var(--color-brand-peach)', outlineOffset: '4px' } : undefined}>
          <div className="grid grid-cols-3 gap-2">
            <button type="button" onClick={startScan} disabled={scanning || scanner?.online === false}
              className="min-w-0 rounded-2xl px-2 flex items-center justify-center gap-2 text-sm font-semibold cursor-pointer disabled:cursor-not-allowed"
              style={{ ...glassTileStyle, ...SELECTED, height: `${TILE_H}px`, color: 'var(--color-ink-label)', opacity: scanner?.online === false ? 0.55 : 1 }}>
              <ScanLine size={17} strokeWidth={2} aria-hidden className="shrink-0" />
              <span className="flex items-center gap-1.5 truncate" style={BTN_TEXT}>
                {scanning ? 'SCANNING…' : 'SCAN'}
                <span role="img" title={scanner == null ? 'Checking scanner' : scanner.online ? 'Scanner ready' : 'Scanner offline — is the Mac on?'}
                  aria-label={scanner == null ? 'Checking scanner' : scanner.online ? 'Scanner ready' : 'Scanner offline'}
                  style={{ width: 7, height: 7, borderRadius: 4, display: 'inline-block', flexShrink: 0,
                    background: scanner == null ? 'var(--color-ink-muted)' : scanner.online ? 'var(--color-success)' : 'var(--color-danger)' }} />
              </span>
            </button>
            <button type="button" onClick={() => cameraRef.current?.click()} className="min-w-0 rounded-2xl px-2 flex items-center justify-center gap-2 text-sm font-semibold cursor-pointer" style={{ ...glassTileStyle, height: `${TILE_H}px`, color: 'var(--color-ink-label)' }}>
              <Camera size={17} strokeWidth={2} aria-hidden className="shrink-0" />
              <span className="truncate" style={BTN_TEXT}>SNAP</span>
            </button>
            <button type="button" onClick={() => filesRef.current?.click()} className="min-w-0 rounded-2xl px-2 flex items-center justify-center gap-2 text-sm font-semibold cursor-pointer" style={{ ...glassTileStyle, height: `${TILE_H}px`, color: 'var(--color-ink-label)' }}>
              <FileUp size={17} strokeWidth={2} aria-hidden className="shrink-0" />
              <span className="truncate" style={BTN_TEXT}>UPLOAD</span>
            </button>
          </div>
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={e => onPick(e, 'photo')} />
          <input ref={filesRef} type="file" accept="application/pdf,image/*" multiple hidden onChange={e => onPick(e, 'upload')} />

          {jobs.length > 0 && (
            <div className="flex flex-col gap-2">
              {jobs.map(j => <JobRow key={j.id} job={j} />)}
              {!busy && <button type="button" className="self-end text-xs underline" style={{ color: 'var(--color-ink-label)' }} onClick={() => setJobs([])}>Clear</button>}
            </div>
          )}
        </div>

        {/* Needs a look */}
        {needsCheck.length > 0 && (
          <div className="rounded-2xl p-4 flex flex-col gap-3" style={glassTileStyle}>
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} strokeWidth={2} aria-hidden style={{ color: 'var(--color-warning)' }} />
              <span className="text-xs tracking-widest uppercase" style={LABEL}>Needs a look</span>
              <Pill tone="danger">{needsCheck.length}</Pill>
            </div>
            {needsCheck.map(i => (
              <div key={i.row} className="rounded-2xl p-3 flex flex-col gap-2" style={glassTileStyle}>
                <LogLine item={i} />
                {fixing === i.row
                  ? <FixForm item={i} onDone={() => { setFixing(null); loadLog(); }} onCancel={() => setFixing(null)} />
                  : <button type="button" className="self-start text-xs" style={glassButtonStyle} onClick={() => setFixing(i.row)}>Fix & re-send</button>}
              </div>
            ))}
          </div>
        )}

        {/* Log — tucked away like The Document's log */}
        {logError && <p className="text-sm text-center" style={{ color: 'var(--color-danger)' }}>Couldn&apos;t load the log: {logError}</p>}
        {log && log.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-center gap-2">
              <button type="button" onClick={() => setShowLog(v => !v)} style={showLog ? { ...glassButtonStyle, ...glassButtonActiveStyle } : glassButtonStyle}>
                {showLog ? 'HIDE LOG' : `SHOW LOG (${log.length})`}
              </button>
              {showLog && (
                <button type="button" onClick={loadLog} aria-label="Refresh" style={glassButtonStyle}>
                  <RefreshCw size={13} strokeWidth={2.25} aria-hidden />
                </button>
              )}
            </div>
            {showLog && log.map(i => <LogRow key={i.row} item={i} />)}
          </div>
        )}
    </div>
  );
}

function JobRow({ job }: { job: Job }) {
  const icon = job.status === 'done' ? <CheckCircle2 size={16} style={{ color: 'var(--color-success)' }} />
    : job.status === 'error' ? <AlertTriangle size={16} style={{ color: 'var(--color-danger)' }} />
    : job.status === 'duplicate' ? <AlertTriangle size={16} style={{ color: 'var(--color-warning)' }} />
    : <Loader2 size={16} className="animate-spin" style={{ color: 'var(--color-ink-label)' }} />;
  const text = job.status === 'shrinking' ? 'Preparing…'
    : job.status === 'queued' ? 'Waking the scanner…'
    : job.status === 'scanning' ? 'Scanning…'
    : job.status === 'reading' ? 'Reading & emailing…'
    : job.status === 'done' ? job.subject
    : job.message;
  return (
    <div className="rounded-2xl px-3 py-2 flex items-start gap-2" style={glassTileStyle}>
      <span className="mt-0.5 shrink-0" aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium break-words">{text}</div>
        <div className="text-xs truncate" style={{ color: 'var(--color-ink-muted)' }}>{job.name}</div>
        {job.flags?.map(f => <div key={f} className="text-xs" style={{ color: 'var(--color-warning)' }}>⚠ {f}</div>)}
      </div>
      {job.driveUrl && <a href={job.driveUrl} target="_blank" rel="noopener noreferrer" aria-label="Open in Drive"><ExternalLink size={14} style={{ color: 'var(--color-ink-label)' }} /></a>}
    </div>
  );
}

// One invoice per tile, same shape as The Document's log rows. Tap → the PDF in Drive.
function LogRow({ item }: { item: LogItem }) {
  const meta = [
    item.invoiceDate || 'no date',
    item.payment === 'account' ? 'on account' : item.payment === 'paid' ? 'paid' : '',
    item.source,
    item.status === 'corrected' ? 'fixed' : '',
    item.flags.length ? `⚠ ${item.flags.length > 1 ? item.flags.length + ' checks' : item.flags[0]}` : '',
  ].filter(Boolean).join(' · ');
  const body = (
    <>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-gray-800 uppercase truncate">{item.supplier} #{item.invoiceNumber || '?'}</div>
        <div className="text-xs text-gray-400 truncate">{meta}</div>
      </div>
      <span className="text-sm font-bold tabular-nums shrink-0" style={{ color: 'var(--color-ink-label)' }}>
        {item.total != null ? `$${item.total.toFixed(2)}` : '—'}
      </span>
      {item.driveUrl && <ExternalLink size={13} strokeWidth={2.25} aria-hidden className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--color-ink-muted)' }} />}
    </>
  );
  const cls = 'group flex items-center gap-3 px-3 rounded-2xl';
  const style = { ...glassTileStyle, minHeight: '62px' };
  return item.driveUrl
    ? <a href={item.driveUrl} target="_blank" rel="noopener noreferrer" className={`${cls} cursor-pointer`} style={style}>{body}</a>
    : <div className={cls} style={style}>{body}</div>;
}

function LogLine({ item }: { item: LogItem }) {
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">
          {item.supplier} <span style={{ color: 'var(--color-ink-label)' }}>#{item.invoiceNumber || '?'}</span>
        </div>
        <div className="text-xs" style={{ color: 'var(--color-ink-label)' }}>
          {item.invoiceDate || 'no date'}
          {item.total != null && ` · $${item.total.toFixed(2)}`}
          {item.payment === 'account' ? ' · on account' : item.payment === 'paid' ? ' · paid' : ''}
          {` · ${item.source} ${item.processed}`}
        </div>
        {item.flags.map(f => <div key={f} className="text-xs" style={{ color: 'var(--color-warning)' }}>⚠ {f}</div>)}
      </div>
      {item.status === 'corrected' && <Pill tone="success">Fixed</Pill>}
      {item.driveUrl && <a href={item.driveUrl} target="_blank" rel="noopener noreferrer" aria-label="Open in Drive"><ExternalLink size={14} style={{ color: 'var(--color-ink-label)' }} /></a>}
    </div>
  );
}

function FixForm({ item, onDone, onCancel }: { item: LogItem; onDone: () => void; onCancel: () => void }) {
  const [supplier, setSupplier] = useState(item.supplier);
  const [invoiceNumber, setInvoiceNumber] = useState(item.invoiceNumber);
  const [invoiceDate, setInvoiceDate] = useState(item.invoiceDate);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = 'w-full rounded-xl px-3 py-2 text-sm bg-white/70 border border-white';

  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      const r = await fetch('/api/invoice-inbox', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ row: item.row, supplier, invoiceNumber, invoiceDate }),
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'failed');
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs" style={{ color: 'var(--color-ink-label)' }}>Supplier (as you want it in the subject)
        <input className={input} value={supplier} onChange={e => setSupplier(e.target.value)} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs" style={{ color: 'var(--color-ink-label)' }}>Invoice number
          <input className={input} value={invoiceNumber} onChange={e => setInvoiceNumber(e.target.value)} />
        </label>
        <label className="text-xs" style={{ color: 'var(--color-ink-label)' }}>Date (dd/mm/yyyy)
          <input className={input} value={invoiceDate} inputMode="numeric" placeholder="27/11/2026" onChange={e => setInvoiceDate(e.target.value)} />
        </label>
      </div>
      {err && <p className="text-xs" style={{ color: 'var(--color-danger)' }}>{err}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={saving} onClick={save} style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}>{saving ? 'Sending…' : 'Save & re-send'}</button>
        <button type="button" disabled={saving} onClick={onCancel} style={glassButtonStyle}>Cancel</button>
      </div>
    </div>
  );
}
