'use client';

// Socials → Reels: save an Instagram reel for what it's ABOUT — a recipe to try, an idea for the
// café, or something to build into TigerOS. TigerOS scrapes it (Apify Instagram Reel Scraper) and
// Claude writes it up so it can be done (app/api/reels/route.ts). Add to To Do puts the first step
// on today's list with the full write-up as its context.
// Paste a reel's or post's link (Instagram → Share → Copy link). While a reel is being read or planned,
// the list checks back every 10 seconds.

import React, { useEffect, useRef, useState } from 'react';
import { Clapperboard, Copy, Check, ExternalLink, Trash2, RefreshCw, ClipboardPaste, ListPlus, ChefHat, Store, Wrench, Lightbulb } from 'lucide-react';
import { glassTileStyle, glassSelectedStyle, glassButtonStyle, BUTTON_H } from '@/app/lib/theme';
import { Pill } from '@/app/components/ui';

type Plan = {
  kind: 'Recipe' | 'Café idea' | 'TigerOS idea' | 'Other'; title: string; summary: string; keyPoints: string[];
  recipe: { makes: string; ingredients: { item: string; qty: string }[]; method: string[]; equipment: string[]; tips: string[] };
  forUs: string; steps: { step: string; detail: string }[]; needs: string[];
  tigerosRequest: string; effort: string; timeToTry: string; todo: string; gaps: string;
};
type Scraped = { owner: string; caption: string; duration: number | null; views: number | null; likes: number | null; audio: string; transcript: string };
type Reel = { id: string; url: string; added: string; status: 'scraping' | 'planning' | 'ready' | 'error'; error?: string; scraped?: Scraped; plan?: Plan };

const LABEL: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' };
const STATUS: Record<Reel['status'], string> = { scraping: 'READING REEL…', planning: 'WRITING PLAN…', ready: 'READY', error: 'FAILED' };
const KIND_ICON: Record<string, React.ReactNode> = {
  Recipe: <ChefHat size={12} />, 'Café idea': <Store size={12} />, 'TigerOS idea': <Wrench size={12} />, Other: <Lightbulb size={12} />,
};
const melbToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date());   // YYYY-MM-DD

