import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';

// INVOICE INBOX — TigerOS front door for photos / drag-and-drop invoices.
// The heavy lifting (Claude read → email gday@ → file in Drive → log → prices)
// lives in apps-script/InvoiceInbox.js, reached through the shared AddProduct
// web app (action: 'invoiceInbox'). Scanner files skip this route entirely —
// Apps Script picks them up from Drive on a 5-minute trigger.
//
//   GET    → recent invoices (log tab) + scanner online status;  ?job=<id> → scan job status
//   POST   → multipart { file, source } — one invoice per request
//            JSON { op: 'requestScan' } — Scan button (see scan-helper/)
//   PATCH  → { row, supplier, invoiceNumber, invoiceDate } — approve a held invoice and send it
//            (or fix one already sent and re-send)

export const maxDuration = 60; // Claude read + Drive + Gmail inside Apps Script

const MAX_BYTES = 4 * 1024 * 1024; // Vercel request cap is 4.5MB; client shrinks photos first
const ALLOWED = /^(application\/pdf|image\/(jpeg|png|webp|gif))$/i;

async function callInbox(payload: Record<string, unknown>) {
  const url = process.env.ADD_PRODUCT_WEBAPP_URL;
  const secret = process.env.ADD_PRODUCT_SECRET;
  if (!url || !secret) {
    return NextResponse.json(
      { ok: false, error: 'ADD_PRODUCT_WEBAPP_URL or ADD_PRODUCT_SECRET not configured' },
      { status: 500 },
    );
  }
  try {
    const upstream = await fetch(`${url}?secret=${encodeURIComponent(secret)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'invoiceInbox', ...payload }),
      cache: 'no-store',
    });
    const text = await upstream.text();
    try {
      return NextResponse.json(JSON.parse(text), { status: upstream.ok ? 200 : upstream.status });
    } catch {
      return NextResponse.json(
        { ok: false, error: 'Apps Script returned non-JSON', raw: text.slice(0, 500) },
        { status: 502 },
      );
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: 'upstream call failed: ' + msg }, { status: 502 });
  }
}

export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const jobId = req.nextUrl.searchParams.get('job');
  if (jobId) return callInbox({ op: 'scanStatus', jobId: jobId.slice(0, 64) });
  return callInbox({ op: 'list', limit: 40 });
}

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;

  // JSON body = Scan button (queues a job for the scan helper on the café network)
  if ((req.headers.get('content-type') || '').includes('application/json')) {
    const body = await req.json().catch(() => ({}));
    if (body?.op === 'requestScan') return callInbox({ op: 'requestScan' });
    return NextResponse.json({ ok: false, error: 'unknown op' }, { status: 400 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'expected a file upload' }, { status: 400 });
  }
  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'no file' }, { status: 400 });
  }
  if (!ALLOWED.test(file.type)) {
    return NextResponse.json({ ok: false, error: `Can't read ${file.type || 'that file type'} — PDF or photo only` }, { status: 415 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: 'File over 4MB — email it to gday@ instead' }, { status: 413 });
  }

  const base64 = Buffer.from(await file.arrayBuffer()).toString('base64');
  const source = (form.get('source') || 'upload').toString().slice(0, 20);
  return callInbox({ op: 'process', base64, mimeType: file.type, filename: file.name, source });
}

export async function PATCH(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  let body: { row?: number; supplier?: string; invoiceNumber?: string; invoiceDate?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 });
  }
  if (!body.row) return NextResponse.json({ ok: false, error: 'row required' }, { status: 400 });
  return callInbox({
    op: 'correct',
    row: body.row,
    supplier: (body.supplier || '').trim(),
    invoiceNumber: (body.invoiceNumber || '').trim(),
    invoiceDate: (body.invoiceDate || '').trim(),
  });
}
