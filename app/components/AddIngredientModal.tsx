'use client';

import { glassButtonStyle, glassButtonActiveStyle, glassButtonPrimaryStyle } from '@/app/lib/theme';

import { useEffect, useState } from 'react';
import { CircleCheck } from 'lucide-react';

type Match = {
  supplier: string;
  file: string;
  date: string;
  line: string;
  prices: number[];
  suggestedPrice: number;
  suggestedUnit?: string;
};

type SearchResponse = { ok: boolean; error?: string; matches?: Match[]; count?: number; note?: string };
type AddResponse = { ok: boolean; error?: string; name?: string; supplier?: string; synced?: boolean; scannerWired?: boolean;
  replaced?: string; oldPrice?: number | null; price?: number };
// An ingredient already in Supplier Prices (from /api/ingredient-prices).
export type ExistingIngredient = { key: string; name: string; price: number; unit: string; supplier: string };

// Coffee-sheet keys: those cells are fed by fixed parsers, so they can't be swapped
// for a new SKU from here (Apps Script replaceIngredient_ only handles FOOD cells).
const COFFEE_KEY = /^(coffee_beans|chai|chocolate|straw|cup_|lid_|sungold_|happy_soy|alt_dairy_|fbomb|decaf_beans|matcha|milk_gelato)/;

// Title-case a raw query for the default ingredient name.
function titleCase(s: string) {
  return s.trim().replace(/\b\w/g, c => c.toUpperCase());
}

// 5Ways' invoice OCR only exposes a reliable item CODE (e.g. "KFF"), not the
// product name, so it needs a different prompt/default to every other supplier
// (which match on description text and can default straight from the search).
function is5Ways(supplierName: string) {
  return /5\s*ways/i.test(supplierName);
}

