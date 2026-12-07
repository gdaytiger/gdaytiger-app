'use client';

// Socials → Research: weekly research agents (stages 1–3).
//   Sales Movers — apps-script/ResearchSales.js (Square, Mondays 5am) → research_sales
//   Review Miner — apps-script-gbp/GbpResearch.js (Google reviews + Claude, Mondays ~5am) → research_reviews
//   Search Terms — apps-script-gbp/GbpSearchTerms.js (Google search terms + profile actions, Mondays ~5am) → research_search
//   Trend Radar + Post Ideas — app/api/research/brief (Claude web search, then a brief from every agent;
//                  Mondays 6:30am via apps-script/ResearchBrief.js, or Run now) → research_trends, research_brief
//   What's On    — worked out here from the Calendar feed + /api/busy-weeks (always current)
// Each agent row shows a status dot: green = ran fine this week, amber = older than a
// week, red = last run failed, grey = hasn't run yet. Tap a row for its findings.

import React, { useEffect, useMemo, useState } from 'react';
import { TrendingUp, MessageSquareQuote, CalendarDays, Search, Flame, Lightbulb, Copy, Check, ExternalLink } from 'lucide-react';
import { glassTileStyle, glassSelectedStyle, glassButtonStyle } from '@/app/lib/theme';
import { Pill } from '@/app/components/ui';
import { calendarLabel, eventWhen, type CalendarData } from './CalendarCard';

type Mover = { name: string; qty: number; avg: number; expected?: number; change: number | null; net: number };
type SalesBlock = {
  updated?: string; error?: string | null; week?: { start: string; end: string };
  rising?: Mover[]; falling?: Mover[]; newItems?: Mover[]; top?: Mover[];
  totals?: { items: number; avgItems: number; weekChange?: number };
};
type Theme = { theme: string; count: number; quote: string };
type ReviewsBlock = {
  updated?: string; error?: string | null; summary?: string; postIdea?: string;
  praise?: Theme[]; complaints?: Theme[];
  items?: { name: string; mentions: number; sentiment: string }[];
  reviews?: number; withText?: number; avg?: number | null; from?: string | null; to?: string | null;
};
type Term = { term: string; count: number; under: boolean; prev: number | null; prevUnder: boolean | null; lastYear: number | null; isNew: boolean };
type Action = { cur: number; prev: number; change: number | null };
type SearchBlock = {
  updated?: string; error?: string | null;
  terms?: { month: string; top: Term[]; newTerms: Term[]; count: number; searches: number; prevSearches: number; lastYearSearches: number };
  actions?: { from: string; to: string; days: number; views: Action; directions: Action; calls: Action; website: Action; menu: Action };
};
type TrendsBlock = { updated?: string; error?: string | null; trends?: { title: string; why: string; forUs: string; source: string }[]; sources?: { title: string; url: string }[] };
type Idea = { day: string; format: string; title: string; hook: string; caption: string; why: string };
type BriefBlock = { updated?: string; error?: string | null; weekOf?: string; headline?: string; ideas?: Idea[] };
type Blocks = { sales: SalesBlock | null; reviews: ReviewsBlock | null; search: SearchBlock | null; trends: TrendsBlock | null; brief: BriefBlock | null };
type AgentKey = 'brief' | 'sales' | 'reviews' | 'search' | 'trends' | 'whatson';
type Status = 'ok' | 'stale' | 'error' | 'none';

const ROW_H = 62;
const WEEK_MS = 8 * 864e5;            // a weekly agent is "stale" after 8 days
const AHEAD_DAYS = 42;                // What's On looks 6 weeks ahead
const LABEL: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' };
const DOT: Record<Status, string> = { ok: 'var(--color-success)', stale: 'var(--color-warning)', error: 'var(--color-danger)', none: 'var(--color-ink-muted)' };
const DOT_TITLE: Record<Status, string> = { ok: 'Ran fine this week', stale: 'Last run was over a week ago', error: 'Last run failed', none: 'Hasn’t run yet' };