export default function ReelsCard({ active }: { active: boolean }) {
  const [reels, setReels] = useState<Reel[] | null>(null);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async () => {
    const d = await fetch('/api/reels', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
    if (d?.reels) setReels(d.reels);
    return (d?.reels || []) as Reel[];
  };
  // Poll while anything is still being read / planned.
  const poll = async () => {
    if (timer.current) clearTimeout(timer.current);
    const list = await load();
    if (list.some(r => r.status === 'scraping' || r.status === 'planning')) timer.current = setTimeout(poll, 10_000);
  };
  useEffect(() => {
    if (active) poll();
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const save = async (text = url) => {
    if (!text.trim()) return;
    setSaving(true); setMsg('');
    const r = await fetch('/api/reels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: text }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setMsg(d.error || 'Couldn’t save that'); return; }
    setUrl(''); setMsg(d.duplicate ? 'Already saved — opened it below.' : 'Saved — reading the reel, about a minute.');
    if (d.id) setOpen(d.id);
    poll();
  };
  const pasteAndSave = async () => {
    const t = await navigator.clipboard?.readText().catch(() => '');
    if (t) { setUrl(t); save(t); } else setMsg('Couldn’t read the clipboard — paste the link into the box.');
  };
  const retry = async (id: string) => { await fetch('/api/reels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, retry: true }) }); poll(); };
  const remove = async (id: string) => { await fetch(`/api/reels?id=${id}`, { method: 'DELETE' }); setReels(rs => (rs || []).filter(r => r.id !== id)); };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-3xl p-4 flex flex-col gap-3" style={glassTileStyle}>
        <div className="flex items-center gap-3">
          <span className="flex items-center justify-center rounded-xl shrink-0" style={{ width: 36, height: 36, background: 'var(--color-ink-label)', color: 'white' }}>
            <Clapperboard size={18} strokeWidth={2} />
          </span>
          <span className="text-lg tracking-wide uppercase flex-1" style={LABEL}>Saved Reels</span>
          {reels && <Pill tone="muted">{reels.length} SAVED</Pill>}
        </div>
        <p className="text-xs text-gray-500">A recipe to try, an idea for the café, something to build into TigerOS: in Instagram tap <b>Share → Copy link</b>, then paste it here. TigerOS reads the reel and writes it up so you can do it.</p>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); save(); }}>
          <input value={url} onChange={e => setUrl(e.target.value)} placeholder="Instagram reel or post link" inputMode="url"
            // 16px stops iPhone Safari zooming the page in when the box is tapped.
            className="flex-1 min-w-0 rounded-xl px-3" style={{ ...glassTileStyle, height: BUTTON_H, fontSize: 16 }} />
          {url
            ? <button type="submit" disabled={saving} style={{ ...glassButtonStyle, ...glassSelectedStyle }}>{saving ? 'Saving…' : 'Save'}</button>
            : <button type="button" onClick={pasteAndSave} disabled={saving} style={{ ...glassButtonStyle, ...glassSelectedStyle }}><ClipboardPaste size={13} /> Paste</button>}
        </form>
        {msg && <p className="text-xs" style={{ color: 'var(--color-ink-label)' }}>{msg}</p>}
      </div>

      {reels === null ? <p className="text-xs uppercase px-2" style={{ color: 'var(--color-ink-muted)' }}>Loading…</p>
        : !reels.length ? <p className="text-xs uppercase px-2" style={{ color: 'var(--color-ink-muted)' }}>No reels saved yet.</p>
        : reels.map(r => {
          const sel = open === r.id;
          const title = r.plan?.title || r.scraped?.caption?.split('\n')[0] || r.url.replace(/^https:\/\/www\./, '');
          return (
            <div key={r.id} className="rounded-3xl p-3 flex flex-col gap-2" style={{ ...glassTileStyle, ...(sel ? glassSelectedStyle : {}) }}>
              <button type="button" onClick={() => setOpen(sel ? null : r.id)} className="flex items-center gap-3 text-left">
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold text-gray-800 line-clamp-2">{title}</span>
                  <span className="block text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-muted)' }}>
                    {[r.plan?.kind, r.scraped?.owner && '@' + r.scraped.owner].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <Pill tone={r.status === 'ready' ? 'success' : r.status === 'error' ? 'danger' : 'muted'}>{STATUS[r.status]}</Pill>
              </button>
              {sel && <ReelDetail r={r} onRetry={() => retry(r.id)} onRemove={() => remove(r.id)} />}
            </div>
          );
        })}
    </div>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <div className="text-xs tracking-widest uppercase mt-1" style={LABEL}>{children}</div>;
}

function ReelDetail({ r, onRetry, onRemove }: { r: Reel; onRetry: () => void; onRemove: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [todo, setTodo] = useState<'idle' | 'adding' | 'added' | 'failed'>('idle');
  const p = r.plan;
  const copy = (key: string, text: string) => navigator.clipboard?.writeText(text)
    .then(() => { setCopied(key); setTimeout(() => setCopied(null), 1500); }).catch(() => {});
  const recipeText = (pl: Plan) => [pl.title, ...(pl.recipe.makes ? [`Makes ${pl.recipe.makes}`] : []), '',
    'INGREDIENTS', ...pl.recipe.ingredients.map(i => `- ${i.qty} ${i.item}`), '',
    'METHOD', ...pl.recipe.method.map((m, i) => `${i + 1}. ${m}`),
    ...(pl.recipe.tips.length ? ['', 'TIPS', ...pl.recipe.tips.map(t => `- ${t}`)] : []), '', r.url].join('\n');
  const addTodo = async (pl: Plan) => {
    setTodo('adding');
    const context = [pl.summary, '', ...pl.steps.map((s, i) => `${i + 1}. ${s.step} — ${s.detail}`),
      ...(pl.needs.length ? ['', 'Need: ' + pl.needs.join(', ')] : []), '', `Reel: ${r.url}`].join('\n');
    const res = await fetch('/api/add-task', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: melbToday(), text: pl.todo || pl.title, context }) }).catch(() => null);
    setTodo(res?.ok ? 'added' : 'failed');
  };
  const copyBtn = (k: string, text: string, label: string) => (
    <button type="button" onClick={() => copy(k, text)} style={glassButtonStyle}>{copied === k ? <Check size={12} /> : <Copy size={12} />} {label}</button>
  );
  const actions = (
    <div className="flex gap-2 flex-wrap mt-1">
      {p && <button type="button" onClick={() => addTodo(p)} disabled={todo === 'adding' || todo === 'added'} style={{ ...glassButtonStyle, ...(todo === 'added' ? {} : glassSelectedStyle) }}>
        {todo === 'added' ? <><Check size={12} /> On today’s To Do</> : todo === 'adding' ? 'Adding…' : todo === 'failed' ? 'Couldn’t add — try again' : <><ListPlus size={12} /> Add to To Do</>}
      </button>}
      <a href={r.url} target="_blank" rel="noopener noreferrer" style={glassButtonStyle}>Open on Instagram <ExternalLink size={12} /></a>
      {r.status === 'error' && <button type="button" onClick={onRetry} style={{ ...glassButtonStyle, ...glassSelectedStyle }}><RefreshCw size={12} /> Try again</button>}
      <button type="button" onClick={onRemove} style={glassButtonStyle}><Trash2 size={12} /> Remove</button>
    </div>
  );
  if (!p) return <>
    <p className="text-xs" style={{ color: r.status === 'error' ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
      {r.status === 'error' ? r.error : r.status === 'planning' ? 'Reel read — Claude is writing it up…' : 'Reading the reel with Apify…'}
    </p>{actions}</>;
  const isRecipe = p.kind === 'Recipe' && p.recipe.ingredients.length > 0;
  return (
    <div className="flex flex-col gap-1.5 px-1">
      <div className="flex gap-2 flex-wrap">
        <Pill tone="muted"><span className="inline-flex items-center gap-1">{KIND_ICON[p.kind]} {p.effort.toUpperCase()} · {p.timeToTry.toUpperCase()}</span></Pill>
      </div>
      <p className="text-sm text-gray-700">{p.summary}</p>
      {!!p.keyPoints.length && <><H>From the reel</H><ul className="text-sm text-gray-700 list-disc pl-5">{p.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul></>}

      {isRecipe && <>
        <H>Recipe{p.recipe.makes ? ` · makes ${p.recipe.makes}` : ''}</H>
        <div className="rounded-2xl p-3 flex flex-col gap-2" style={glassTileStyle}>
          {/* Fixed amount column so the ingredient names line up even when an amount is long. */}
          <div className="text-sm text-gray-800 grid gap-x-3 gap-y-1" style={{ gridTemplateColumns: 'minmax(64px, 32%) 1fr' }}>
            {p.recipe.ingredients.map((i, n) => <React.Fragment key={n}><span className="tabular-nums font-semibold">{i.qty}</span><span>{i.item}</span></React.Fragment>)}
          </div>
          <ol className="text-sm text-gray-700 list-decimal pl-5 flex flex-col gap-1">{p.recipe.method.map((m, n) => <li key={n}>{m}</li>)}</ol>
          {!!p.recipe.equipment.length && <p className="text-xs text-gray-500">Equipment: {p.recipe.equipment.join(', ')}</p>}
          {!!p.recipe.tips.length && <ul className="text-xs text-gray-600 list-disc pl-5">{p.recipe.tips.map((t, n) => <li key={n}>{t}</li>)}</ul>}
          <div>{copyBtn('recipe', recipeText(p), 'Copy recipe')}</div>
        </div>
      </>}

      {p.forUs && <><H>For G’Day Tiger</H><p className="text-sm text-gray-700">{p.forUs}</p></>}
      {!!p.steps.length && <><H>Next steps</H>
        <ol className="text-sm text-gray-700 flex flex-col gap-1.5">
          {p.steps.map((s, n) => <li key={n} className="flex gap-2"><span className="font-bold tabular-nums shrink-0" style={{ color: 'var(--color-ink-label)' }}>{n + 1}</span>
            <span><span className="font-semibold text-gray-800">{s.step}</span>{s.detail ? ` — ${s.detail}` : ''}</span></li>)}
        </ol></>}
      {!!p.needs.length && <><H>You’ll need</H><p className="text-sm text-gray-700">{p.needs.join(', ')}</p></>}
      {p.tigerosRequest && <><H>Build into TigerOS</H>
        <div className="rounded-2xl p-3 flex flex-col gap-2" style={glassTileStyle}>
          <p className="text-sm text-gray-800 whitespace-pre-line">{p.tigerosRequest}</p>
          <div>{copyBtn('build', p.tigerosRequest, 'Copy for Claude Code')}</div>
        </div></>}
      {p.gaps && <p className="text-[11px] text-gray-500 mt-1">Not in the reel / guessed: {p.gaps}</p>}
      {actions}
    </div>
  );
}