// Keep only the most recent invoice per supplier. Matches arrive newest-first
// from the API, so the first time we see a supplier is its latest invoice.
function newestPerSupplier(ms: Match[]) {
  const seen = new Set<string>();
  const out: Match[] = [];
  for (const m of ms) {
    const key = m.supplier.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

// Category columns per costing sheet (must match the sheet headers).
const CATEGORIES: Record<'food' | 'coffee', string[]> = {
  food: ['Bread', 'Meats', 'Cheese', 'Vegetables', 'Sauces', 'Made in House', 'Extras', 'Packaging', 'Pantry'],
  coffee: ['Coffee', 'Milk', 'Extras', 'Packaging', 'Made in House'],
};

export default function AddIngredientModal({
  open,
  onClose,
  onSuccess,
  prefill,
  ingredients = [],
}: {
  open: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  // Optional starting values, e.g. from a "NEW SKU" row on the dashboard.
  // From a NEW SKU row, the scan has already read the line: supplier, price, date and
  // (5Ways) the item code — so no invoice search is needed.
  prefill?: { query?: string; supplier?: string; price?: number; sig?: string; code?: string; date?: string };
  // Existing ingredients, for "Replace existing".
  ingredients?: ExistingIngredient[];
}) {
  const fromScan = !!prefill?.query && prefill?.price != null;
  const [query, setQuery] = useState(prefill?.query ?? '');
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(fromScan);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [matches, setMatches] = useState<Match[]>([]);
  const [note, setNote] = useState<string | null>(null);

  // Confirm-form fields
  const [name, setName] = useState(prefill?.query ? titleCase(prefill.query) : '');
  const [price, setPrice] = useState(prefill?.price != null ? String(prefill.price) : '');
  const [unit, setUnit] = useState('');
  const [supplier, setSupplier] = useState(prefill?.supplier ?? '');
  const [type, setType] = useState<'food' | 'coffee'>('food');
  const [category, setCategory] = useState('');
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [matchKeyword, setMatchKeyword] = useState(
    fromScan ? (prefill?.code || (is5Ways(prefill?.supplier ?? '') ? '' : titleCase(prefill?.query ?? ''))) : '');
  // Add as a new ingredient, or swap the new SKU in for one already in the costings.
  const [mode, setMode] = useState<'add' | 'replace'>('add');
  const [replaceKey, setReplaceKey] = useState('');
  const replaceable = ingredients.filter(i => !COFFEE_KEY.test(i.key)).sort((a, b) => a.name.localeCompare(b.name));
  const target = replaceable.find(i => i.key === replaceKey);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<AddResponse | null>(null);

  // No reset effect needed: the parent mounts this modal only while open, so
  // each open starts from these initial state values.

  const runSearch = async () => {
    const q = query.trim();
    if (q.length < 2) return;
    setSearching(true); setSearched(false); setSearchError(null); setMatches([]); setNote(null); setSelectedIdx(null);
    if (!name) setName(titleCase(q));
    try {
      const res = await fetch('/api/find-ingredient-price', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }),
      });
      const raw = await res.text();
      let data: SearchResponse;
      try {
        data = JSON.parse(raw);
      } catch {
        // Non-JSON (e.g. a gateway timeout page) — show a readable message.
        setSearchError(res.status === 504 || /timeout/i.test(raw)
          ? 'The search timed out. If this is the first run, build the invoice cache (see notes), then try again.'
          : `Unexpected response (HTTP ${res.status}).`);
        return;
      }
      if (!res.ok || !data.ok) { setSearchError(data.error || `HTTP ${res.status}`); }
      else {
        // One card per supplier — the most recent invoice from each.
        const ms = newestPerSupplier(data.matches || []);
        setMatches(ms);
        setNote(data.note || null);
        // Auto-fill from the newest match so cost + weight + supplier populate
        // with no click. User can switch supplier (if several) or edit the price.
        if (ms.length > 0) {
          const m0 = ms[0];
          setSelectedIdx(0);
          setSupplier(m0.supplier);
          setPrice(String(m0.suggestedPrice));
          if (m0.suggestedUnit) setUnit(m0.suggestedUnit);
          // 5Ways matches on item code, not name — leave blank so it's a deliberate entry.
          setMatchKeyword(is5Ways(m0.supplier) ? '' : titleCase(q));
        }
      }
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false); setSearched(true);
    }
  };

  // A NEW SKU row already carries the scanned price, so there's nothing to search for
  // (the invoice-text search can't read 5Ways' column layout anyway). Only a plain
  // prefilled query with no price kicks off a search.
  useEffect(() => {
    // Intentional one-shot kickoff on mount; the modal is remounted per-open.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (prefill?.query && !fromScan) runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickMatch = (idx: number, chosenPrice?: number) => {
    const m = matches[idx];
    setSelectedIdx(idx);
    setSupplier(m.supplier);
    setPrice(String(chosenPrice ?? m.suggestedPrice));
    if (m.suggestedUnit) setUnit(m.suggestedUnit);
    if (!name) setName(titleCase(query));
    setMatchKeyword(is5Ways(m.supplier) ? '' : titleCase(query.trim()));
  };

  const canSubmit = mode === 'replace'
    ? !!target && Number(price) > 0 && !submitting
    : name.trim().length >= 2 && Number(price) > 0 && !!category && !submitting;

  const submit = async () => {
    setSubmitting(true); setError(null);
    try {
      const res = await fetch('/api/add-ingredient', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'replace' ? {
          mode: 'replace',
          replaceKey,
          price: Number(price),
          invoicePrice: prefill?.price ?? (selectedIdx != null ? matches[selectedIdx]?.suggestedPrice : undefined) ?? Number(price),
          supplier: supplier.trim(),
          matchKeyword: matchKeyword.trim(),
          sig: prefill?.sig ?? '',
          description: prefill?.query ?? query.trim(),
        } : {
          name: name.trim(),
          price: Number(price),
          unit: unit.trim() || 'unit',
          supplier: supplier.trim() || 'Other',
          type,
          category,
          sig: prefill?.sig ?? '',
          matchKeyword: matchKeyword.trim(),
        }),
      });
      const data: AddResponse = await res.json();
      if (!res.ok || !data.ok) { setError(data.error || `HTTP ${res.status}`); }
      else { setDone(data); onSuccess?.(); }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const inputCls = 'w-full text-sm px-3 py-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all';
  const inputStyle = { background: 'var(--tint-neutral)', border: '1px solid var(--line-neutral)' } as const;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--scrim)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-2xl"
        style={{ border: '1px solid var(--line-neutral)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--line-neutral)' }}>
          <div>
            <h2 className="text-base font-bold text-gray-800">Add Supplier Ingredient</h2>
            <p className="text-xs text-gray-500 mt-0.5">Type what you bought — we&rsquo;ll find a price in your recent invoices.</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-2xl leading-none" aria-label="Close">×</button>
        </div>

        {done ? (
          <div className="p-6 text-center">
            <CircleCheck size={36} strokeWidth={2} aria-hidden style={{ display: 'block', margin: '0 auto 8px', color: 'var(--color-success)' }} />
            <p className="text-sm font-semibold text-gray-800">
              {done.replaced
                ? <>&ldquo;{done.replaced}&rdquo; now uses the new {done.supplier} SKU{done.oldPrice != null ? ` — $${done.oldPrice.toFixed(2)} → $${(done.price ?? 0).toFixed(2)}` : ''}.</>
                : <>Added &ldquo;{done.name}&rdquo;{done.supplier ? ` (${done.supplier})` : ''}.</>}
            </p>
            {done.replaced && <p className="text-xs text-gray-500 mt-1">Every costing that uses it has been re-priced.</p>}
            <p className="text-xs text-gray-500 mt-1">
              {done.synced ? 'It now appears in Supplier Prices.' : 'It will appear after the next price sync (~30 min).'}
            </p>
            <p className="text-[10px] text-gray-400 mt-1">
              {done.scannerWired ? 'Wired into the invoice scanner — future invoices will auto-update this price.' : 'Not wired to the scanner — this price won’t auto-update from future invoices.'}
            </p>
            <button onClick={onClose} className="mt-4" style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}>Done</button>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* Step 1 — search */}
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Item</label>
              <div className="flex gap-2 mt-1">
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') runSearch(); }}
                  placeholder="E.G. BACON"
                  autoFocus
                  className={inputCls}
                  style={inputStyle}
                />
                <button
                  onClick={runSearch}
                  disabled={query.trim().length < 2 || searching}
                  className="disabled:opacity-40"
                  style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle }}
                >{searching ? 'Searching…' : 'Find price'}</button>
              </div>
            </div>

            {searchError && <p className="text-xs text-[color:var(--color-danger)]">{searchError}</p>}

            {/* From a NEW SKU row: the scanned invoice line */}
            {fromScan && (
              <div className="rounded-lg px-3 py-2" style={{ background: 'var(--color-brand-peach)', border: '1px solid var(--color-brand-peach)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-gray-700 uppercase">{prefill?.supplier} · new SKU{prefill?.code ? ` ${prefill.code}` : ''}</span>
                  {prefill?.date && <span className="text-[10px] text-gray-500">{prefill.date.slice(0, 10)}</span>}
                </div>
                <div className="flex items-baseline justify-between gap-2 mt-0.5">
                  <span className="text-xs text-gray-700 truncate">{prefill?.query}</span>
                  <span className="text-sm font-bold shrink-0" style={{ color: 'var(--color-ink-label)', fontVariantNumeric: 'tabular-nums' }}>${(prefill?.price ?? 0).toFixed(2)}</span>
                </div>
                <p className="text-[10px] text-gray-600 mt-1 leading-snug">Read from the invoice by the supplier scan. Adjust the price below if the pack size differs.</p>
              </div>
            )}

            {/* Step 2 — matches */}
            {searched && !searchError && (
              matches.length === 0 ? (
                <p className="text-xs text-gray-500 uppercase">
                  {note
                    ? 'Invoice cache is still being built — try again shortly, or add it manually below.'
                    : <>No invoice match for &ldquo;{query.trim()}&rdquo; in recent invoices. You can still add it manually below.</>}
                </p>
              ) : (
                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-gray-500">
                    {matches.length === 1 ? 'Most recent invoice' : 'Most recent invoice — pick a supplier'}
                  </label>
                  {matches.map((m, idx) => (
                    <div
                      key={idx}
                      onClick={() => pickMatch(idx)}
                      title={m.line}
                      className={`rounded-lg px-3 py-2 transition-colors ${matches.length > 1 ? 'cursor-pointer' : ''}`}
                      style={{
                        background: selectedIdx === idx ? 'var(--color-brand-peach)' : 'var(--tint-neutral)',
                        border: selectedIdx === idx ? '1px solid var(--color-brand-peach)' : '1px solid var(--line-neutral)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-gray-700 uppercase">{m.supplier}</span>
                        <span className="text-[10px] text-gray-400">{m.date}</span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2 mt-0.5">
                        <span className="text-xs text-gray-600 truncate">{titleCase(query.trim())}</span>
                        <span className="text-sm font-bold shrink-0" style={{ color: 'var(--color-ink-label)', fontVariantNumeric: 'tabular-nums' }}>
                          ${m.suggestedPrice.toFixed(2)}{m.suggestedUnit ? ` /${m.suggestedUnit}` : ''}
                        </span>
                      </div>
                    </div>
                  ))}
                  <p className="text-[10px] text-gray-400 leading-snug">Price auto-detected from the invoice. Adjust it below if the line read wrong.</p>
                </div>
              )
            )}

            {/* Step 3 — confirm fields (shown once searched, even with no matches) */}
            {searched && !searchError && (
              <div className="space-y-3 pt-1">
                <div className="flex gap-2">
                  {([['add', 'Add as new'], ['replace', 'Replace existing']] as const).map(([m, label]) => (
                    <button key={m} onClick={() => setMode(m)} className="flex-1"
                      style={mode === m ? { ...glassButtonStyle, ...glassButtonActiveStyle } : glassButtonStyle}>{label}</button>
                  ))}
                </div>

                {mode === 'replace' && (
                  <div className="space-y-3">
                    <div>
                      <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Ingredient it replaces</label>
                      <select value={replaceKey} onChange={e => setReplaceKey(e.target.value)} className={`${inputCls} mt-1`} style={inputStyle}>
                        <option value="">Choose…</option>
                        {replaceable.map(i => (
                          <option key={i.key} value={i.key}>{i.name} — ${i.price.toFixed(2)} · {i.supplier}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-bold uppercase tracking-wider text-gray-500">
                        Price for costings ($){target ? ` — per ${target.unit}` : ''}
                      </label>
                      <input value={price} onChange={e => setPrice(e.target.value)} inputMode="decimal" placeholder="0.00" className={`${inputCls} mt-1`} style={inputStyle} />
                      <p className="text-[10px] text-gray-400 mt-1 leading-snug">
                        {target ? `Now $${target.price.toFixed(2)} per ${target.unit}. ` : ''}
                        If the new SKU&rsquo;s pack is a different size (e.g. a 2kg bag vs a price per kg), enter the price per the existing unit — future invoices are converted the same way.
                      </p>
                    </div>
                  </div>
                )}

                {mode === 'add' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Name</label>
                    <input value={name} onChange={e => setName(e.target.value)} className={`${inputCls} mt-1`} style={inputStyle} />
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Price ($)</label>
                    <input value={price} onChange={e => setPrice(e.target.value)} inputMode="decimal" placeholder="0.00" className={`${inputCls} mt-1`} style={inputStyle} />
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Unit / pack</label>
                    <input value={unit} onChange={e => setUnit(e.target.value)} placeholder="E.G. KG, 5KG BOX" className={`${inputCls} mt-1`} style={inputStyle} />
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Supplier</label>
                    <input value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="E.G. 5WAYS" className={`${inputCls} mt-1`} style={inputStyle} />
                  </div>
                </div>
                )}

                <div>
                  <label className="text-xs font-bold uppercase tracking-wider text-gray-500">
                    Scanner match {is5Ways(supplier) ? '(5Ways item code)' : '(optional)'}
                  </label>
                  <input
                    value={matchKeyword}
                    onChange={e => setMatchKeyword(e.target.value)}
                    placeholder={is5Ways(supplier) ? 'e.g. KFF — check the invoice' : 'e.g. bacon'}
                    className={`${inputCls} mt-1`}
                    style={inputStyle}
                  />
                  <p className="text-[10px] text-gray-400 mt-1 leading-snug">
                    {is5Ways(supplier)
                      ? '5Ways matches invoices by item code, not product name — find it printed on the invoice (e.g. "KFF"). Leave blank to skip auto-updates.'
                      : 'Lets future invoices from this supplier auto-update this price. Leave blank to skip — only works for suppliers we already scan (5Ways, Sciclunas, Uncle’s, Woolworths, Dench, PFD Foods, Trio Supplies).'}
                  </p>
                </div>

                {mode === 'add' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Costings sheet</label>
                    <div className="flex gap-2 mt-1">
                      {(['food', 'coffee'] as const).map(t => (
                        <button
                          key={t}
                          onClick={() => { setType(t); setCategory(''); }}
                          className="flex-1"
                          style={type === t ? { ...glassButtonStyle, ...glassButtonActiveStyle } : glassButtonStyle}
                        >{t}</button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase tracking-wider text-gray-500">Category</label>
                    <select
                      value={category}
                      onChange={e => setCategory(e.target.value)}
                      className={`${inputCls} mt-1`}
                      style={inputStyle}
                    >
                      <option value="">Choose…</option>
                      {CATEGORIES[type].map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                </div>
                )}

                {error && <p className="text-xs text-[color:var(--color-danger)]">{error}</p>}

                <button
                  onClick={submit}
                  disabled={!canSubmit}
                  className="w-full disabled:opacity-40"
                  style={{ ...glassButtonStyle, ...glassButtonPrimaryStyle, width: '100%' }}
                >{mode === 'replace'
                    ? (submitting ? 'Replacing…' : target ? `Replace ${target.name}` : 'Replace')
                    : (submitting ? 'Adding…' : 'Add to Supplier Prices')}</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