const blockStatus = (b: { updated?: string; error?: string | null } | null | undefined): Status =>
  !b || !b.updated ? 'none' : b.error ? 'error' : Date.now() - Date.parse(b.updated) > WEEK_MS ? 'stale' : 'ok';
const ymdAdd = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const shortDate = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).toUpperCase();
const dayMonth = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).toUpperCase();
const ago = (iso?: string) => {
  if (!iso) return '';
  const h = Math.round((Date.now() - Date.parse(iso)) / 36e5);
  return h < 1 ? 'JUST NOW' : h < 24 ? `${h}H AGO` : `${Math.round(h / 24)}D AGO`;
};

export default function ResearchCard({ active, calendar, today, onOpenStory }: { active: boolean; calendar: CalendarData; today: string; onOpenStory?: () => void }) {
  const [data, setData] = useState<Blocks | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<{ monday: string; score: number }[]>([]);
  const [open, setOpen] = useState<AgentKey>('brief');
  const [running, setRunning] = useState(false);

  const load = () => fetch('/api/research', { cache: 'no-store' }).then(r => r.json())
    .then(d => { if (d.error) throw new Error(d.error); const b: Blocks = { sales: d.sales, reviews: d.reviews, search: d.search ?? null, trends: d.trends ?? null, brief: d.brief ?? null }; setData(b); return b; });

  // Run now: the site answers at once and works for 2–4 minutes; check back every 20s (up to 6 min).
  const sig = (b?: BriefBlock | null) => b ? `${b.updated || ''}|${(b as { failedAt?: string }).failedAt || ''}` : '';
  const runBrief = async () => {
    const before = sig(data?.brief);
    setRunning(true);
    try {
      const r = await fetch('/api/research/brief', { method: 'POST' });
      if (!r.ok) throw new Error(String(r.status));
      for (let i = 0; i < 18; i++) {
        await new Promise(res => setTimeout(res, 20_000));
        const b = await load().catch(() => null);
        if (b && sig(b.brief) !== before) break;   // a new brief, or a new failure
      }
    } catch { setFailed(true); }
    setRunning(false);
  };

  useEffect(() => {
    if (!active || data) return;
    load().catch(() => setFailed(true));
    fetch(`/api/busy-weeks?from=${today}&to=${ymdAdd(today, AHEAD_DAYS)}`).then(r => r.json())
      .then((j: { threshold?: number; weeks?: Record<string, { score: number | null }> }) => {
        const t = j.threshold || 1.25;
        setBusy(Object.entries(j.weeks || {}).filter(([, w]) => w.score != null && w.score >= t)
          .map(([monday, w]) => ({ monday, score: w.score as number })));
      }).catch(() => {});
  }, [active, data, today]);

  // What's On: holidays, special days and events in the next 6 weeks (one line per title,
  // so a multi-day event shows once), plus busy weeks from 3 years of Square sales.
  const whatsOn = useMemo(() => {
    const end = ymdAdd(today, AHEAD_DAYS), seen = new Set<string>();
    return (calendar?.events || [])
      .filter(e => e.date >= today && e.date <= end)
      .sort((a, b) => a.date.localeCompare(b.date))
      .filter(e => { const k = e.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  }, [calendar, today]);

  const agents: { key: AgentKey; name: string; icon: React.ReactNode; status: Status; note: string }[] = [
    { key: 'brief', name: 'Post Ideas', icon: <Lightbulb size={18} strokeWidth={2} />, status: running ? 'stale' : failed ? 'error' : blockStatus(data?.brief), note: running ? 'RUNNING…' : data?.brief?.updated ? ago(data.brief.updated) : 'MONDAYS 6:30AM' },
    { key: 'sales', name: 'Sales Movers', icon: <TrendingUp size={18} strokeWidth={2} />, status: failed ? 'error' : blockStatus(data?.sales), note: data?.sales?.updated ? ago(data.sales.updated) : 'MONDAYS 5AM' },
    { key: 'reviews', name: 'Review Miner', icon: <MessageSquareQuote size={18} strokeWidth={2} />, status: failed ? 'error' : blockStatus(data?.reviews), note: data?.reviews?.updated ? ago(data.reviews.updated) : 'MONDAYS 5AM' },
    { key: 'search', name: 'Search Terms', icon: <Search size={18} strokeWidth={2} />, status: failed ? 'error' : blockStatus(data?.search), note: data?.search?.updated ? ago(data.search.updated) : 'MONDAYS 5AM' },
    { key: 'trends', name: 'Trend Radar', icon: <Flame size={18} strokeWidth={2} />, status: running ? 'stale' : failed ? 'error' : blockStatus(data?.trends), note: running ? 'RUNNING…' : data?.trends?.updated ? ago(data.trends.updated) : 'MONDAYS 6:30AM' },
    { key: 'whatson', name: 'What’s On', icon: <CalendarDays size={18} strokeWidth={2} />, status: !calendar ? 'none' : calendar.error ? 'error' : 'ok', note: 'LIVE' },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-3xl p-4 flex flex-col gap-3" style={glassTileStyle}>
        <div className="flex items-center gap-3">
          <span className="flex items-center justify-center rounded-xl text-lg font-bold shrink-0"
            style={{ width: 36, height: 36, background: 'var(--color-ink-label)', color: 'white', fontFamily: 'var(--font-display)' }}>1</span>
          <span className="text-lg tracking-wide uppercase" style={LABEL}>Research</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="flex-1" style={{ height: 1, background: 'var(--line-neutral)' }} />
          <Pill tone="muted">{agents.length} AGENTS</Pill>
        </div>
        {agents.map(a => {
          const sel = open === a.key;
          return (
            <button key={a.key} type="button" onClick={() => setOpen(a.key)} aria-pressed={sel}
              className="rounded-2xl flex items-center gap-3 px-3 text-left"
              style={{ ...glassTileStyle, ...(sel ? glassSelectedStyle : {}), minHeight: ROW_H }}>
              <span className="flex items-center justify-center rounded-xl shrink-0"
                style={{ width: 36, height: 36, background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)', color: 'var(--color-ink-label)' }}>{a.icon}</span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-gray-800 uppercase truncate">{a.name}</span>
                <span className="block text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-muted)' }}>{a.note}</span>
              </span>
              <span title={DOT_TITLE[a.status]} aria-label={DOT_TITLE[a.status]} className="shrink-0"
                style={{ width: 10, height: 10, borderRadius: 5, background: DOT[a.status] }} />
            </button>
          );
        })}
      </div>

      <div className="rounded-3xl p-4 flex flex-col gap-3" style={glassTileStyle}>
        {open === 'brief' && <BriefDetail b={data?.brief} loading={!data && !failed} running={running} onRun={runBrief} onOpenStory={onOpenStory} />}
        {open === 'trends' && <TrendsDetail b={data?.trends} loading={!data && !failed} />}
        {open === 'sales' && <SalesDetail b={data?.sales} loading={!data && !failed} />}
        {open === 'reviews' && <ReviewsDetail b={data?.reviews} loading={!data && !failed} />}
        {open === 'search' && <SearchDetail b={data?.search} loading={!data && !failed} />}
        {open === 'whatson' && <WhatsOnDetail events={whatsOn} busy={busy} />}
      </div>
    </div>
  );
}

function Heading({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 mt-1">
      <span className="text-xs tracking-widest uppercase" style={LABEL}>{children}</span>
      {right}
    </div>
  );
}
function Line({ left, right, sub, tone }: { left: string; right?: string; sub?: string; tone?: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-gray-800 uppercase">{left}</div>
        {sub && <div className="text-xs text-gray-500">{sub}</div>}
      </div>
      {right && <span className="text-sm font-bold tabular-nums shrink-0" style={{ color: tone || 'var(--color-ink-label)' }}>{right}</span>}
    </div>
  );
}
function Waiting({ loading, error, what }: { loading: boolean; error?: string | null; what: string }) {
  return <p className="text-xs uppercase" style={{ color: error ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
    {loading ? 'LOADING…' : error ? `LAST RUN FAILED: ${error}` : `${what} RUNS EVERY MONDAY AT 5AM — NOTHING YET.`}
  </p>;
}

function SalesDetail({ b, loading }: { b?: SalesBlock | null; loading: boolean }) {
  if (!b || b.error || !b.week) return <Waiting loading={loading} error={b?.error} what="SALES MOVERS" />;
  const pct = (m: Mover) => m.change == null ? '' : `${m.change > 0 ? '+' : ''}${m.change}%`;
  // change is against what a week this busy would sell (see ResearchSales.js)
  const sub = (m: Mover) => m.expected != null ? `${m.qty} sold · ${m.expected} expected for a week this busy` : `${m.qty} sold · usually ${m.avg} a week`;
  const t = b.totals;
  return (
    <>
      <Heading>Week of {dayMonth(b.week.start)} – {dayMonth(b.week.end)}</Heading>
      {t && <p className="text-xs text-gray-500 -mt-2">
        {t.items.toLocaleString('en-AU')} items sold, against a usual {t.avgItems.toLocaleString('en-AU')} (average of the 4 weeks before)
        {t.weekChange != null && t.weekChange !== 0 ? ` — ${Math.abs(t.weekChange)}% ${t.weekChange < 0 ? 'quieter' : 'busier'}. Each item is compared with that.` : '.'}
      </p>}
      {!!b.rising?.length && <><Heading>Rising</Heading>{b.rising.map(m => <Line key={m.name} left={m.name} sub={sub(m)} right={pct(m)} tone="var(--color-success)" />)}</>}
      {!!b.newItems?.length && <><Heading>New this week</Heading>{b.newItems.map(m => <Line key={m.name} left={m.name} sub={`${m.qty} sold`} right="NEW" tone="var(--color-success)" />)}</>}
      {!!b.falling?.length && <><Heading>Falling</Heading>{b.falling.map(m => <Line key={m.name} left={m.name} sub={sub(m)} right={pct(m)} tone="var(--color-danger)" />)}</>}
      {!!b.top?.length && <><Heading>Top sellers</Heading>{b.top.map(m => <Line key={m.name} left={m.name} right={`${m.qty}`} />)}</>}
      {!b.rising?.length && !b.falling?.length && !b.newItems?.length && <p className="text-xs text-gray-500">No big movers — every item sold within 20% of what a week this busy would sell.</p>}
    </>
  );
}

function ReviewsDetail({ b, loading }: { b?: ReviewsBlock | null; loading: boolean }) {
  if (!b || b.error || b.reviews == null) return <Waiting loading={loading} error={b?.error} what="REVIEW MINER" />;
  const tone = (s: string) => s === 'positive' ? 'var(--color-success)' : s === 'negative' ? 'var(--color-danger)' : 'var(--color-warning)';
  return (
    <>
      <Heading right={b.avg != null ? <Pill tone="muted">{b.avg}★ · {b.reviews} REVIEWS</Pill> : undefined}>
        {b.from && b.to ? `${dayMonth(b.from)} – ${dayMonth(b.to)}` : 'Recent reviews'}
      </Heading>
      {b.summary && <p className="text-sm text-gray-700 -mt-1">{b.summary}</p>}
      {!!b.praise?.length && <><Heading>Customers love</Heading>{b.praise.map(p => <Line key={p.theme} left={p.theme} sub={`“${p.quote}”`} right={`×${p.count}`} tone="var(--color-success)" />)}</>}
      {!!b.complaints?.length && <><Heading>Complaints</Heading>{b.complaints.map(p => <Line key={p.theme} left={p.theme} sub={`“${p.quote}”`} right={`×${p.count}`} tone="var(--color-danger)" />)}</>}
      {!!b.items?.length && <><Heading>Items mentioned</Heading>{b.items.map(i => <Line key={i.name} left={i.name} sub={i.sentiment} right={`×${i.mentions}`} tone={tone(i.sentiment)} />)}</>}
      {b.postIdea && <><Heading>Post idea</Heading><p className="text-sm text-gray-700">{b.postIdea}</p></>}
    </>
  );
}

function SearchDetail({ b, loading }: { b?: SearchBlock | null; loading: boolean }) {
  if (!b || b.error || !b.terms) return <Waiting loading={loading} error={b?.error} what="SEARCH TERMS" />;
  const t = b.terms, a = b.actions;
  const monthName = new Date(t.month + '-01T00:00:00Z').toLocaleDateString('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
  const n = (v: number, under?: boolean | null) => (under ? '<' : '') + v.toLocaleString('en-AU');
  const pct = (c: number | null) => c == null ? '' : `${c > 0 ? '+' : ''}${c}%`;
  const tone = (c: number | null) => c == null || c === 0 ? undefined : c > 0 ? 'var(--color-success)' : 'var(--color-danger)';
  const termSub = (x: Term) => [x.isNew ? 'New this month' : x.prev != null ? `${n(x.prev, x.prevUnder)} the month before` : '',
    x.lastYear != null ? `${x.lastYear.toLocaleString('en-AU')} a year ago` : ''].filter(Boolean).join(' · ');
  const actions: [string, keyof NonNullable<SearchBlock['actions']>][] = [['Profile views', 'views'], ['Directions', 'directions'], ['Calls', 'calls'], ['Website clicks', 'website'], ['Menu clicks', 'menu']];
  return (
    <>
      {a && <>
        <Heading>Last {a.days} days · vs the {a.days} before</Heading>
        {actions.map(([label, k]) => { const v = a[k] as Action; return (
          <Line key={k} left={label} sub={`${v.prev.toLocaleString('en-AU')} before`} right={`${v.cur.toLocaleString('en-AU')}${v.change != null ? '  ' + pct(v.change) : ''}`} tone={tone(v.change)} />); })}
      </>}
      <Heading>What people searched · {monthName}</Heading>
      <p className="text-xs text-gray-500 -mt-2">
        People who saw your profile after searching these words. Google gives small numbers only as “under N”.
      </p>
      {t.top.map(x => <Line key={x.term} left={x.term} sub={termSub(x)} right={n(x.count, x.under)} />)}
      {!!t.newTerms.length && <><Heading>New this month</Heading>{t.newTerms.map(x => <Line key={'n' + x.term} left={x.term} right={n(x.count)} tone="var(--color-success)" />)}</>}
    </>
  );
}

function BriefDetail({ b, loading, running, onRun, onOpenStory }: { b?: BriefBlock | null; loading: boolean; running: boolean; onRun: () => void; onOpenStory?: () => void }) {
  const [copied, setCopied] = useState<number | null>(null);
  const copy = (i: number, text: string) => navigator.clipboard?.writeText(text).then(() => { setCopied(i); setTimeout(() => setCopied(null), 1500); }).catch(() => {});
  const buttons = (
    <div className="flex gap-2 flex-wrap">
      <button type="button" onClick={onRun} disabled={running} style={{ ...glassButtonStyle, ...(running ? {} : glassSelectedStyle), opacity: running ? 0.6 : 1 }}>
        {running ? 'Researching… 2–4 min' : 'Run now'}
      </button>
      {onOpenStory && <button type="button" onClick={onOpenStory} style={glassButtonStyle}>Open Story Maker <ExternalLink size={12} /></button>}
    </div>
  );
  if (!b || !b.ideas) return <>
    <p className="text-xs uppercase" style={{ color: b?.error ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
      {loading ? 'LOADING…' : b?.error ? `LAST RUN FAILED: ${b.error}` : 'POST IDEAS ARE WRITTEN EVERY MONDAY AT 6:30AM — NOTHING YET.'}
    </p>{!loading && buttons}</>;
  return (
    <>
      <Heading>This week’s post ideas{b.weekOf ? ` · from ${dayMonth(b.weekOf)}` : ''}</Heading>
      {b.error && <p className="text-xs" style={{ color: 'var(--color-danger)' }}>Latest run failed ({b.error}) — showing the last good brief.</p>}
      {b.headline && <p className="text-sm text-gray-700 -mt-1">{b.headline}</p>}
      {b.ideas.map((x, i) => (
        <div key={i} className="rounded-2xl p-3 flex flex-col gap-1" style={glassTileStyle}>
          <div className="flex items-center gap-2">
            <Pill tone="muted">{x.day.toUpperCase()} · {x.format.toUpperCase()}</Pill>
            <span className="text-sm font-semibold text-gray-800 uppercase flex-1 min-w-0">{x.title}</span>
          </div>
          <p className="text-xs text-gray-600"><b>Shoot:</b> {x.hook}</p>
          <div className="flex items-start gap-2">
            <p className="text-sm text-gray-800 flex-1">{x.caption}</p>
            <button type="button" onClick={() => copy(i, x.caption)} aria-label="Copy caption" title="Copy caption" style={{ ...glassButtonStyle, padding: '0 10px' }}>
              {copied === i ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
          <p className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--color-ink-muted)' }}>Why: {x.why}</p>
        </div>
      ))}
      {buttons}
    </>
  );
}

function TrendsDetail({ b, loading }: { b?: TrendsBlock | null; loading: boolean }) {
  if (!b || !b.trends) return <p className="text-xs uppercase" style={{ color: b?.error ? 'var(--color-danger)' : 'var(--color-ink-muted)' }}>
    {loading ? 'LOADING…' : b?.error ? `LAST RUN FAILED: ${b.error}` : 'TREND RADAR RUNS EVERY MONDAY AT 6:30AM — NOTHING YET.'}</p>;
  const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  return (
    <>
      <Heading>Trending now</Heading>
      {b.error && <p className="text-xs" style={{ color: 'var(--color-danger)' }}>Latest run failed ({b.error}) — showing the last good trends.</p>}
      {b.trends.map(t => (
        <div key={t.title} className="flex flex-col gap-0.5">
          <div className="text-sm font-semibold text-gray-800 uppercase">{t.title}</div>
          <div className="text-xs text-gray-500">{t.why}</div>
          <div className="text-xs text-gray-700">For us: {t.forUs}</div>
          {t.source && host(t.source) && <a href={t.source} target="_blank" rel="noopener noreferrer" className="text-[10px] uppercase tracking-wide underline" style={{ color: 'var(--color-ink-muted)' }}>{host(t.source)}</a>}
        </div>
      ))}
    </>
  );
}

function WhatsOnDetail({ events, busy }: { events: NonNullable<CalendarData>['events']; busy: { monday: string; score: number }[] }) {
  // Back-to-back busy weeks become one stretch ("Busy · 21 Dec – 24 Jan, up to 2.9×").
  const stretches: { start: string; end: string; peak: number }[] = [];
  for (const w of [...busy].sort((a, b) => a.monday.localeCompare(b.monday))) {
    const last = stretches[stretches.length - 1];
    if (last && ymdAdd(last.end, 1) === w.monday) { last.end = ymdAdd(w.monday, 6); last.peak = Math.max(last.peak, w.score); }
    else stretches.push({ start: w.monday, end: ymdAdd(w.monday, 6), peak: w.score });
  }
  // One list in date order: busy stretches sit where they start.
  const rows = [
    ...stretches.map(s => ({ date: s.start, key: 'busy' + s.start, node: (
      <Line key={'busy' + s.start} left={`Busy · ${dayMonth(s.start)} – ${dayMonth(s.end)}`}
        sub={`Up to ${s.peak.toFixed(1)}× a normal week (last 3 years in Square)`} right="BUSY" tone="var(--color-warning)" />) })),
    ...events.map(e => {
      const cal = e.calendar ? calendarLabel(e.calendar) : '';
      const sub = [shortDate(e.date), eventWhen(e), cal && cal !== 'YOU' ? cal : ''].filter(Boolean).join(' · ');
      return { date: e.date, key: e.id + e.date, node: <Line key={e.id + e.date} left={e.title} sub={sub} /> };
    }),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.key.startsWith('busy') ? -1 : 1));
  return (
    <>
      <Heading>Next 6 weeks</Heading>
      {rows.length ? rows.map(r => r.node) : <p className="text-xs text-gray-500">Nothing in the calendar for the next 6 weeks.</p>}
    </>
  );
}
