'use client';

// Socials → Reels: save an Instagram reel you like; TigerOS scrapes it (Apify Instagram Reel
// Scraper) and Claude turns it into a build plan for our own version (app/api/reels/route.ts).
// Paste the reel's link (Instagram → Share → Copy link). While a reel is being read or planned,
// the list checks back every 10 seconds.

import React, { useEffect, useRef, useState } from 'react';
import { Clapperboard, Copy, Check, ExternalLink, Trash2, RefreshCw, ClipboardPaste } from 'lucide-react';
import { glassTileStyle, glassSelectedStyle, glassButtonStyle, BUTTON_H } from '@/app/lib/theme';
import { Pill } from '@/app/components/ui';

type Shot = { n: number; seconds: string; shot: string; onScreenText: string; notes: string };
type Plan = {
  summary: string; whyItWorks: string; hook: string; format: string; length: string; audio: string;
  shots: Shot[]; voiceover: string; caption: string; hashtags: string[]; menuItems: string[];
  props: string[]; difficulty: string; timeToMake: string; assumptions: string;
};
type Scraped = { owner: string; caption: string; duration: number | null; views: number | null; likes: number | null; audio: string; transcript: string };
type Reel = { id: string; url: string; added: string; status: 'scraping' | 'planning' | 'ready' | 'error'; error?: string; scraped?: Scraped; plan?: Plan };

const LABEL: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' };
const STATUS: Record<Reel['status'], string> = { scraping: 'READING REEL…', planning: 'WRITING PLAN…', ready: 'READY', error: 'FAILED' };
const big = (n: number | null | undefined) => n == null ? '?' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);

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
          <span className="text-lg tracking-wide uppercase flex-1" style={LABEL}>Reel Plans</span>
          {reels && <Pill tone="muted">{reels.length} SAVED</Pill>}
        </div>
        <p className="text-xs text-gray-500">In Instagram tap <b>Share → Copy link</b> on a reel you like, then paste it here. TigerOS reads it and writes a plan for our own version.</p>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); save(); }}>
          <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://www.instagram.com/reel/…" inputMode="url"
            className="flex-1 min-w-0 rounded-xl px-3 text-sm" style={{ ...glassTileStyle, height: BUTTON_H }} />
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
          const title = r.plan?.summary || r.scraped?.caption?.split('\n')[0] || r.url.replace(/^https:\/\/www\./, '');
          return (
            <div key={r.id} className="rounded-3xl p-3 flex flex-col gap-2" style={{ ...glassTileStyle, ...(sel ? glassSelectedStyle : {}) }}>
              <button type="button" onClick={() => setOpen(sel ? null : r.id)} className="flex items-center gap-3 text-left">
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold text-gray-800 line-clamp-2">{title}</span>
                  <span className="block text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-muted)' }}>
                    {[r.scraped?.owner && '@' + r.scraped.owner, r.scraped?.views != null && big(r.scraped.views) + ' views', r.plan && `${r.plan.difficulty} · ${r.plan.timeToMake}`].filter(Boolean).join(' · ')}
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
  const [copied, setCopied] = useState(false);
  const p = r.plan;
  const copyCaption = () => p && navigator.clipboard?.writeText(`${p.caption}\n\n${p.hashtags.map(h => h.startsWith('#') ? h : '#' + h).join(' ')}`)
    .then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  const actions = (
    <div className="flex gap-2 flex-wrap mt-1">
      <a href={r.url} target="_blank" rel="noopener noreferrer" style={glassButtonStyle}>Open reel <ExternalLink size={12} /></a>
      {r.status === 'error' && <button type="button" onClick={onRetry} style={{ ...glassButtonStyle, ...glassSelectedStyle }}><RefreshCw size={12} /> Try again</button>}
      <button type="button" onClick={onRemove} style={glassButtonStyle}><Trash2 size={12} /> Remove</button>
    </div>
  );
  if (!p) return <>
    <p className="text-xs" style={{ color: r.status === 'error' ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
      {r.status === 'error' ? r.error : r.status === 'planning' ? 'Reel read — Claude is writing the plan…' : 'Reading the reel with Apify…'}
    </p>{actions}</>;
  return (
    <div className="flex flex-col gap-1.5 px-1">
      <H>Why it works</H><p className="text-sm text-gray-700">{p.whyItWorks}</p>
      <H>Our hook (first 1–3s)</H><p className="text-sm text-gray-800 font-semibold">{p.hook}</p>
      <div className="flex gap-2 flex-wrap mt-1">
        <Pill tone="muted">{p.format.toUpperCase()}</Pill><Pill tone="muted">{p.length.toUpperCase()}</Pill>
        <Pill tone="muted">{p.difficulty.toUpperCase()} · {p.timeToMake.toUpperCase()}</Pill>
      </div>
      <H>Shot list</H>
      {p.shots.map(s => (
        <div key={s.n} className="rounded-2xl p-2.5 flex flex-col gap-0.5" style={glassTileStyle}>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold tabular-nums" style={{ color: 'var(--color-ink-label)' }}>{s.n}</span>
            <span className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-muted)' }}>{s.seconds}</span>
          </div>
          <div className="text-sm text-gray-800">{s.shot}</div>
          {s.onScreenText && <div className="text-xs text-gray-600">Text: “{s.onScreenText}”</div>}
          {s.notes && <div className="text-xs text-gray-500">{s.notes}</div>}
        </div>
      ))}
      <H>Audio</H><p className="text-sm text-gray-700">{p.audio}</p>
      {p.voiceover && <><H>Voiceover</H><p className="text-sm text-gray-700 whitespace-pre-line">{p.voiceover}</p></>}
      {!!p.menuItems.length && <><H>Feature</H><p className="text-sm text-gray-700">{p.menuItems.join(', ')}</p></>}
      {!!p.props.length && <><H>Have ready</H><p className="text-sm text-gray-700">{p.props.join(', ')}</p></>}
      <H>Caption</H>
      <div className="flex items-start gap-2">
        <p className="text-sm text-gray-800 flex-1 whitespace-pre-line">{p.caption}{p.hashtags.length ? '\n\n' + p.hashtags.map(h => h.startsWith('#') ? h : '#' + h).join(' ') : ''}</p>
        <button type="button" onClick={copyCaption} aria-label="Copy caption" title="Copy caption" style={{ ...glassButtonStyle, padding: '0 10px' }}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      {p.assumptions && <p className="text-[11px] text-gray-500 mt-1">Note: {p.assumptions}</p>}
      {actions}
    </div>
  );
}
