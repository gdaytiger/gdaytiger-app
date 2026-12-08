import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';

// Adds a custom ingredient (chosen from an invoice match) to the dynamic
// CustomIngredients tab via the shared AddProduct Apps Script Web App, which
// then re-syncs ingredient prices to Notion. Reuses /api/add-product env vars.

export const maxDuration = 60; // Apps Script also runs a full price-sync after writing

type Body = {
  name?: string;
  price?: number;
  unit?: string;
  supplier?: string;
  type?: 'food' | 'coffee';   // which costing sheet
  category?: string;          // which category column within that sheet
  sig?: string;               // unmapped-SKU id, when added from a NEW SKU prompt
  matchKeyword?: string;      // invoice item code / description keyword — wires this
                              // ingredient into the recurring invoice scanner if supplied
  // Replace mode: the new SKU takes over an existing FOOD ingredient's cell instead of
  // adding a new one (Apps Script AddIngredient.gs → replaceIngredient_).
  mode?: 'add' | 'replace';
  replaceKey?: string;        // ingredient key being replaced
  invoicePrice?: number;      // price as invoiced (price = what goes in the costings cell)
  description?: string;       // invoice line, for clearing the NEW SKU badge
};

export async function POST(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const url = process.env.ADD_PRODUCT_WEBAPP_URL;
  const secret = process.env.ADD_PRODUCT_SECRET;
  if (!url || !secret) {
    return NextResponse.json(
      { ok: false, error: 'ADD_PRODUCT_WEBAPP_URL or ADD_PRODUCT_SECRET not configured' },
      { status: 500 },
    );
  }

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 });
  }

  if (body.mode === 'replace') {
    if (!body.replaceKey) return NextResponse.json({ ok: false, error: 'choose the ingredient to replace' }, { status: 400 });
    if (typeof body.price !== 'number' || body.price <= 0) {
      return NextResponse.json({ ok: false, error: 'price must be a positive number' }, { status: 400 });
    }
    return forward(url, secret, {
      action: 'replaceIngredient',
      key: body.replaceKey,
      price: body.price,
      invoicePrice: typeof body.invoicePrice === 'number' ? body.invoicePrice : body.price,
      supplier: (body.supplier || '').toString().trim(),
      matchKeyword: (body.matchKeyword || '').toString().trim(),
      sig: (body.sig || '').toString(),
      description: (body.description || '').toString(),
    });
  }

  const name = (body.name || '').toString().trim();
  if (!name) {
    return NextResponse.json({ ok: false, error: 'name required' }, { status: 400 });
  }
  if (typeof body.price !== 'number' || body.price <= 0) {
    return NextResponse.json({ ok: false, error: 'price must be a positive number' }, { status: 400 });
  }
  const type = body.type === 'coffee' ? 'coffee' : 'food';
  const category = (body.category || '').toString().trim();
  if (!category) {
    return NextResponse.json({ ok: false, error: 'category required' }, { status: 400 });
  }

  return forward(url, secret, {
    action: 'addCustomIngredient',
    name,
    price: body.price,
    unit: (body.unit || 'unit').toString().trim() || 'unit',
    supplier: (body.supplier || 'Other').toString().trim() || 'Other',
    type,
    category,
    sig: (body.sig || '').toString(),
    matchKeyword: (body.matchKeyword || '').toString().trim(),
  });
}

// POSTs an action to the AddProduct Apps Script web app and relays its JSON reply.
async function forward(url: string, secret: string, payload: Record<string, unknown>) {
  try {
    const upstream = await fetch(`${url}?secret=${encodeURIComponent(secret)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
    const text = await upstream.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return NextResponse.json(
        { ok: false, error: 'Apps Script returned non-JSON', raw: text.slice(0, 500) },
        { status: 502 },
      );
    }
    return NextResponse.json(data, { status: upstream.ok ? 200 : upstream.status });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: 'upstream call failed: ' + msg }, { status: 502 });
  }
}
