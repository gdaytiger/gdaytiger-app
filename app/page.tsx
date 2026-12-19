'use client';

import { Children, useEffect, useState, useRef, useMemo, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronUp, Radar, Clapperboard, Zap, CalendarDays, Target, Coffee, Sandwich, Package, Rocket, ShoppingCart, TrendingUp, Sun, Star, X, TriangleAlert, Pin, Ham, Cookie, Wheat, Leaf, Dice4, Croissant, CakeSlice, Drumstick, CupSoda, Carrot, Milk, LeafyGreen, Beef, ShoppingBag, Circle, RotateCcw, SlidersHorizontal, Check, Receipt, GalleryVerticalEnd, Megaphone, ScrollText, Users, CalendarClock, FileWarning, Printer, type LucideIcon } from 'lucide-react';
import {
  DndContext, DragEndEvent, MouseSensor, TouchSensor, useSensor, useSensors,
  closestCenter, pointerWithin, useDroppable, type CollisionDetection,
} from '@dnd-kit/core';
import {
  SortableContext, useSortable, verticalListSortingStrategy, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import AddIngredientModal from './components/AddIngredientModal';
import MorningCard from './components/MorningCard';
import PrintersCard from './components/PrintersCard';
import GoogleReviewsCard from './components/GoogleReviewsCard';
import InvoicesCard from './components/InvoicesCard';
import ResearchCard from './components/ResearchCard';
import ReelsCard from './components/ReelsCard';
import StoryMakerCard from './components/StoryMakerCard';
import TheDocumentCard from './components/TheDocumentCard';
import Greeting from './components/Greeting';
import WeatherLine from './components/WeatherLine';
import WeeklyFlashCard, { type WeeklyFlashData, type FlashExtrasData } from './components/WeeklyFlashCard';
import type { RosterCheckData } from './components/RosterCheckCard'; // Roster Check now lives in the Calendar widget (roster mode)
import CalendarCard, { EventForm, FIELD_CLS, FIELD_STYLE, EVENT_MIME, startEventDrag, type AddedEvent, eventWhen, eventOver, eventOrder, calendarColours, type CalendarData, type CalendarEvent } from './components/CalendarCard';
import { VERSION, UPDATED, COMMITS } from './lib/version';
import { glassTileStyle, glassStrongStyle, glassDangerStyle, glassButtonStyle, glassButtonActiveStyle, glassButtonPrimaryStyle, glassSelectedStyle } from './lib/theme';
import { melbNowDate } from '@/app/lib/melbTime';

// Blended "True Payment Cost" — Square processing fees as a % of total revenue,
// from Sales Summary (12mo to 15 Jun 2026): $12,916.54 fees / $1,262,991.94 collected.
// Update periodically by re-pulling the same report. Cash sales carry no fee, so this
// is a business-wide blended rate — applied to margin %, not baked into per-item costs.
const MERCHANT_FEE_PCT = 1.02;

interface Todo {
  id: string;
  text: string;
  checked: boolean;
  isHeader?: boolean;
  isRecurring?: boolean;
  // Persistent task injected by /api/dashboard — stays every day until ticked off,
  // with no expiry. Ticking it writes to the permanent "_sticky_done" checked-state
  // key instead of today's date.
  isSticky?: boolean;
  // Shopping list item — checked state comes from Notion to_do.checked (via
  // /api/check-shopping), NOT from the date-keyed server state. applyServerChecked
  // must skip these so it doesn't reset them to unchecked on every refresh.
  isShopping?: boolean;
  // Linked Notion Projects DB page — set when this task was pinned (📌) and a
  // project was created for it (see handlePinTask / /api/pin-task). Its checklist
  // arrives pre-attached as `subtasks` from /api/dashboard, and renders inline as
  // an expandable "ongoing project" on the pinned row in Daily To Do.
  projectId?: string;
  subtasks?: Todo[];
  // Unticked task from a past day, injected by /api/dashboard. Renders red at the
  // top labelled "<CATEGORY> • NOT COMPLETED YESTERDAY" until ticked; rolls forward
  // each day until ticked or dismissed (✕).
  isMissed?: boolean;
}

interface Project {
  id: string;
  name: string;
  status: string;
  todos: Todo[];
}

// TIGER OS Backlog — manual to-do tasks (Update widget). Subtasks reuse Todo.
interface BacklogTask {
  id: string;
  name: string;
  done: boolean;
  order: number | null;
  subtasks: Todo[];
}

interface Shift {
  date: string;
  label: string;
  working: boolean;
  start: string;
  end: string;
  area: string;
  comment: string;
}

interface DashboardData {
  dateStr: string;
  weather: string;
  todayStr: string;
  dailyTasks: Todo[];
  projects: Project[];
  personalTodos: Todo[];
  cleanOpen?: number; // THE DOCUMENT Clean Transactions items still owed
}

interface WeekDay {
  count: number;
  tasks: Todo[];
}


interface CostingProduct {
  id: string;
  name: string;
  category: string;
  cost: number | null;
  sellPrice: number | null;
  profitPct: number | null;
  prevMargin: number | null;
  marginChangedAt: string | null;
  margin: number | null;
  marginDollar: number | null;
  lastReviewedStr: string | null;
  daysSinceReview: number | null;
  needsReview: boolean;
  notes: string;
}

const CATEGORY_ORDER = ['ORDER', 'ADMIN', 'MAINTENANCE', 'STAFF', 'COSTING', 'MERCHANDISE', 'PERSONAL'];

// Shared "tile" look used by action items, the brain-dump capture box, and the
// collapsible project headers so they all read as the same component.
const TILE_STYLE: React.CSSProperties = { ...glassTileStyle };
// Universal buttons (half-height Daily To Do tile) — see app/lib/theme.ts.
const BTN: React.CSSProperties = glassButtonStyle;
const BTN_PRIMARY: React.CSSProperties = { ...glassButtonStyle, ...glassButtonPrimaryStyle };
const btnChip = (on: boolean): React.CSSProperties => (on ? { ...glassButtonStyle, ...glassButtonActiveStyle } : glassButtonStyle);

// ── Widget icons (Lucide) ────────────────────────────────────────────────────
// One place mapping each widget to its Lucide icon. `glyph` sets the icon size;
// falls back to ~56% of the chip. Colour: neutral grey (--color-ink-label).
type WidgetIconName = 'daily' | 'week' | 'projects' | 'coffee' | 'food' | 'sweets' | 'other' | 'supplier' | 'updates' | 'shopping' | 'flash' | 'morning' | 'google' | 'costings' | 'story' | 'socials' | 'document' | 'labour' | 'calendar' | 'printers';

const WIDGET_ICON: Record<WidgetIconName, LucideIcon> = {
  daily: Zap, week: CalendarDays, projects: Target, coffee: Coffee, food: Sandwich, sweets: CakeSlice, other: ShoppingBag, supplier: Package, updates: Rocket, shopping: ShoppingCart, flash: TrendingUp, morning: Sun, google: Star, costings: Receipt, story: GalleryVerticalEnd, socials: Megaphone, document: ScrollText, labour: Users, calendar: CalendarClock, printers: Printer,
};

function WidgetIcon({ name, chip = 28, glyph }: { name: WidgetIconName; chip?: number; glyph?: number }) {
  const Icon = WIDGET_ICON[name];
  return <Icon size={glyph ?? Math.round(chip * 0.56)} strokeWidth={2} aria-hidden style={{ display: 'block', color: 'var(--color-ink-label)' }} />;
}

const SUPPLIER_LINKS: Record<string, string> = {
  'dench': 'https://denchbakers.cybakeshop.com.au/home',
  'seven seeds': 'https://sevenseedswholesale.com.au/account/',
  'noisette': 'https://connect.noisette.com.au/',
  'redimilk': 'https://app.fresho.com/redi-milk-australia-pty-ltd',
  'planetware': 'tel:0410469212',
  'candied': `mailto:hello@candiedbakery.com.au?subject=${encodeURIComponent("G'DAY TIGER Order")}&body=${encodeURIComponent("Hey Guys,\n\nCan we please get\nx Paninis\nx Marshmallow Cookies\nx Candied Pies\nx Brownie Slab\nx Carrot Cakes\nx Maple Pecan\n\nThanks,\nJono")}`,
  'little bertha': 'https://app.ordermentum.com/retailer/be811b6f-26ab-4115-9cd7-91d26dec6e44/supplier/2bcab476-f259-4c27-985c-3155f4e62d97',
  '5ways': 'https://www.5ways.com.au/',
  'sciclunas': 'https://app.fresho.com/customer_ordering/companies/82cf0122-77fc-43e9-aca1-68e2e87638e8/marketplaces/f6e1dc97-0210-4727-9854-ab45ec9b7f42',
  "scicluna's": 'https://app.fresho.com/customer_ordering/companies/82cf0122-77fc-43e9-aca1-68e2e87638e8/marketplaces/f6e1dc97-0210-4727-9854-ab45ec9b7f42',
  'mörk': 'https://app.ordermentum.com/retailer/be811b6f-26ab-4115-9cd7-91d26dec6e44/supplier/80cb587e-5134-486b-b18a-d94d4957ffc0',
  'mork': 'https://app.ordermentum.com/retailer/be811b6f-26ab-4115-9cd7-91d26dec6e44/supplier/80cb587e-5134-486b-b18a-d94d4957ffc0',
  // Weekly nudge from the GBP Apps Script — opens the Google tile in TigerOS itself.
  'add photos to google': '/?open=google',
  // Weekly Monday task — opens the on-demand Claude task that recodes the week's
  // supplier payments in Xero with the right GST split. Click Run now there.
  'xero gst coding': 'https://claude.ai/scheduled-task/trig_016neUT3Hit1C1QAiN4LTTrH',
};

const applyServerChecked = (todos: Todo[], date: string, state: Record<string, string[]>): Todo[] => {
  const checkedIds = new Set(state[date] || []);
  // Recurring tasks moved away from this date are stored under `date:moved` and filtered out entirely.
  const movedIds = new Set(state[`${date}:moved`] || []);
  // Persistent ([STICKY]) tasks ticked off are recorded permanently under "_sticky_done".
  // The API already drops these from the day lists, but filtering here too means a
  // just-ticked sticky (held in pendingWrites) can't bounce back if a stale poll
  // re-returns it before Notion propagates the write.
  const stickyDone = new Set(state['_sticky_done'] || []);
  return todos
    .filter(t => t.isHeader || (!movedIds.has(t.id) && !stickyDone.has(t.id)))
    // Shopping items: checked state is owned by Notion to_do.checked (written by
    // /api/check-shopping). Skip them here — the date-keyed state doesn't track them
    // and would reset them to unchecked on every refresh.
    .map(t => (t.isHeader || t.isShopping) ? t : { ...t, checked: checkedIds.has(t.id) });
};

// Badge count for a day in the Week Ahead: unchecked day tasks (stickies included,
// shopping excluded — it has its own tile). Derived from the same task list the
// Daily To Do renders for that day, so it tracks optimistic ticks and matches what
// the user sees exactly.
const uncheckedTaskCount = (tasks: Todo[]): number =>
  tasks.filter(t => !t.isHeader && !t.isShopping && !t.checked).length;

// `bare` renders the card chromeless and auto-height for use inside the bottom
// sheet: no nested white panel, no fixed 575px height, no ▲ collapse (the sheet
// supplies its own close ✕ and grab handle). Content flows naturally and the
// sheet itself scrolls.
// `bare` renders the card chromeless (no nested white panel, no fixed height, no
// ▲ collapse) for use inside the bottom sheet — the sheet supplies the fixed
// height, the close ✕ and the single scroll. Content flows naturally.
function Card({ icon, title, children, headerRight, onCollapse, bare }: {
  icon: React.ReactNode; title: string; children: React.ReactNode; headerRight?: React.ReactNode;
  onCollapse?: () => void;
  bare?: boolean;
}) {
  return (
    <div
      style={bare ? undefined : { ...glassStrongStyle, height: '575px', overflow: 'hidden' }}
      className={bare ? 'flex flex-col gap-4' : 'rounded-3xl p-5 flex flex-col gap-4'}
    >
      <div className="flex items-center gap-2 shrink-0">
        {icon}
        <span className="text-xs font-bold tracking-widest uppercase" style={{ fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' }}>{title}</span>
        {(headerRight || (onCollapse && !bare)) && (
          <div className="ml-auto flex items-center gap-2">
            {headerRight}
            {onCollapse && !bare && (
              <button onClick={onCollapse} aria-label="Collapse" title="Collapse" className="leading-none opacity-60 hover:opacity-100 transition-opacity" style={{ color: 'var(--color-ink-muted)' }}><ChevronUp size={16} strokeWidth={2} aria-hidden /></button>
            )}
          </div>
        )}
      </div>
      <div className={bare ? '' : 'no-scrollbar flex-1 overflow-y-auto min-h-0'}>{children}</div>
    </div>
  );
}

// Square launcher tile — uniform size, opens its full widget on tap. `active`
// gives the open tile a highlighted ring so the dock reads as a set.
// Launcher grid — on desktop, every tile sits on one row up to 7 tiles; from 8
// tiles it splits evenly over 2 rows (8 → 4+4, 9 → 5+4 …). Mobile stays 3-up.
function LauncherGrid({ children }: { children: React.ReactNode }) {
  const count = Children.toArray(children).filter(Boolean).length;
  const cols = count <= 7 ? Math.max(count, 1) : Math.ceil(count / 2);
  return (
    <div
      className="md:col-span-2 grid grid-cols-3 md:grid-cols-[repeat(var(--launch-cols),minmax(0,1fr))] gap-3"
      style={{ '--launch-cols': cols } as React.CSSProperties}
    >
      {children}
    </div>
  );
}

function LauncherTile({ icon, title, subtitle, badgeText, alert, active, onClick }: {
  icon: React.ReactNode; title: string; subtitle?: string; badgeText?: string | number; alert?: boolean; active?: boolean; onClick: () => void;
}) {
  return (
    <div
      onClick={onClick}
      role="button"
      className="rounded-3xl cursor-pointer flex flex-col items-center justify-center gap-1.5 p-3 text-center transition-all"
      style={{
        ...TILE_STYLE,
        aspectRatio: '1 / 1',
        ...(active ? { border: '1.5px solid var(--color-brand-peach)', boxShadow: 'var(--glass-shadow), var(--glass-ring)' } : {}),
      }}
    >
      {icon}
      <span className="text-[10px] font-bold tracking-widest uppercase leading-tight" style={{ fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--color-ink-label)' }}>{title}</span>
      {subtitle && <span className="text-[9px] tabular-nums" style={{ color: 'var(--color-ink-muted)', marginTop: '-2px' }}>{subtitle}</span>}
      <div className="flex items-center gap-1.5" style={{ minHeight: '22px' }}>
        {alert && (
          <span title="Needs attention" style={{ width: '8px', height: '8px', borderRadius: '50%', background: 'var(--color-danger)', flexShrink: 0, boxShadow: '0 0 0 3px var(--tint-danger)' }} />
        )}
        {badgeText !== undefined && badgeText !== '' && (
          <span className="flex items-center justify-center rounded-full font-bold tabular-nums" style={{ minWidth: '22px', height: '22px', padding: '0 7px', background: 'var(--color-brand-peach)', color: 'var(--color-ink-strong)', fontSize: '11px', flexShrink: 0 }}>{badgeText}</span>
        )}
      </div>
    </div>
  );
}

// Widgets open over the dashboard. Desktop (mouse, 768px+): a floating window — drag it by
// its top bar, resize from the bottom-right corner, no dimmed backdrop, so the Daily To Do
// and Week Ahead stay usable underneath (e.g. drag a Calendar event onto a To Do task).
// Where it sits and its size are remembered. Phones: the slide-up sheet below.
function BottomSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  const isDesktop = useSyncExternalStore(
    (cb) => { const mq = window.matchMedia(DESKTOP_MQ); mq.addEventListener('change', cb); return () => mq.removeEventListener('change', cb); },
    () => window.matchMedia(DESKTOP_MQ).matches,
    () => false,
  );
  return isDesktop
    ? <FloatingWindow open={open} onClose={onClose}>{children}</FloatingWindow>
    : <MobileSheet open={open} onClose={onClose}>{children}</MobileSheet>;
}

const DESKTOP_MQ = '(hover: hover) and (pointer: fine) and (min-width: 768px)';
const WINDOW_KEY = 'tigeros_window_v1';
type WinBox = { x: number; y: number; w: number; h: number };
const WIN_MIN_W = 420, WIN_MIN_H = 320, WIN_BAR = 44;

function clampBox(b: WinBox): WinBox {
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = Math.min(Math.max(b.w, WIN_MIN_W), vw - 16);
  const h = Math.min(Math.max(b.h, WIN_MIN_H), vh - 16);
  // Keep the top bar reachable: at least 120px of it on screen, never above the top.
  return { w, h, x: Math.min(Math.max(b.x, 120 - w), vw - 120), y: Math.min(Math.max(b.y, 8), vh - WIN_BAR) };
}
function defaultBox(): WinBox {
  const w = Math.min(720, window.innerWidth - 48), h = Math.min(Math.round(window.innerHeight * 0.8), 860);
  return { w, h, x: window.innerWidth - w - 24, y: 72 };   // right-hand side, clear of the To Do
}

function FloatingWindow({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  const [box, setBox] = useState<WinBox | null>(null);
  const boxRef = useRef<WinBox | null>(null);
  const winRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const [moving, setMoving] = useState(false);

  const save = (b: WinBox) => { boxRef.current = b; try { localStorage.setItem(WINDOW_KEY, JSON.stringify(b)); } catch { /* private mode */ } };

  // First open: the remembered spot (or the default), fitted to this screen.
  useEffect(() => {
    if (!open || boxRef.current) return;
    let b: WinBox = defaultBox();
    try { const raw = localStorage.getItem(WINDOW_KEY); if (raw) b = { ...b, ...JSON.parse(raw) }; } catch { /* ignore */ }
    b = clampBox(b);
    boxRef.current = b;
    const t = setTimeout(() => setBox(b), 0);
    return () => clearTimeout(t);
  }, [open]);

  // Escape closes; a smaller window (or screen) pulls it back on screen.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onResize = () => { if (boxRef.current) { const b = clampBox(boxRef.current); boxRef.current = b; setBox(b); } };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); };
  }, [open, onClose]);

  // Corner resize (CSS resize: both) → remember the new size.
  useEffect(() => {
    const el = winRef.current;
    if (!el || !open) return;
    const ro = new ResizeObserver(() => {
      const b = boxRef.current;
      if (!b) return;
      const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
      if (w !== b.w || h !== b.h) save({ ...b, w, h });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, box]);

  const onBarDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const b = boxRef.current; if (!b) return;
    drag.current = { dx: e.clientX - b.x, dy: e.clientY - b.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setMoving(true);
  };
  const onBarMove = (e: React.PointerEvent) => {
    const d = drag.current, b = boxRef.current; if (!d || !b) return;
    const nb = clampBox({ ...b, x: e.clientX - d.dx, y: e.clientY - d.dy });
    boxRef.current = nb; setBox(nb);
  };
  const onBarUp = () => { if (!drag.current) return; drag.current = null; setMoving(false); if (boxRef.current) save(boxRef.current); };

  const b = box;
  return (
    <div ref={winRef} role="dialog" aria-modal="false"
      style={{
        position: 'fixed', zIndex: 50,
        left: b ? b.x : 0, top: b ? b.y : 0, width: b ? b.w : 720, height: b ? b.h : 600,
        minWidth: WIN_MIN_W, minHeight: WIN_MIN_H, resize: 'both', overflow: 'hidden',
        display: 'flex', flexDirection: 'column',
        visibility: open && b ? 'visible' : 'hidden',
        opacity: open && b ? 1 : 0, transform: open ? 'scale(1)' : 'scale(0.97)',
        transition: moving ? 'none' : 'opacity 0.18s ease, transform 0.18s ease',
        pointerEvents: open ? 'auto' : 'none',
        background: 'var(--sheet-fill)',
        backdropFilter: 'blur(24px) saturate(180%)', WebkitBackdropFilter: 'blur(24px) saturate(180%)',
        borderRadius: '24px', boxShadow: 'var(--shadow-float)', border: '1px solid var(--line-light)',
      }}>
      {/* Top bar — drag to move */}
      <div onPointerDown={onBarDown} onPointerMove={onBarMove} onPointerUp={onBarUp} onPointerCancel={onBarUp}
        title="Drag to move" className="flex items-center justify-center shrink-0 relative select-none"
        style={{ height: WIN_BAR, cursor: moving ? 'grabbing' : 'grab', touchAction: 'none' }}>
        <div style={{ width: '40px', height: '5px', borderRadius: '999px', background: 'var(--tint-neutral-strong)' }} />
        <button onClick={onClose} aria-label="Close" style={{ position: 'absolute', top: '8px', right: '12px', width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-ink-label)', background: 'var(--tint-neutral)', borderRadius: '999px', border: 'none', cursor: 'pointer', padding: 0 }}><X size={16} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
      </div>
      <div className="no-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '4px 20px 20px' }}>
        {children}
      </div>
    </div>
  );
}

// Bottom sheet — secondary widgets open as a sheet that slides up over the
// dashboard. The two pinned widgets (Daily To Do, Week Ahead) and the launcher
// dock stay put underneath behind a scrim. Close by: swiping the handle down,
// tapping the scrim, the ✕, or the card's ▲. Content scrolls inside the sheet so
// the dashboard never reflows. One sheet at a time (toggleWidget is single-open).
function MobileSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startY = useRef(0);
  const draggingRef = useRef(false);
  const isMobile = useSyncExternalStore(
    (cb) => { const mq = window.matchMedia('(hover: none) and (pointer: coarse)'); mq.addEventListener('change', cb); return () => mq.removeEventListener('change', cb); },
    () => window.matchMedia('(hover: none) and (pointer: coarse)').matches,
    () => false,
  );

  // Lock background scroll while the sheet is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  // Close on Escape (desktop).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const onTouchStart = (e: React.TouchEvent) => { startY.current = e.touches[0].clientY; draggingRef.current = true; setDragging(true); };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!draggingRef.current) return;
    const dy = e.touches[0].clientY - startY.current;
    setDragY(dy > 0 ? dy : 0); // only allow dragging downward
  };
  const onTouchEnd = () => {
    draggingRef.current = false;
    setDragging(false);
    if (dragY > 120) onClose();
    setDragY(0);
  };

  return (
    <>
      {/* Scrim */}
      <div
        onClick={onClose}
        aria-hidden={!open}
        style={{
          position: 'fixed', inset: 0, zIndex: 40,
          background: 'var(--scrim)',
          backdropFilter: 'blur(2px)', WebkitBackdropFilter: 'blur(2px)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 0.3s ease',
        }}
      />
      {/* Sheet */}
      <div
        role="dialog"
        aria-modal="true"
        style={{
          position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 50,
          // Full-width on mobile; capped to the widget width and centred on desktop.
          maxWidth: '760px', marginLeft: 'auto', marginRight: 'auto',
          // Fixed height so every widget opens to the same size (content scrolls
          // inside); short widgets just leave clean space below.
          height: '85vh',
          display: 'flex', flexDirection: 'column',
          transform: open ? `translateY(${dragY}px)` : 'translateY(100%)',
          transition: dragging ? 'none' : 'transform 0.38s cubic-bezier(0.32,0.72,0,1)',
          pointerEvents: open ? 'auto' : 'none',
          background: 'var(--sheet-fill)',
          backdropFilter: 'blur(24px) saturate(180%)', WebkitBackdropFilter: 'blur(24px) saturate(180%)',
          borderTopLeftRadius: '28px', borderTopRightRadius: '28px',
          boxShadow: 'var(--shadow-float)',
          border: '1px solid var(--line-light)', borderBottom: 'none',
        }}
      >
        {/* Grab handle — swipe down to dismiss */}
        <div
          onTouchStart={isMobile ? onTouchStart : undefined}
          onTouchMove={isMobile ? onTouchMove : undefined}
          onTouchEnd={isMobile ? onTouchEnd : undefined}
          style={{ flexShrink: 0, padding: '10px 0 6px', display: 'flex', justifyContent: 'center', cursor: 'grab', touchAction: 'none' }}
        >
          <div style={{ width: '40px', height: '5px', borderRadius: '999px', background: 'var(--tint-neutral-strong)' }} />
        </div>
        {/* Close button */}
        <button onClick={onClose} aria-label="Close" style={{ position: 'absolute', top: '12px', right: '14px', zIndex: 2, width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '15px', lineHeight: 1, color: 'var(--color-ink-label)', background: 'var(--tint-neutral)', borderRadius: '999px', border: 'none', cursor: 'pointer', padding: 0 }}><X size={16} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
        {/* Content fills the fixed-height sheet; the widget inside owns its scroll.
            Capped + centred for desktop; top space clears the ✕ chip. */}
        <div className="no-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: '16px 20px calc(env(safe-area-inset-bottom, 0px) + 20px)' }}>
          <div style={{ maxWidth: '720px', margin: '0 auto', width: '100%' }}>
            {children}
          </div>
        </div>
      </div>
    </>
  );
}

// Claude logomark — radial burst in Claude orange. Hand-built approximation;
// drop in the official SVG asset here if a brand file is available.
// Claude's own mark in Claude's brand orange (#D97757) — not a TigerOS colour, so not a token.
function ClaudeLogo({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ display: 'block' }}>
      <g transform="translate(12,12)" fill="#D97757">
        {Array.from({ length: 12 }).map((_, i) => (
          <rect key={i} x={-1} y={-11} width={2} height={7.5} rx={1} transform={`rotate(${i * 30})`} />
        ))}
      </g>
    </svg>
  );
}

// Left-swipe-to-delete wrapper (mobile), matching the task tile gesture. Used
// for project tiles so projects are removed the same way tasks are — no button.
// On non-touch devices it just renders children (tasks have no desktop delete).
function SwipeToDelete({ children, onDelete, onClick }: { children: React.ReactNode; onDelete: () => void; onClick?: () => void; }) {
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);
  const isHorizontal = useRef(false);
  const didSwipeRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const [committed, setCommitted] = useState(false);
  const THRESHOLD = 90;
  const isMobile = useSyncExternalStore(
    (cb) => { const mq = window.matchMedia('(hover: none) and (pointer: coarse)'); mq.addEventListener('change', cb); return () => mq.removeEventListener('change', cb); },
    () => window.matchMedia('(hover: none) and (pointer: coarse)').matches,
    () => false,
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !isMobile) return;
    const preventScroll = (e: TouchEvent) => { if (isHorizontal.current) e.preventDefault(); };
    el.addEventListener('touchmove', preventScroll, { passive: false });
    return () => el.removeEventListener('touchmove', preventScroll);
  }, [isMobile]);

  const onTouchStart = (e: React.TouchEvent) => { if (!isMobile) return; touchStartX.current = e.touches[0].clientX; touchStartY.current = e.touches[0].clientY; isHorizontal.current = false; setSwiping(true); };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!isMobile || !swiping) return;
    const dx = e.touches[0].clientX - touchStartX.current;
    const dy = e.touches[0].clientY - touchStartY.current;
    if (!isHorizontal.current && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) isHorizontal.current = true;
    if (isHorizontal.current) { didSwipeRef.current = true; setOffset(Math.min(0, dx)); }
  };
  const onTouchEnd = () => {
    if (!isMobile) return;
    setSwiping(false);
    if (offset <= -THRESHOLD) { setCommitted(true); setOffset(-window.innerWidth); setTimeout(onDelete, 200); }
    else setOffset(0);
  };

  const absOffset = Math.abs(Math.min(0, offset));
  const eased = Math.min(absOffset / THRESHOLD, 1);

  return (
    <div ref={containerRef} className="relative overflow-hidden rounded-2xl" style={{ ...TILE_STYLE, minHeight: '62px' }}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
      <div className="absolute inset-0 flex items-center justify-end pr-4 rounded-2xl pointer-events-none"
        style={{ background: committed ? 'linear-gradient(270deg, var(--color-danger) 0%, color-mix(in srgb, var(--color-danger) 45%, white) 100%)' : `linear-gradient(270deg, color-mix(in srgb, var(--color-danger) ${Math.round(eased * 90)}%, transparent) 0%, color-mix(in srgb, var(--color-danger) ${Math.round(eased * 35)}%, transparent) 100%)`, opacity: offset < 0 ? 1 : 0, transition: swiping ? 'none' : 'background 0.2s ease' }}>
        <span style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--color-danger-deep)', opacity: eased }}>DELETE ←</span>
      </div>
      <div
        style={{ transform: `translateX(${offset}px)`, transition: swiping ? 'none' : 'transform 0.4s cubic-bezier(0.34,1.56,0.64,1)', willChange: 'transform' }}
        onClick={() => { if (!didSwipeRef.current) onClick?.(); didSwipeRef.current = false; }}
      >
        {children}
      </div>
    </div>
  );
}

// One-line title that ellipsises at rest and, on mouse hover, scrolls left like a
// carousel when it doesn't fit: a second copy follows a gap behind it, so the loop
// is seamless and never bounces back (CSS .task-marquee in globals.css). Titles that
// fit never move; touch screens have no hover so they're unchanged.
const MARQUEE_PX_PER_SEC = 80;
const MARQUEE_GAP_PX = 48;
function HoverMarquee({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  const outerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0); // one full lap: the title's width + the gap
  const start = () => {
    const el = outerRef.current, txt = textRef.current;
    if (!el || !txt) return;
    if (el.scrollWidth - el.clientWidth > 2) setShift(Math.ceil(txt.getBoundingClientRect().width) + MARQUEE_GAP_PX);
  };
  // Steady ~80px/s; a long title (~900px) laps in ~12s, after a ~0.5s pause on hover.
  const secs = shift / MARQUEE_PX_PER_SEC;
  return (
    <div
      ref={outerRef}
      className={`${className ?? ''} overflow-hidden whitespace-nowrap`}
      style={{ textOverflow: shift ? 'clip' : 'ellipsis' }}
      title={title}
      onMouseEnter={start}
      onMouseLeave={() => setShift(0)}
    >
      <span
        className={shift ? 'task-marquee' : undefined}
        style={shift ? ({ '--marquee-shift': `-${shift}px`, animationDuration: `${secs.toFixed(2)}s` } as React.CSSProperties) : undefined}
      >
        <span ref={textRef}>{children}</span>
        {shift > 0 && (
          // The trailing copy: hidden from screen readers and not clickable/tabbable.
          <span aria-hidden inert style={{ paddingLeft: MARQUEE_GAP_PX }}>{children}</span>
        )}
      </span>
    </div>
  );
}

function CheckItem({ id, text, checked, onChange, onDelete, onDelegate, onSwipeRight, onPin, onUnpin, label, isSticky, subtaskCount, onRowClick, highlight, onRename, rawText, missed, onTextLink, isEvent, eventColor, onEventMove, dragEvent, onEventDrop }: {
  id: string; text: string; checked: boolean;
  // A Google Calendar event's task: shows the calendar icon instead of the checkbox
  // (same as the Calendar widget). Not tickable — it crosses itself off once the event is over.
  isEvent?: boolean;
  eventColor?: string; // that calendar's colour (Calendar widget legend)
  onEventMove?: () => void; // Calendar widget: tapping the calendar icon opens "Move to" 
  dragEvent?: CalendarEvent; // the event behind this task: its calendar icon can be dragged onto another task
  onEventDrop?: (e: AddedEvent) => void; // a Calendar event dropped on this task → add it as a subtask
  onChange: (id: string, checked: boolean) => void;
  onDelete?: (id: string) => void;
  onDelegate?: () => void;
  onSwipeRight?: () => void;
  // Tapping the 📌 button converts this task to a [STICKY:date] persistent task
  // via /api/pin-task. Only offered when !isSticky (already-persistent tasks skip it).
  onPin?: () => void;
  // Tapping the 📌 badge on an already-pinned task reverts it to a plain task via
  // /api/unpin-task. Only offered when isSticky. When present, the static badge
  // becomes a hover-revealed button (same as onPin); without it, isSticky still
  // shows the plain non-interactive badge.
  onUnpin?: () => void;
  label?: string;
  context?: string;
  onContextSave?: (id: string, text: string) => void;
  // True when task is a [STICKY] block or auto-pinned (e.g. "Review pricing" text).
  // Shows a static 📌 badge instead of the tappable pin button.
  isSticky?: boolean;
  // Done/total for a pinned "ongoing project" row's linked checklist — display only.
  // The checklist itself renders as sibling tiles below (see the Daily To Do render),
  // not nested inside this tile.
  subtaskCount?: { done: number; total: number };
  // Overrides the default tap-to-expand-context behaviour — used by pinned "ongoing
  // project" rows to toggle their sibling checklist instead of the context editor.
  onRowClick?: () => void;
  // Peach highlight (same recipe as the Week Ahead "today/selected" row) — marks
  // pinned tasks as visually distinct from the rest of the list.
  highlight?: boolean;
  // Double-tap the task text to edit it in place; commits via /api/rename-task.
  onRename?: (id: string, text: string) => void;
  // Undecorated stored text to seed the editor (the `text` prop may carry live
  // review-margin decoration; rawText is what actually gets written back).
  rawText?: string;
  // Unticked "not completed yesterday" task — red tile + red label.
  missed?: boolean;
  // Renders the task text as a link (same look as supplier ORDER links). Used by
  // "Review pricing – <Item>" to-dos to jump to that item in the Costings widget.
  onTextLink?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef<number>(0);
  const touchStartY = useRef<number>(0);
  const swipeOffsetRef = useRef(0);
  const isHorizontal = useRef(false);
  const didSwipeRef = useRef(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const [committed, setCommitted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState('');
  const lastTextTapRef = useRef(0);
  const textTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const THRESHOLD = 90;

  const mouseDownRef = useRef(false);
  // Detect touch/mobile vs mouse/desktop. useSyncExternalStore is the SSR-safe
  // way to read a media query: server snapshot is false, the client reads the
  // real value on hydration, and it re-renders if the device capability changes.
  const isMobile = useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia('(hover: none) and (pointer: coarse)');
      mq.addEventListener('change', cb);
      return () => mq.removeEventListener('change', cb);
    },
    () => window.matchMedia('(hover: none) and (pointer: coarse)').matches,
    () => false,
  );
  // Right swipe (→ tomorrow) and drag-and-drop are split by device:
  //   mobile  → right swipe ✓, drag ✗
  //   desktop → right swipe ✗, drag ✓
  const canSwipeRight = !!onSwipeRight && isMobile;
  const canSwipeLeft = !!onDelete && isMobile;
  const canSwipe = canSwipeRight || canSwipeLeft;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !canSwipe) return;
    const preventScroll = (e: TouchEvent) => { if (isHorizontal.current) e.preventDefault(); };
    el.addEventListener('touchmove', preventScroll, { passive: false });
    return () => el.removeEventListener('touchmove', preventScroll);
  }, [canSwipe]);

  // Mouse handlers (desktop)
  const handleMouseDown = (e: React.MouseEvent) => {
    if (!canSwipe) return;
    touchStartX.current = e.clientX;
    touchStartY.current = e.clientY;
    swipeOffsetRef.current = 0;
    mouseDownRef.current = true;
    isHorizontal.current = false;
    didSwipeRef.current = false;
    setSwiping(false);
  };

  useEffect(() => {
    if (!canSwipe) return;
    const handleMouseMove = (e: MouseEvent) => {
      if (!mouseDownRef.current) return;
      const dx = e.clientX - touchStartX.current;
      const dy = e.clientY - touchStartY.current;
      if (!isHorizontal.current && Math.abs(dy) > Math.abs(dx)) return;
      if (dx > 2 && canSwipeRight) {
        isHorizontal.current = true;
        setSwiping(true);
        const clamped = Math.min(dx, 160);
        swipeOffsetRef.current = clamped;
        setSwipeOffset(clamped);
        setCommitted(clamped >= THRESHOLD);
      } else if (dx < -2 && canSwipeLeft) {
        isHorizontal.current = true;
        setSwiping(true);
        const clamped = Math.max(dx, -160);
        swipeOffsetRef.current = clamped;
        setSwipeOffset(clamped);
        setCommitted(clamped <= -THRESHOLD);
      }
    };
    const handleMouseUp = () => {
      if (!mouseDownRef.current) return;
      mouseDownRef.current = false;
      isHorizontal.current = false;
      setSwiping(false);
      if (swipeOffsetRef.current >= THRESHOLD && canSwipeRight) {
        didSwipeRef.current = true;
        setDismissed(true);
        setTimeout(() => onSwipeRight!(), 360);
      } else if (swipeOffsetRef.current <= -THRESHOLD && canSwipeLeft) {
        didSwipeRef.current = true;
        setDismissed(true);
        setTimeout(() => onDelete!(id), 360);
      } else {
        if (Math.abs(swipeOffsetRef.current) > 5) didSwipeRef.current = true;
        setSwipeOffset(0);
        setCommitted(false);
      }
      swipeOffsetRef.current = 0;
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => { window.removeEventListener('mousemove', handleMouseMove); window.removeEventListener('mouseup', handleMouseUp); };
  }, [canSwipe, canSwipeRight, canSwipeLeft, onSwipeRight, onDelete, id]);

  // Touch handlers (mobile)
  const handleTouchStart = (e: React.TouchEvent) => {
    if (!canSwipe) return;
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
    swipeOffsetRef.current = 0;
    isHorizontal.current = false;
    didSwipeRef.current = false;
    setSwiping(false);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!canSwipe) return;
    const dx = e.touches[0].clientX - touchStartX.current;
    const dy = e.touches[0].clientY - touchStartY.current;
    if (!isHorizontal.current && Math.abs(dy) > Math.abs(dx)) return;
    if (dx > 2 && canSwipeRight) {
      isHorizontal.current = true;
      setSwiping(true);
      const clamped = Math.min(dx, 160);
      swipeOffsetRef.current = clamped;
      setSwipeOffset(clamped);
      if (clamped >= THRESHOLD && !committed) setCommitted(true);
      if (clamped < THRESHOLD && committed) setCommitted(false);
    } else if (dx < -2 && canSwipeLeft) {
      isHorizontal.current = true;
      setSwiping(true);
      const clamped = Math.max(dx, -160);
      swipeOffsetRef.current = clamped;
      setSwipeOffset(clamped);
      if (clamped <= -THRESHOLD && !committed) setCommitted(true);
      if (clamped > -THRESHOLD && committed) setCommitted(false);
    }
  };

  const handleTouchEnd = () => {
    if (!canSwipe) return;
    isHorizontal.current = false;
    setSwiping(false);
    if (swipeOffsetRef.current >= THRESHOLD && canSwipeRight) {
      didSwipeRef.current = true;
      setDismissed(true);
      setTimeout(() => onSwipeRight!(), 360);
    } else if (swipeOffsetRef.current <= -THRESHOLD && canSwipeLeft) {
      didSwipeRef.current = true;
      setDismissed(true);
      setTimeout(() => onDelete!(id), 360);
    } else {
      if (Math.abs(swipeOffsetRef.current) > 5) didSwipeRef.current = true;
      setSwipeOffset(0);
      setCommitted(false);
    }
    swipeOffsetRef.current = 0;
  };

  const commitEdit = () => {
    setEditing(false);
    const next = draftText.trim();
    const original = (rawText ?? text).trim();
    if (next && next !== original) onRename?.(id, next);
  };
  // Single tap on the text falls through to the row's expand (after a short
  // delay); a second tap within the window cancels that and opens the editor.
  const handleTextTap = (e: React.MouseEvent) => {
    if (!onRename) return;
    e.stopPropagation();
    const now = Date.now();
    if (now - lastTextTapRef.current < 300) {
      if (textTapTimerRef.current) { clearTimeout(textTapTimerRef.current); textTapTimerRef.current = null; }
      lastTextTapRef.current = 0;
      setDraftText(rawText ?? text);
      setEditing(true);
    } else {
      lastTextTapRef.current = now;
      if (textTapTimerRef.current) clearTimeout(textTapTimerRef.current);
      textTapTimerRef.current = setTimeout(() => {
        textTapTimerRef.current = null;
        onRowClick?.();
      }, 300);
    }
  };

  // A Calendar event dragged over this task (desktop): highlight, and add it as a subtask on drop.
  const [eventOver, setEventOver] = useState(false);
  const acceptsEvent = (ev: React.DragEvent) => Boolean(onEventDrop) && !checked && ev.dataTransfer.types.includes(EVENT_MIME);
  const dropHandlers = onEventDrop ? {
    onDragOver: (ev: React.DragEvent) => { if (!acceptsEvent(ev)) return; ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; if (!eventOver) setEventOver(true); },
    onDragLeave: (ev: React.DragEvent) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node)) setEventOver(false); },
    onDrop: (ev: React.DragEvent) => {
      setEventOver(false);
      if (!acceptsEvent(ev)) return;
      ev.preventDefault();
      try { onEventDrop!(JSON.parse(ev.dataTransfer.getData(EVENT_MIME)) as AddedEvent); } catch { /* not an event */ }
    },
  } : {};
  // The calendar icon on an event's task is a drag handle; keep the swipe / reorder from starting.
  const iconDrag = dragEvent ? {
    draggable: true,
    title: 'Drag onto a To Do task to add it as a subtask',
    onDragStart: (ev: React.DragEvent) => { ev.stopPropagation(); startEventDrag(ev, dragEvent); },
    onMouseDown: (ev: React.MouseEvent) => ev.stopPropagation(),
    onPointerDown: (ev: React.PointerEvent) => ev.stopPropagation(),
    style: { cursor: 'grab' } as React.CSSProperties,
  } : {};

  if (dismissed) return null;

  const absOffset = Math.abs(swipeOffset);
  const swipeProgress = Math.min(absOffset / THRESHOLD, 1);
  const eased = swipeProgress < 0.5 ? 2 * swipeProgress * swipeProgress : 1 - Math.pow(-2 * swipeProgress + 2, 2) / 2;
  const isRightSwipe = swipeOffset > 0;
  const isLeftSwipe = swipeOffset < 0;

  return (
    <div ref={containerRef} className="relative overflow-hidden rounded-2xl"
      {...dropHandlers}
      onMouseDown={handleMouseDown}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      style={{
        userSelect: 'none', minHeight: '62px',
        ...(missed
          ? { background: 'var(--tint-danger)', border: '1px solid var(--line-danger)', boxShadow: 'var(--glass-shadow)' }
          : highlight
          ? glassSelectedStyle
          : glassTileStyle),
        ...(eventOver ? { ...glassSelectedStyle, boxShadow: 'var(--glass-shadow), var(--glass-ring)' } : {}),
      }}
    >
      {/* Right swipe reveal — tomorrow */}
      {canSwipeRight && (
        <div className="absolute inset-0 flex items-center pl-4 rounded-xl pointer-events-none"
          style={{
            background: committed && isRightSwipe
              ? 'linear-gradient(90deg, var(--color-brand-peach) 0%, color-mix(in srgb, var(--color-brand-peach) 85%, var(--color-warning)) 100%)'
              : `linear-gradient(90deg, color-mix(in srgb, var(--color-brand-peach) ${Math.round(eased * 90)}%, transparent) 0%, color-mix(in srgb, color-mix(in srgb, var(--color-brand-peach) 85%, var(--color-warning)) ${Math.round(eased * 70)}%, transparent) 100%)`,
            opacity: isRightSwipe ? 1 : 0,
            transition: swiping ? 'none' : 'background 0.2s ease',
          }}>
          <span style={{
            fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--color-ink-label)',
            opacity: isRightSwipe ? eased : 0,
            transform: `translateX(${(1 - eased) * -8}px)`,
            transition: swiping ? 'none' : 'all 0.2s ease',
          }}>
            → TOMORROW
          </span>
        </div>
      )}
      {/* Left swipe reveal — delete */}
      {canSwipeLeft && (
        <div className="absolute inset-0 flex items-center justify-end pr-4 rounded-xl pointer-events-none"
          style={{
            background: committed && isLeftSwipe
              ? 'linear-gradient(270deg, var(--color-danger) 0%, color-mix(in srgb, var(--color-danger) 45%, white) 100%)'
              : `linear-gradient(270deg, color-mix(in srgb, var(--color-danger) ${Math.round(eased * 90)}%, transparent) 0%, color-mix(in srgb, var(--color-danger) ${Math.round(eased * 35)}%, transparent) 100%)`,
            opacity: isLeftSwipe ? 1 : 0,
            transition: swiping ? 'none' : 'background 0.2s ease',
          }}>
          <span style={{
            fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--color-danger-deep)',
            opacity: isLeftSwipe ? eased : 0,
            transform: `translateX(${(1 - eased) * 8}px)`,
            transition: swiping ? 'none' : 'all 0.2s ease',
          }}>
            DELETE ←
          </span>
        </div>
      )}
      <div
        className="flex items-start gap-3 group px-3 py-2.5"
        style={{
          transform: `translateX(${swipeOffset}px)`,
          transition: swiping ? 'none' : 'transform 0.4s cubic-bezier(0.34,1.56,0.64,1)',
          willChange: 'transform',
        }}
        onClick={() => { if (!didSwipeRef.current) { onRowClick?.(); } didSwipeRef.current = false; }}
      >
        {isEvent && onEventMove ? (
          <button type="button" onClick={e => { e.stopPropagation(); onEventMove(); }} aria-label="Move to another day" title={dragEvent ? 'Tap to move to another day · drag onto a To Do task to add it as a subtask' : 'Move to another day'}
            {...(dragEvent ? { draggable: true, onDragStart: iconDrag.onDragStart, onMouseDown: iconDrag.onMouseDown, onPointerDown: iconDrag.onPointerDown } : {})}
            className="shrink-0 w-4 h-4 flex items-center justify-center p-0" style={{ marginTop: '2px', color: eventColor || 'var(--color-ink-label)', opacity: checked ? 0.5 : 1, ...(dragEvent ? { cursor: 'grab' } : {}) }}>
            <CalendarClock size={16} strokeWidth={2} aria-hidden style={{ display: 'block' }} />
          </button>
        ) : isEvent ? (
          <div aria-label={checked ? 'Calendar event — over' : 'Calendar event'} title={dragEvent ? 'Drag onto a To Do task to add it as a subtask' : 'Crosses itself off half an hour after it ends'}
            {...(dragEvent ? { draggable: true, onDragStart: iconDrag.onDragStart, onMouseDown: iconDrag.onMouseDown, onPointerDown: iconDrag.onPointerDown } : {})}
            className="shrink-0 w-4 h-4 flex items-center justify-center" style={{ marginTop: '2px', color: eventColor || 'var(--color-ink-label)', opacity: checked ? 0.5 : 1, ...(dragEvent ? { cursor: 'grab' } : {}) }}>
            <CalendarClock size={16} strokeWidth={2} aria-hidden style={{ display: 'block' }} />
          </div>
        ) : (
        <div onClick={e => { e.stopPropagation(); onChange(id, !checked); }} className="shrink-0 w-4 h-4 rounded flex items-center justify-center transition-colors cursor-pointer" style={{ background: checked ? 'var(--color-brand-peach)' : 'var(--surface-inset)', border: checked ? '1.5px solid var(--color-brand-peach)' : '1.5px solid var(--tint-neutral-strong)', marginTop: '2px' }}>
          {checked && <svg width="10" height="8" viewBox="0 0 10 8" fill="none"><path d="M1 4L3.5 6.5L9 1" stroke="var(--color-ink-strong)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}
        </div>
        )}
        <div className="flex-1 min-w-0">
          {/* Fixed-height tile: title is clamped to one line; a long one scrolls across
              on hover (HoverMarquee). Extra detail goes in subtasks, never in the title. */}
          {editing ? (
          <div className="text-sm leading-snug truncate">
            {(
              <input
                value={draftText}
                autoFocus
                onChange={e => setDraftText(e.target.value)}
                onPointerDown={e => e.stopPropagation()}
                onMouseDown={e => e.stopPropagation()}
                onTouchStart={e => e.stopPropagation()}
                onClick={e => e.stopPropagation()}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitEdit(); } else if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } }}
                onBlur={commitEdit}
                className="w-full text-sm font-semibold bg-transparent focus:outline-none border-b text-gray-800"
                style={{ borderColor: 'var(--color-brand-peach)' }}
              />
            )}
          </div>
          ) : (
          <HoverMarquee className="text-sm leading-snug" title={text.toUpperCase()}>
            {(() => {
              if (onTextLink && !checked) {
                // An inline span (not a <button>) so the title can ellipsise / scroll like the others.
                return <span role="button" tabIndex={0} className="font-semibold underline underline-offset-2 text-gray-800 cursor-pointer" title="Open in Costings"
                  onClick={e => { e.stopPropagation(); onTextLink(); }}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onTextLink(); } }}>{text.toUpperCase()}</span>;
              }
              const supplierUrl = SUPPLIER_LINKS[text.toLowerCase()];
              if (supplierUrl && !checked) {
                const internal = supplierUrl.startsWith('/');
                return <a href={supplierUrl} {...(internal ? {} : { target: '_blank', rel: 'noopener noreferrer' })} className="font-semibold underline underline-offset-2 text-gray-800" onClick={e => e.stopPropagation()}>{text.toUpperCase()}</a>;
              }
              return <span onClick={onRename ? handleTextTap : undefined} className={`transition-colors font-semibold ${checked ? 'line-through text-gray-400' : 'text-gray-800'} ${onRename ? 'cursor-text' : ''}`}>{text.toUpperCase()}</span>;
            })()}
          </HoverMarquee>
          )}
          {label && <p className={`text-xs mt-0.5 uppercase truncate ${missed ? '' : 'text-gray-400'}`} style={missed ? { color: 'var(--color-danger)' } : undefined}>{label}</p>}
        </div>
        {isSticky && (onUnpin ? (
          <button onClick={e => { e.stopPropagation(); onUnpin(); }} className="shrink-0 leading-none transition-opacity opacity-0 group-hover:opacity-100 mt-0.5" aria-label="Unpin task" title="Unpin — back to a normal task"><Pin size={13} strokeWidth={2.25} aria-hidden style={{ display: 'block', color: 'var(--color-ink-label)' }} fill="currentColor" /></button>
        ) : (
          <span className="shrink-0 text-xs mt-0.5 leading-none opacity-0 group-hover:opacity-100 transition-opacity" title="Persistent — stays until ticked off"><Pin size={13} strokeWidth={2.25} aria-hidden style={{ display: 'block', color: 'var(--color-ink-label)' }} fill="currentColor" /></span>
        ))}
        {!isSticky && !checked && onPin && <button onClick={e => { e.stopPropagation(); onPin(); }} className="shrink-0 leading-none transition-opacity opacity-0 group-hover:opacity-60 hover:!opacity-100 mt-0.5" aria-label="Pin task" title="Make persistent — stays until ticked off"><Pin size={13} strokeWidth={2.25} aria-hidden style={{ display: 'block', color: 'var(--color-ink-label)' }} /></button>}
        {subtaskCount && subtaskCount.total > 0 && <span className="shrink-0 text-xs text-gray-400 tabular-nums mt-0.5">{subtaskCount.done}/{subtaskCount.total}</span>}
        {onDelegate && <button onClick={e => { e.stopPropagation(); onDelegate!(); }} className="shrink-0 transition-opacity leading-none opacity-50 hover:opacity-100 mt-0.5" aria-label="Ask Claude" title="Ask Claude"><ClaudeLogo size={15} /></button>}
        {!isMobile && onDelete && <button onClick={e => { e.stopPropagation(); onDelete(id); }} className="shrink-0 leading-none text-gray-200 hover:text-[color:var(--color-danger)] transition-colors opacity-0 group-hover:opacity-100 mt-0.5" aria-label="Delete" title="Delete"><X size={14} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>}
      </div>
    </div>
  );
}

// Wraps a CheckItem with dnd-kit sortable wiring. The whole tile is the drag
// activator (same feel as dragging a task to another day). A plain click/tap still
// works because MouseSensor needs 6px of movement and TouchSensor a ~200ms hold
// before a drag starts, so checkbox taps, expand taps, and mobile swipes survive.
function SortableCheckItem(props: React.ComponentProps<typeof CheckItem>) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    position: 'relative',
    zIndex: isDragging ? 20 : undefined,
    opacity: isDragging ? 0.9 : 1,
    cursor: 'grab',
  };
  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
      <CheckItem {...props} />
    </div>
  );
}

// Generic sortable wrapper — makes an arbitrary block (e.g. a pinned "ongoing
// project" row plus its expanded subtask tiles) draggable as one unit. Same
// whole-tile drag feel as SortableCheckItem.
function SortableWrapper({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    position: 'relative',
    zIndex: isDragging ? 20 : undefined,
    opacity: isDragging ? 0.9 : 1,
    cursor: 'grab',
  };
  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
      {children}
    </div>
  );
}

// A subtask that is an event: "TITLE — WED 10 DEC, 7PM" (or "ALL DAY").
function eventSubtaskText(e: AddedEvent): string {
  const day = new Date(`${e.date}T12:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' });
  const t = (hm?: string) => {
    if (!hm) return '';
    const [h, m] = hm.split(':').map(Number);
    return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'AM' : 'PM'}`;
  };
  const when = e.allDay ? 'ALL DAY' : e.end ? `${t(e.start)}–${t(e.end)}` : t(e.start);
  return `${e.title} — ${day.replace(/,/g, '')}, ${when}`.toUpperCase();
}

// Tile-sized "+ Add subtask" / "+ Add event" rows under a task — same rounded-2xl /
// glassTileStyle / 62px recipe as CheckItem, so they sit flush as sibling tiles below
// the checklist rather than looking like a squeezed-in inline form.
// "+ Add event" opens the Calendar widget's event form: the event goes into Google Calendar
// (so it also shows on its own day) and is saved under the task as a subtask with its day and time.
function AddSubtaskRow({ onAdd, date, onEventAdded }: { onAdd: (text: string) => void; date: string; onEventAdded?: () => void }) {
  const [adding, setAdding] = useState(false);
  const [addingEvent, setAddingEvent] = useState(false);
  const [text, setText] = useState('');
  const submit = () => { if (text.trim()) { onAdd(text.trim()); setText(''); setAdding(false); } };
  if (addingEvent) {
    return (
      <EventForm date={date} onCancel={() => setAddingEvent(false)}
        onAdded={e => { setAddingEvent(false); onAdd(eventSubtaskText(e)); onEventAdded?.(); }} />
    );
  }
  if (!adding) {
    return (
      <div className="grid grid-cols-2 gap-2">
        <div onClick={() => setAdding(true)} role="button"
          className="rounded-2xl cursor-pointer flex items-center px-3"
          style={{ minHeight: '62px', ...glassTileStyle }}>
          <span className="text-sm text-gray-400 uppercase">+ Add subtask</span>
        </div>
        <div onClick={() => setAddingEvent(true)} role="button"
          className="rounded-2xl cursor-pointer flex items-center gap-2 px-3"
          style={{ minHeight: '62px', ...glassTileStyle }}>
          <CalendarClock size={15} strokeWidth={2} aria-hidden className="shrink-0" style={{ color: 'var(--color-ink-muted)' }} />
          <span className="text-sm text-gray-400 uppercase">+ Add event</span>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-2xl flex items-center gap-2 px-3" style={{ minHeight: '62px', ...glassTileStyle }}>
      <input value={text} onChange={e => setText(e.target.value)} autoFocus
        onKeyDown={e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') { setAdding(false); setText(''); } }}
        placeholder="NEW SUBTASK" className="flex-1 min-w-0 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all" style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
      <button onClick={submit} disabled={!text.trim()} className="disabled:opacity-40" style={BTN_PRIMARY}>Add</button>
      <button onClick={() => { setAdding(false); setText(''); }} className="text-gray-400 hover:text-gray-600 transition-colors text-lg leading-none shrink-0">&times;</button>
    </div>
  );
}

// Droppable wrapper for a Week Ahead day row — a dragged task dropped here moves to
// that day. Exposes isOver so the row can highlight while a task hovers over it.
function DroppableDay({ date, children }: { date: string; children: (isOver: boolean) => React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day:${date}` });
  return <div ref={setNodeRef}>{children(isOver)}</div>;
}

// Shopping quantities are encoded in the item text as a trailing "×N" (or "xN"),
// e.g. "basil ×2". Quantity of 1 is stored as just the name with no suffix.
function parseShoppingQty(raw: string): { name: string; qty: number } {
  const m = raw.match(/\s*[×x]\s*(\d+)\s*$/i);
  if (m && m.index !== undefined) {
    const qty = parseInt(m[1], 10);
    return { name: raw.slice(0, m.index).trim(), qty: qty > 0 ? qty : 1 };
  }
  return { name: raw.trim(), qty: 1 };
}
function buildShoppingText(name: string, qty: number): string {
  const n = name.trim();
  return qty > 1 ? `${n} ×${qty}` : n;
}

// Schedule type options for the add-task recurrence picker.
// Persistent tasks are created by pinning (📌) in the Daily To Do — see handlePinTask.
const RECURRENCE_OPTIONS = [
  { value: 'once', label: 'Once Off' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'fortnightly', label: 'Fortnightly' },
  { value: 'monthly', label: 'Monthly' },
] as const;

// Small pop-up opened from a button (e.g. a Week Ahead day's + or calendar icon). Every one
// looks the same: a title bar (drag it to move the pop-up, ✕ to close), then the form.
// Rendered into <body> so nothing clips it, above the widget window. Opens below the button,
// or above it near the bottom of the screen; closes on Escape or a click outside.
const POPOVER_W = 440;
function Popover({ anchor, title, onClose, children }: { anchor: HTMLElement; title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(() => {
    const r = anchor.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(POPOVER_W, vw - 16);
    const left = Math.min(Math.max(r.right - w, 8), vw - w - 8);
    const above = r.bottom > vh * 0.6;
    return { left, w, top: above ? undefined : r.bottom + 8, bottom: above ? vh - r.top + 8 : undefined, maxH: above ? r.top - 16 : vh - r.bottom - 16 };
  });
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [anchor, onClose]);

  // Drag by the title bar. Once moved it's placed by its top edge, kept on screen.
  const onBarDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const r = ref.current!.getBoundingClientRect();
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onBarMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d || !ref.current) return;
    const vw = window.innerWidth, vh = window.innerHeight, h = ref.current.offsetHeight;
    const left = Math.min(Math.max(e.clientX - d.dx, 8), vw - pos.w - 8);
    const top = Math.min(Math.max(e.clientY - d.dy, 8), vh - 44);
    setPos(p => ({ ...p, left, top, bottom: undefined, maxH: Math.max(vh - top - 16, Math.min(h, 200)) }));
  };
  const onBarUp = () => { drag.current = null; };

  return createPortal(
    <div ref={ref} role="dialog" aria-label={title} className="rounded-2xl flex flex-col"
      onClick={e => e.stopPropagation()}
      style={{ ...glassStrongStyle, background: 'var(--surface-solid)', position: 'fixed', zIndex: 60, left: pos.left, width: pos.w,
        top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH }}>
      <div onPointerDown={onBarDown} onPointerMove={onBarMove} onPointerUp={onBarUp} onPointerCancel={onBarUp}
        title="Drag to move" className="flex items-center gap-2 px-3 pt-3 pb-2 shrink-0 select-none" style={{ cursor: 'grab', touchAction: 'none' }}>
        <span className="flex-1 min-w-0 truncate text-xs font-bold tracking-widest uppercase" style={{ fontFamily: 'var(--font-display)', color: 'var(--color-ink-label)' }}>{title}</span>
        <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 transition-colors shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
      </div>
      <div className="px-3 pb-3 overflow-y-auto no-scrollbar">{children}</div>
    </div>,
    document.body,
  );
}

function RosterRow({ shift, isToday, isHighlighted, taskCount, onAdd, onEventAdded, onSelectDay, onDrop, onDragOver, onDragLeave, isDragOver }: {
  shift: Shift; isToday: boolean; isHighlighted: boolean; taskCount: number;
  onAdd: (date: string, text: string, recurrence: string) => void;
  onEventAdded?: () => void; // lets the + pop-up add an event to Google Calendar as well as a task
  onSelectDay: (date: string) => void;
  onDrop?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragOver?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave?: () => void;
  isDragOver?: boolean;
}) {
  // + → one pop-up next to the button: TASK (default) or EVENT, switched at the top.
  const [popup, setPopup] = useState<{ kind: 'task' | 'event'; anchor: HTMLElement } | null>(null);
  const [taskText, setTaskText] = useState('');
  const [recurrence, setRecurrence] = useState<string>('once');
  const close = () => { setPopup(null); setTaskText(''); setRecurrence('once'); };
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const anchor = e.currentTarget;
    setPopup(p => (p ? null : { kind: 'task', anchor }));
  };
  const setKind = (kind: 'task' | 'event') => setPopup(p => (p ? { ...p, kind } : p));
  const submit = () => {
    if (!taskText.trim()) return;
    onAdd(shift.date, taskText.trim().toUpperCase(), recurrence);
    close();
  };
  const dayName = shift.label.toUpperCase();

  const baseStyle = isDragOver
    ? { background: 'var(--tint-success)', borderColor: 'var(--line-success)', boxShadow: '0 0 0 2px var(--tint-success)' }
    : isHighlighted
      ? glassSelectedStyle
      : { ...glassTileStyle };

  return (
    <div
      className={`relative rounded-2xl transition-all ${isDragOver ? 'border' : isHighlighted ? 'border' : ''}`}
      style={{ minHeight: '62px', ...baseStyle }}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
    >
      <div className="absolute inset-0 flex items-center justify-between py-2 px-3 cursor-pointer" onClick={() => onSelectDay(shift.date)}>
        <div>
          <span className={`text-sm font-semibold uppercase ${shift.working ? 'text-gray-800' : 'text-gray-400'}`}>{shift.label}{isToday && <span className="ml-2 text-xs font-medium text-gray-400">TODAY</span>}</span>
          {shift.working && shift.area && <p className="text-xs text-gray-400 mt-0.5 uppercase">{shift.area}</p>}
          {shift.working && shift.comment && <p className="text-xs text-gray-400 mt-0.5">{shift.comment}</p>}
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-sm font-medium uppercase ${shift.working ? 'text-gray-500' : 'text-gray-300'}`}>{shift.working ? `${shift.start} – ${shift.end}` : 'Not working'}</span>
          <button onClick={() => onSelectDay(shift.date)} className="flex items-center justify-center rounded-full font-bold transition-all hover:scale-110" style={{ width: '22px', height: '22px', background: taskCount > 0 ? 'var(--color-brand-peach)' : 'var(--tint-neutral)', color: taskCount > 0 ? 'var(--color-ink-strong)' : 'var(--color-ink-muted)', flexShrink: 0, fontSize: '11px' }} title={`${taskCount} task${taskCount !== 1 ? 's' : ''}`}>{taskCount}</button>
          <button onClick={toggle} className="transition-colors text-xl leading-none font-light text-gray-300 hover:text-gray-400"
            style={popup ? { color: 'var(--color-ink-label)' } : undefined} aria-label="Add a task or event" title="Add a task or event">+</button>
        </div>
      </div>

      {popup && (
        <Popover anchor={popup.anchor} title={`ADD ${popup.kind === 'task' ? 'TASK' : 'EVENT'} · ${dayName}`} onClose={close}>
          <div className="flex flex-col gap-2">
            {onEventAdded && (
              <div className="flex items-center gap-2" role="tablist" aria-label="Add a task or an event">
                <button role="tab" aria-selected={popup.kind === 'task'} onClick={() => setKind('task')} style={btnChip(popup.kind === 'task')}>
                  <Check size={13} strokeWidth={2.25} aria-hidden /> TASK
                </button>
                <button role="tab" aria-selected={popup.kind === 'event'} onClick={() => setKind('event')} style={btnChip(popup.kind === 'event')}>
                  <CalendarClock size={13} strokeWidth={2.25} aria-hidden /> EVENT
                </button>
              </div>
            )}
            {popup.kind === 'task' ? (
              <>
                <input autoFocus value={taskText} onChange={e => setTaskText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') submit(); }} placeholder="NEW TASK" aria-label="New task"
                  className={`w-full ${FIELD_CLS}`} style={FIELD_STYLE} />
                <div className="flex items-center gap-2 flex-wrap">
                  {RECURRENCE_OPTIONS.map(opt => (
                    <button key={opt.value} onClick={() => setRecurrence(opt.value)} style={btnChip(recurrence === opt.value)}>{opt.label}</button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={submit} disabled={!taskText.trim()} className="disabled:opacity-40" style={BTN_PRIMARY}>ADD TASK</button>
                </div>
              </>
            ) : onEventAdded && (
              <EventForm bare date={shift.date} onCancel={close} onAdded={() => { close(); onEventAdded(); }} />
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}

const HIST_KEY     = 'gdt_costings_history_v1';
const ING_HIST_KEY = 'gdt_ingredient_history_v1';

type SnapEntry = { date: string; d: Record<string, { p: number; s: number }> };
type IngSnap   = { date: string; d: Record<string, number> };

type IngredientPrice = { key: string; name: string; price: number; unit: string; supplier: string };
type IngredientPricesData = { type: string; updated: string | null; ingredients: IngredientPrice[] };

type DriftSeverity = 'yellow' | 'amber' | 'red';
type DriftWarning = {
  cell: string;
  sheet?: string;   // FOOD / COFFEE — the same cell can be different items on each sheet
  label: string;
  daysStale: number | null;
  refreshDays: number;
  severity: DriftSeverity;
  ingredientKey: string | null;
  neverSeen: boolean;
};
type PackChange = {
  cell: string;
  label: string;
  oldPack: number;
  newPack: number;
  cartonPrice: number;
  oldUnitCost: number | null;
  newUnitCost: number;
  unitCostPct: number | null;
  date: string;
};
type UnmappedSku = { sig: string; supplier: string; description: string; price: number; date: string; code?: string };
// InvoiceHealth.gs: the scanner thinks a supplier changed its invoices (see ihCollectWarnings_).
type LayoutWarning = { supplier: string; kind: 'unreadable' | 'fewer' | 'skippedFile' | 'skippedEmail'; detail: string; files: string[]; since: string };
type PriceDriftData = {
  type: string;
  updated: string | null;
  warnings: DriftWarning[];
  packChanges?: PackChange[];
  unmappedSkus?: UnmappedSku[];
  layoutWarnings?: LayoutWarning[];
};

type MarginReviewItem = {
  name: string;
  category: string;
  margin: number;
  sell: number;
  weeklyQty: number;
  weeklyGross: number;
  shortfall: number;
  severity: 'red' | 'amber';
};
type MarginReviewData = {
  type: string;
  updated: string | null;
  weekStart?: string;
  weekEnd?: string;
  targetMargin?: number;
  items: MarginReviewItem[];
  totalShortfall?: number;
  coffeeShortfall?: number;
  foodShortfall?: number;
  coffeeShortfallPct?: number;
  foodShortfallPct?: number;
  coffeeRevenue?: number;
  foodRevenue?: number;
  coffeeFlagged?: number;
  foodFlagged?: number;
  greenCount?: number;
  unmatchedCoffeeCount?: number;
  unmatchedCoffeeQty?: number;
  sales?: { name: string; weeklyQty: number }[];
  unmatched?: { name: string; weeklyQty: number; weeklyGross: number }[];
};

// "Review pricing – <Item> (NN.N%)" to-dos are a frozen text snapshot from
// whenever the task was created (see isReviewPricingTask in dayTasks.ts) — the
// percentage drifts out of sync with Notion/Costings/TigerOS as new invoices
// land. Swap the trailing (NN.N%) for the current live margin from
// marginReview.items at render time so the Daily To Do always matches the
// live figure. The underlying Notion block text (task.text) is left
// untouched — only the on-screen label is rewritten.
// Handles both "(NN.N%)" and "($10, NN%)" suffixes — anything before the % in
// the brackets (e.g. the price) is kept as-is.
const REVIEW_PRICING_PCT_RE = /^(review pricing\b[\s\-–—:]*)(.+?)\s*\(([^)]*?)[\d.]+%\)\s*$/i;
// reviewMap is keyed by product name (ALL CAPS) → current gross margin %.
// Built from `costings` (30-min Notion sync, covers every product) NOT from
// marginReview.items (weekly run, only flagged items — too sparse for this).
function withLiveReviewMargin(text: string, reviewMap: Map<string, number>): string {
  const m = text.match(REVIEW_PRICING_PCT_RE);
  if (!m) return text;
  const [, prefix, itemName, pre] = m;
  const margin = reviewMap.get(itemName.trim().toUpperCase());
  if (margin === undefined) return text;
  return `${prefix}${itemName.trim()} (${pre}${margin.toFixed(1)}%)`;
}

// Resolve a "Review pricing – <Item> (...)" to-do to its Costings product, so the
// task can deep-link into the Costings widget. Exact name first, then a
// contains-match either way (handles "CANDIED PIE" vs "Candied Pie (Apple)").
const REVIEW_PRICING_NAME_RE = /^review pricing\b[\s\-–—:]*(.+?)\s*(?:\([^)]*\))?\s*$/i;
function findReviewProduct(text: string, costings: CostingProduct[]): CostingProduct | null {
  const m = text.trim().match(REVIEW_PRICING_NAME_RE);
  if (!m) return null;
  const want = m[1].trim().toUpperCase();
  if (!want) return null;
  const norm = (p: CostingProduct) => p.name.toUpperCase().trim();
  return costings.find(p => norm(p) === want)
    ?? costings.find(p => norm(p).includes(want) || want.includes(norm(p)))
    ?? null;
}

// Rolling "True Payment Cost" — Square fees as a % of total revenue, computed
// by apps-script/PaymentFeeTracker.js. Until enough days have backfilled,
// the dashboard falls back to MERCHANT_FEE_PCT.
type PaymentFeesData = {
  type: string;
  updated: string | null;
  daysCovered: number;
  totalCollected: number;
  totalFees: number;
  feePct: number | null;
};

// Minimum days of live data before trusting the live rate over the static fallback.
const PAYMENT_FEES_MIN_DAYS = 30;

type RecipeMapProduct = {
  id?: string;
  section: string;
  source: 'food' | 'coffee';
  direct: string[];
  expanded: string[];
};
type RecipeMapData = {
  type: string;
  updated: string | null;
  products: Record<string, RecipeMapProduct>;
  ingredient_to_products: Record<string, string[]>;
  sub_recipes: Record<string, string[]>;
};

type IngredientChange = {
  key: string; name: string; unit: string; supplier: string; currentPrice: number;
  oldPrice?: number; delta?: number; pct?: number; daysAgo?: number;
  affectedProducts: MarginChange[];
  drift?: DriftWarning;
};

type MarginChange = {
  name: string;
  category: string;
  oldPct: number;
  newPct: number;
  dp: number;
  dc: number;
  sellPrice: number | null;
  daysAgo: number;
  via?: string; // set when the ingredient reaches the product through a made-in-house mix
};

const FADE_MASK = 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)';

function productMatchesIngredient(productName: string, ingredientKey: string): boolean {
  const n = productName.toUpperCase();
  type Rule = { inc: string[]; exc?: string[] };
  const MAP: Record<string, Rule> = {
    // ── Coffee ────────────────────────────────────────────────────────────────
    sungold_jersey_fc:   { inc: ['FC MILK', 'ICED LATTE', 'HOT CHOCOLATE', 'CHAI', 'MOCHA', 'FLAT WHITE', 'LATTE', 'CAPPUCCINO'], exc: ['SOY', 'OAT', 'ALMOND', 'LOWFAT', 'LOW FAT', 'SKINNY'] },
    sungold_lowfat:      { inc: ['LOWFAT', 'LOW FAT', 'SKINNY'] },
    happy_soy:           { inc: ['SOY'] },
    alt_dairy_oat:       { inc: ['OAT'] },
    alt_dairy_almond:    { inc: ['ALMOND'] },
    coffee_beans:        { inc: ['COFFEE', 'LATTE', 'MOCHA', 'ESPRESSO', 'LONG BLACK', 'FLAT WHITE', 'CAPPUCCINO'], exc: ['HOT CHOCOLATE', 'DECAF'] },
    decaf_beans:         { inc: ['DECAF'] },
    chai:                { inc: ['CHAI'] },
    chocolate:           { inc: ['HOT CHOCOLATE', 'MOCHA'] },
    straw:               { inc: ['ICED LATTE'] },
    cup_large:           { inc: ['TAKEAWAY'], exc: ['SOY', 'OAT', 'ALMOND', 'DECAF', 'FILTER', 'BATCH'] },
    cup_medium:          { inc: ['TAKEAWAY SOY', 'TAKEAWAY OAT', 'TAKEAWAY ALMOND', 'TAKEAWAY DECAF'] },
    lid_standard:        { inc: ['TAKEAWAY'] },
    // ── Bread ─────────────────────────────────────────────────────────────────
    sourdough:           { inc: ['H+C SANDWICH', 'BEEF SANDWICH', 'TUNA SANDWICH', 'CAPONATA', 'MUSHROOM'] },
    ciabatta:            { inc: ['SALAMI PANINI', 'AUTOGRILL'] },
    potato_bun:          { inc: ['CHICKEN SCHNITTA'] },
    croissant:           { inc: ['CROISSANT'] },
    // ── Meats ─────────────────────────────────────────────────────────────────
    ham:                 { inc: ['H+C SANDWICH', 'CROISSANT'], exc: ['TIGER STYLE'] },
    beef_pastrami:       { inc: ['BEEF SANDWICH'] },
    salami:              { inc: ['SALAMI', 'AUTOGRILL'] },
    tuna:                { inc: ['TUNA'] },
    chicken:             { inc: ['CHICKEN', 'SCHNITTA'] },
    // ── Cheese ────────────────────────────────────────────────────────────────
    mozzarella:          { inc: ['H+C SANDWICH', 'SALAMI PANINI', 'AUTOGRILL', 'MUSHROOM', 'CAPONATA'] },
    swiss_cheese:        { inc: ['BEEF SANDWICH', 'CROISSANT', 'CHICKEN SCHNITTA'] },
    taleggio:            { inc: ['MUSHROOM'] },
    american_cheese:     { inc: ['TUNA SANDWICH'] },
    parmesan_grated:     { inc: ['MUSHROOM'] },
    parmesan_block:      { inc: ['MUSHROOM'] },
    // ── Vegetables ────────────────────────────────────────────────────────────
    tomato:              { inc: ['SALAMI PANINI', 'AUTOGRILL', 'TIGER STYLE'] },
    sauerkraut:          { inc: ['BEEF SANDWICH'] },
    pickles:             { inc: ['BEEF SANDWICH', 'TIGER STYLE', 'TUNA'] },
    mushrooms_raw:       { inc: ['MUSHROOM'] },
    red_onion:           { inc: ['SALAMI PANINI', 'AUTOGRILL', 'TUNA'] },
    fennel:              { inc: ['CHICKEN SCHNITTA'] },
    red_chilli:          { inc: ['TUNA'] },
    jalapeno:            { inc: ['CHICKEN SCHNITTA'] },
    parsley:             { inc: ['TUNA', 'MUSHROOM'] },
    dill:                { inc: ['CHICKEN SCHNITTA'] },
    bananas:             { inc: ['BANANA BREAD'] },
    eggplant:            { inc: ['CAPONATA'] },
    lemon:               { inc: ['CAPONATA', 'MUSHROOM'] },
    carrot:              { inc: [] },
    leni_peppers:        { inc: ['CAPONATA'] },
    // ── Sauces ────────────────────────────────────────────────────────────────
    dijon_mustard:       { inc: ['CHICKEN SCHNITTA'] },
    mayo:                { inc: ['TUNA', 'CHICKEN SCHNITTA', 'BEEF SANDWICH'] },
    ketchup:             { inc: ['TIGER STYLE'] },
    // ── Made In House ─────────────────────────────────────────────────────────
    tuna_mix:            { inc: ['TUNA SANDWICH'] },
    caponata:            { inc: ['CAPONATA'] },
    mushroom_mix:        { inc: ['MUSHROOM'] },
    schnittas:           { inc: ['CHICKEN SCHNITTA'] },
    tiger_sauce:         { inc: ['TIGER STYLE', 'BEEF SANDWICH'] },
    honey_mustard_mayo:  { inc: ['CHICKEN SCHNITTA'] },
    // ── Extras ────────────────────────────────────────────────────────────────
    butter:              { inc: ['H+C SANDWICH', 'BEEF SANDWICH', 'MUSHROOM', 'TUNA SANDWICH', 'TIGER STYLE'] },
    olive_oil:           { inc: ['CAPONATA', 'SALAMI PANINI', 'AUTOGRILL', 'MUSHROOM'] },
    salt:                { inc: ['H+C SANDWICH', 'BEEF SANDWICH', 'TUNA', 'CAPONATA', 'MUSHROOM', 'AUTOGRILL', 'CHICKEN SCHNITTA'] },
    pepper:              { inc: ['H+C SANDWICH', 'BEEF SANDWICH', 'MUSHROOM', 'CROISSANT', 'CHICKEN SCHNITTA'] },
    eggs:                { inc: ['BANANA BREAD', 'CHICKEN SCHNITTA'] },
    // ── Packaging ─────────────────────────────────────────────────────────────
    napkins:             { inc: ['H+C SANDWICH', 'BEEF SANDWICH', 'TUNA SANDWICH', 'CAPONATA', 'MUSHROOM', 'AUTOGRILL', 'CHICKEN SCHNITTA', 'BANANA BREAD', 'CROISSANT'] },
    tray:                { inc: ['BANANA BREAD'] },
    // ── Pantry ────────────────────────────────────────────────────────────────
    plain_flour:         { inc: ['BANANA BREAD', 'CHICKEN SCHNITTA'] },
    sr_flour:            { inc: ['BANANA BREAD'] },
    caster_sugar:        { inc: ['BANANA BREAD'] },
    brown_sugar:         { inc: ['BANANA BREAD'] },
    bicarb_soda:         { inc: ['BANANA BREAD'] },
    cinnamon:            { inc: ['BANANA BREAD'] },
    vegetable_oil:       { inc: ['BANANA BREAD'] },
    breadcrumbs:         { inc: ['CHICKEN SCHNITTA'] },
    honey:               { inc: ['CHICKEN SCHNITTA', 'MATCHA'] },
    fryer_oil:           { inc: ['CHICKEN SCHNITTA', 'SCHNITTA', 'PARMA'] },
  };
  const rule = MAP[ingredientKey];
  if (!rule) return false;
  const included = rule.inc.some(p => n.includes(p));
  if (!included) return false;
  return !(rule.exc || []).some(p => n.includes(p));
}

// Visual styling per drift severity. Used by the chip on each ingredient card.
const DRIFT_STYLES: Record<DriftSeverity, { bg: string; fg: string }> = {
  yellow: { bg: 'var(--tint-warning)', fg: 'var(--color-ink-label)' },
  amber:  { bg: 'var(--color-brand-peach-soft)', fg: 'var(--color-ink-label)' },
  red:    { bg: 'var(--tint-danger)', fg: 'var(--color-danger-deep)' },
};

function DriftChip({ drift }: { drift: DriftWarning }) {
  const s = DRIFT_STYLES[drift.severity];
  const label = drift.neverSeen
    ? 'never seen'
    : `stale ${drift.daysStale}d`;
  const title = drift.neverSeen
    ? `${drift.sheet ? drift.sheet + ' ' : ''}${drift.cell} [${drift.label}] — never updated by scanner. Likely manual-entry only or supplier renamed the SKU.`
    : `${drift.sheet ? drift.sheet + ' ' : ''}${drift.cell} [${drift.label}] — ${drift.daysStale}d since last invoice (expected within ${drift.refreshDays}d). Supplier may have renamed the SKU.`;
  return (
    <span
      title={title}
      className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full shrink-0 leading-none whitespace-nowrap"
      style={{ background: s.bg, color: s.fg, fontVariantNumeric: 'tabular-nums' }}
    >
      <TriangleAlert size={11} strokeWidth={2.5} aria-hidden style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />{label}
    </span>
  );
}

// ── Unmapped-SKU tile (Supplier Prices card) ─────────────────────────────────
// One collapsible tile per supplier, listing invoice lines the scanner couldn't
// map to a tracked ingredient cell. Collapsed by default to keep the widget tidy;
// the count sits on the header so you can see how many are waiting without opening.
// NEW SKU tiles + the Supplier Prices search bar share one row height.
const SKU_ROW_H = 40;

function UnmappedSkuTile({ supplier, skus, onAddSku }: { supplier: string; skus: UnmappedSku[]; onAddSku: (sku: UnmappedSku) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-2xl overflow-hidden"
      style={{ ...glassTileStyle, ...glassSelectedStyle }}>
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center gap-2 px-3 select-none" style={{ height: `${SKU_ROW_H}px` }}>
        <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full shrink-0" style={{ background: 'var(--color-brand-peach-soft)', color: 'var(--color-ink-label)' }}>
          new sku
        </span>
        <span className="text-xs font-bold flex-1 min-w-0 truncate text-left" style={{ color: 'var(--color-ink-label)', textTransform: 'uppercase', fontFamily: 'var(--font-display)' }}>
          {supplier}
        </span>
        <span className="text-xs font-black shrink-0" style={{ color: 'var(--color-ink-label)', fontVariantNumeric: 'tabular-nums' }}>{skus.length}</span>
        <span className="text-[10px] shrink-0" style={{ color: 'var(--color-ink-label)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>▾</span>
      </button>
      {open && (
        <div className="px-2 pb-2 space-y-1.5">
          {skus.map(sku => (
            <div key={sku.sig} className="rounded-xl px-2.5 py-2 flex items-center gap-2"
              style={{ background: 'var(--surface-inset)', border: '1px solid var(--line-light)' }}>
              <span className="text-xs flex-1 min-w-0 truncate" style={{ color: 'var(--color-ink-label)', textTransform: 'uppercase' }}
                title={`${sku.supplier}: ${sku.description} — $${sku.price} (not mapped to any ingredient cell)`}>
                {sku.description}
              </span>
              <span className="text-xs font-bold shrink-0" style={{ color: 'var(--color-ink-label)', fontVariantNumeric: 'tabular-nums' }}>${sku.price.toFixed(2)}</span>
              <button
                onClick={() => onAddSku(sku)}
                className="text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-lg shrink-0 transition-colors"
                style={{ background: 'var(--color-brand-peach-soft)', color: 'var(--color-ink-label)', border: '1px solid var(--line-neutral)' }}
                title={`Add "${sku.description}" as a tracked ingredient`}
              >+ ADD</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Invoice changed? (Supplier Prices card) ─────────────────────────────────
// A supplier changed its invoice layout, file name or email subject and the scanner
// stopped reading it — prices for that supplier go stale until the parser is updated.
const LAYOUT_KIND_LABEL: Record<LayoutWarning['kind'], string> = {
  unreadable: 'Invoice unreadable', fewer: 'Invoice part-read', skippedFile: 'File skipped', skippedEmail: 'Email skipped',
};
function LayoutWarningTile({ w }: { w: LayoutWarning }) {
  const [open, setOpen] = useState(false);
  const since = new Date(w.since).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  return (
    <div className="rounded-2xl overflow-hidden" style={{ ...glassDangerStyle }}>
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center gap-2 px-3 select-none text-left" style={{ minHeight: `${SKU_ROW_H}px` }}>
        <FileWarning size={14} strokeWidth={2.5} aria-hidden className="shrink-0" style={{ color: 'var(--color-danger-deep)' }} />
        <span className="text-[10px] font-bold uppercase tracking-wide shrink-0" style={{ color: 'var(--color-danger-deep)' }}>
          {LAYOUT_KIND_LABEL[w.kind]}
        </span>
        <span className="text-xs font-bold flex-1 min-w-0 truncate" style={{ color: 'var(--color-danger-deep)', textTransform: 'uppercase', fontFamily: 'var(--font-display)' }}>
          {w.supplier}
        </span>
        <span className="text-[10px] shrink-0" style={{ color: 'var(--color-danger-deep)' }}>since {since}</span>
        <span className="text-[10px] shrink-0" style={{ color: 'var(--color-danger-deep)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>▾</span>
      </button>
      {open && (
        <div className="px-3 pb-2.5 space-y-1">
          <p className="text-xs leading-snug" style={{ color: 'var(--color-danger-deep)' }}>
            {w.detail} Prices from {w.supplier} won&apos;t update until the scanner is fixed.
          </p>
          {w.files.map(file => (
            <p key={file} className="text-[11px] truncate rounded-lg px-2 py-1" title={file}
              style={{ background: 'var(--surface-inset)', color: 'var(--color-ink-label)' }}>{file}</p>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Pack-size change banner (Supplier Prices card) ───────────────────────────
// Rendered when the invoice scanner detects a supplier changed units-per-carton.
// The headline case: carton price drops but pack shrinks more — unit cost rises
// while the invoice looks cheaper. Cleared via clearPackChange() in Apps Script
// or auto-expires after 30 days.
function PackChangeBanner({ packChanges, unmappedSkus, layoutWarnings, onAddSku }: { packChanges: PackChange[]; unmappedSkus: UnmappedSku[]; layoutWarnings: LayoutWarning[]; onAddSku: (sku: UnmappedSku) => void }) {
  if (packChanges.length === 0 && unmappedSkus.length === 0 && layoutWarnings.length === 0) return null;
  return (
    <div className="mb-2 space-y-2 shrink-0">
      {layoutWarnings.map(w => <LayoutWarningTile key={w.supplier + w.kind} w={w} />)}
      {packChanges.map(pc => {
        const up = (pc.unitCostPct ?? 0) > 0;
        return (
          <div key={pc.cell + pc.date} className="rounded-2xl px-3 py-2.5"
            style={{ ...glassDangerStyle }}>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--color-danger-deep)', fontFamily: 'var(--font-display)' }}>
                <TriangleAlert size={13} strokeWidth={2.5} aria-hidden style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />Pack size changed
              </span>
              {pc.unitCostPct !== null && (
                <span className="text-xs font-black ml-auto shrink-0" style={{ color: up ? 'var(--color-danger)' : 'var(--color-success)', fontVariantNumeric: 'tabular-nums' }}>
                  unit cost {up ? '+' : ''}{pc.unitCostPct.toFixed(1)}%
                </span>
              )}
            </div>
            <p className="text-xs leading-snug" style={{ color: 'var(--color-danger-deep)' }}>
              {pc.label}: /{pc.oldPack} → /{pc.newPack} per carton (${pc.cartonPrice.toFixed(2)}).
              {pc.oldUnitCost !== null && (
                <> True unit cost ${pc.oldUnitCost.toFixed(3)} → ${pc.newUnitCost.toFixed(3)}.</>
              )}
              {' '}Sheet price normalised to per-1000 — recipes stay correct.
            </p>
          </div>
        );
      })}
      {(() => {
        // Group unmapped SKUs by supplier, render one collapsible tile each,
        // sorted alphabetically by supplier name.
        const groups = new Map<string, UnmappedSku[]>();
        unmappedSkus.forEach(s => {
          const g = groups.get(s.supplier) ?? [];
          g.push(s);
          groups.set(s.supplier, g);
        });
        return [...groups.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([supplier, skus]) => (
            <UnmappedSkuTile key={supplier} supplier={supplier} skus={skus} onAddSku={onAddSku} />
          ));
      })()}
    </div>
  );
}

function IngredientChangeCard({ ing }: { ing: IngredientChange }) {
  const [open, setOpen] = useState(false);
  const hasPriceDelta = ing.delta !== undefined;
  const isUp = hasPriceDelta && ing.delta! > 0;
  const deltaCol = isUp ? 'var(--color-danger)' : 'var(--color-success)';

  return (
    <div className="rounded-2xl px-3 py-2.5 mb-2 shrink-0 cursor-pointer select-none"
      onClick={() => setOpen(o => !o)}
      style={{ ...glassTileStyle }}>

      {/* Header row */}
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <p className="text-sm font-normal text-gray-800 leading-snug flex-1 min-w-0 truncate"
          style={{ fontFamily: 'var(--font-display)', textTransform: 'uppercase' }}>
          {ing.name}
        </p>
        {ing.drift && <DriftChip drift={ing.drift} />}
        {hasPriceDelta ? (
          <span className="text-base font-black shrink-0 leading-none" style={{ color: deltaCol, fontVariantNumeric: 'tabular-nums' }}>
            {isUp ? '+' : ''}{ing.pct!.toFixed(1)}%
          </span>
        ) : (
          <span className="text-sm font-black shrink-0 leading-none" style={{ color: 'var(--color-ink-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {ing.affectedProducts.length}
          </span>
        )}
      </div>

      {/* Supplier + price row */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-gray-400" style={{ fontVariantNumeric: 'tabular-nums', textTransform: 'uppercase' }}>
          {ing.supplier}
        </span>
        <div className="flex-1 h-1 rounded-full overflow-hidden" style={{ background: 'var(--tint-neutral)' }}>
          {hasPriceDelta ? (
            <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.abs(ing.pct!))}%`, background: deltaCol, transition: 'width 0.6s ease' }} />
          ) : (
            <div className="h-full rounded-full" style={{ width: `${Math.min(100, ing.affectedProducts.length * 10)}%`, background: 'var(--tint-neutral-strong)', transition: 'width 0.6s ease' }} />
          )}
        </div>
        <span className="text-xs text-gray-400" style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {hasPriceDelta
            ? `$${ing.oldPrice!.toFixed(2)} → $${ing.currentPrice.toFixed(2)}`
            : `$${ing.currentPrice.toFixed(2)} / ${ing.unit.toUpperCase()}`}
        </span>
      </div>

      {/* Affected products — expanded */}
      {open && ing.affectedProducts.length > 0 && (
        <div className="mt-2 pt-2 space-y-1.5" style={{ borderTop: '1px solid var(--line-neutral)' }}>
          {ing.affectedProducts.map((p, i) => {
            const hasShift = Math.abs(p.dp) >= 0.15;
            const col = hasShift ? (p.dp < 0 ? 'var(--color-danger)' : 'var(--color-success)') : 'var(--color-ink-muted)';
            return (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className="text-gray-500 flex-1 min-w-0 truncate" style={{ textTransform: 'uppercase' }}>
                  {p.name}
                  {p.via && (
                    <span className="inline-block ml-1.5 px-1.5 py-0.5 rounded-md align-middle"
                      style={{ fontSize: '9px', fontWeight: 700, letterSpacing: '0.04em', background: 'var(--tint-warning)', color: 'var(--color-warning)', textTransform: 'uppercase' }}
                    >via {p.via}</span>
                  )}
                </span>
                <span style={{ color: col, fontVariantNumeric: 'tabular-nums', fontWeight: 600, whiteSpace: 'nowrap' }}>
                  {hasShift
                    ? `${p.oldPct.toFixed(1)}%→${p.newPct.toFixed(1)}%`
                    : `${p.newPct.toFixed(1)}%`}
                </span>
              </div>
            );
          })}
          <p className="text-xs text-right" style={{ color: 'var(--color-ink-muted)' }}>▲ COLLAPSE</p>
        </div>
      )}

      {!open && ing.affectedProducts.length > 0 && (
        <p className="text-xs text-right mt-0.5" style={{ color: 'var(--color-ink-muted)' }}>▼ {ing.affectedProducts.length} AFFECTED</p>
      )}
    </div>
  );
}

function ChangeCard({ c }: { c: MarginChange }) {
  const [open, setOpen] = useState(false);
  const isNeg = c.dp < 0;
  const arrowCol = isNeg ? 'var(--color-danger)' : 'var(--color-success)';
  const newMc = bandColor(c.newPct, DEFAULT_BANDS);
  const oldBar = Math.min(100, Math.max(0, c.oldPct));
  const newBar = Math.min(100, Math.max(0, c.newPct));
  return (
    <div
      className="rounded-2xl px-3 py-2.5 mb-2 shrink-0 cursor-pointer select-none"
      onClick={() => setOpen(o => !o)}
      style={{
        ...glassTileStyle,
        background: isNeg ? 'var(--tint-danger)' : 'var(--tint-success)',
        border: `1px solid ${isNeg ? 'var(--line-danger)' : 'var(--line-success)'}`,
        transition: 'box-shadow 0.15s',
      }}
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <p className="text-sm font-normal text-gray-800 leading-snug flex-1 min-w-0 truncate uppercase"
          style={{ fontFamily: 'var(--font-display)' }}>
          {c.name}
        </p>
        <span className="text-base font-black shrink-0 leading-none" style={{ color: arrowCol, fontVariantNumeric: 'tabular-nums' }}>
          {c.dp > 0 ? '+' : ''}{c.dp.toFixed(1)}pp
        </span>
      </div>
      {/* Margin transition row */}
      <div className="flex items-center gap-2 mb-1.5">
        <span className="text-xs shrink-0" style={{ color: 'var(--color-ink-muted)', fontVariantNumeric: 'tabular-nums' }}>
          {c.oldPct.toFixed(1)}%
          <span className="mx-1 text-gray-300">→</span>
          <span style={{ color: newMc, fontWeight: 700 }}>{c.newPct.toFixed(1)}%</span>
        </span>
        {/* Dual bar: ghost = old, solid = new */}
        <div className="flex-1 h-1.5 rounded-full overflow-hidden relative" style={{ background: 'var(--tint-neutral)' }}>
          <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${oldBar}%`, background: 'var(--tint-neutral-strong)' }} />
          <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${newBar}%`, background: newMc, opacity: 0.75, transition: 'width 0.5s ease' }} />
        </div>
      </div>
      {/* Expanded detail */}
      {open && (
        <div className="mt-1.5 pt-2 flex flex-col gap-1.5" style={{ borderTop: `1px solid ${isNeg ? 'var(--tint-danger)' : 'var(--tint-success)'}` }}>
          <div className="flex justify-between text-xs">
            <span className="text-gray-400">Sell price</span>
            <span className="font-semibold text-gray-700" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {c.sellPrice !== null ? `$${c.sellPrice.toFixed(2)}` : '—'}
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-400">Margin shift</span>
            <span className="font-semibold" style={{ color: arrowCol, fontVariantNumeric: 'tabular-nums' }}>
              {c.oldPct.toFixed(1)}% → {c.newPct.toFixed(1)}%
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-400">Cost impact</span>
            <span className="font-semibold" style={{ color: arrowCol, fontVariantNumeric: 'tabular-nums' }}>
              {c.dc < 0 ? '+' : '−'}${Math.abs(c.dc).toFixed(3)} per serve
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-400">Compared to</span>
            <span className="text-gray-500">{c.daysAgo <= 0 ? 'earlier today' : `${c.daysAgo}d ago`}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// Per-supplier icon. Matched case-insensitively by substring so name variants
// (e.g. "Redi Milk" / "RediMilk") resolve. Falls back to a box.

const SUPPLIER_ICONS: { match: string; icon: LucideIcon | 'logo' }[] = [
  { match: '5ways', icon: Ham },
  { match: 'candied', icon: Cookie },
  { match: 'dench', icon: Wheat },
  { match: "g'day tiger", icon: 'logo' },
  { match: 'gday tiger', icon: 'logo' },
  { match: 'matsu', icon: Leaf },
  { match: 'mörk', icon: Dice4 },
  { match: 'mork', icon: Dice4 },
  { match: 'noisette', icon: Croissant },
  { match: 'pfd', icon: Drumstick },
  { match: 'planetware', icon: CupSoda },
  { match: 'product distribution', icon: Carrot },
  { match: 'redi milk', icon: Milk },
  { match: 'redimilk', icon: Milk },
  { match: 'sciclunas', icon: LeafyGreen },
  { match: 'seven seeds', icon: Coffee },
  { match: 'trio', icon: Package },
  { match: 'uncle', icon: Beef },
  { match: 'woolworths', icon: ShoppingBag },
];
function SupplierIcon({ name, size = 16 }: { name: string; size?: number }) {
  const n = (name || '').toLowerCase();
  const icon = SUPPLIER_ICONS.find(s => n.includes(s.match))?.icon ?? Package;
  if (icon === 'logo') return <TigerLogo size={size + 2} />;
  const Icon = icon;
  return <Icon size={size} strokeWidth={2} aria-hidden style={{ display: 'block', color: 'var(--color-ink-label)' }} />;
}

// Brand mark in place of the 🐯 emoji — the same /logo.png the header uses.
function TigerLogo({ size = 18 }: { size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/logo.png" alt="" aria-hidden style={{ width: size, height: size, objectFit: 'contain', display: 'block', flexShrink: 0 }} />;
}

// Margin colour bands — all GP is ex-GST (sell ÷ 1.1) from 6 Nov 2026.
// Coffee: red <65, green 75+. Food (made in house): red <55, green 65+.
// Bought-in sweets (Candied, Little Bertha, Dench): red <45, green 55+.
type MarginBands = { red: number; green: number };
const COFFEE_BANDS: MarginBands = { red: 65, green: 75 };
const FOOD_BANDS: MarginBands = { red: 55, green: 65 };
const SWEETS_BANDS: MarginBands = { red: 45, green: 55 };
const DEFAULT_BANDS: MarginBands = FOOD_BANDS;
// Costings → OTHER: bought-in items, costed on the OTHER tab (OtherCostings.gs), one band each.
// Retail beans run thinner than café items; drinks sit with sweets; merch in between.
const OTHER_GROUPS = [
  { cat: 'Sweets',      label: 'SWEETS',      bands: SWEETS_BANDS },
  { cat: 'Cold Drinks', label: 'COLD DRINKS', bands: { red: 45, green: 55 } },
  { cat: 'Merchandise', label: 'MERCH',       bands: { red: 40, green: 50 } },
  { cat: 'Beans',       label: 'BEANS',       bands: { red: 25, green: 35 } },
] as const;
type OtherCat = typeof OTHER_GROUPS[number]['cat'];
const isOtherCat = (c: string): c is OtherCat => OTHER_GROUPS.some(g => g.cat === c);
const bandsFor = (category: string): MarginBands =>
  category === 'Coffee' ? COFFEE_BANDS : OTHER_GROUPS.find(g => g.cat === category)?.bands ?? FOOD_BANDS;
const bandColor = (m: number, b: MarginBands) => m >= b.green ? 'var(--color-success)' : m >= b.red ? 'var(--color-warning)' : 'var(--color-danger)';

function ProductItem({ p, review, weeklyQty, feePct, simulate, override, onOverride, bands = DEFAULT_BANDS }: { p: CostingProduct; review?: MarginReviewItem; weeklyQty?: number; feePct?: number; simulate?: boolean; override?: number; onOverride?: (price: number) => void; bands?: MarginBands }) {
  // Cost is fixed; recover it from the live figures (margin = (sell − cost)/sell).
  const cost = (p.sellPrice !== null && p.margin !== null) ? p.sellPrice * (1 - p.margin / 100) : null;
  const simPrice = override ?? p.sellPrice ?? 0;
  const edited   = !!simulate && override !== undefined && p.sellPrice !== null && Math.abs(simPrice - p.sellPrice) > 0.001;
  const simMargin = (simulate && cost !== null && simPrice > 0) ? (simPrice - cost) / simPrice * 100 : (p.margin ?? 0);
  const shown    = simulate ? simMargin : (p.margin ?? 0);
  const dMargin  = simMargin - (p.margin ?? 0);

  const mc = bandColor(shown, bands);
  const bar = Math.min(100, Math.max(0, shown));
  const netMargin = feePct !== undefined ? shown - feePct : null;
  const netColor  = netMargin !== null ? bandColor(netMargin, bands) : mc;

  // Change in weekly takings at the simulated price (7-day Square volume, GST-inc).
  const weeklyDelta = (edited && weeklyQty !== undefined && p.sellPrice !== null) ? (simPrice - p.sellPrice) * weeklyQty : null;
  // Typed price: keep a draft while focused so "8." etc. can be typed freely.
  const [priceDraft, setPriceDraft] = useState<string | null>(null);
  const commitPrice = (raw: string) => {
    const v = parseFloat(raw.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(v) && v > 0) onOverride?.(Math.round(v * 100) / 100);
  };
  // Slider on the margin bar: drag to a target margin → price = cost ÷ (1 − m),
  // snapped to the nearest 50c (menu prices move in 50c steps — finer was too fiddly).
  const PRICE_STEP = 0.5;
  const snapPrice = (v: number) => Math.max(PRICE_STEP, Math.round(v / PRICE_STEP) * PRICE_STEP);
  const fromMargin = (m: number) => {
    if (cost === null || m >= 100) return;
    const next = snapPrice(cost / (1 - m / 100));
    if (Math.abs(next - simPrice) > 0.001) onOverride?.(next);
  };

  // "was X%" — prior gross GP before the last supplier cost/price change moved it.
  // Only on the real (non-simulated) view; hidden once GP is back to unchanged.
  const curGross    = p.margin ?? 0;
  const showPrevGp  = !simulate && p.prevMargin != null && Math.abs(p.prevMargin - curGross) >= 0.05;
  const gpFell      = p.prevMargin != null && curGross < p.prevMargin;
  const prevGpTitle = p.prevMargin != null
    ? `Gross margin was ${p.prevMargin.toFixed(1)}% before the last cost/price change`
      + (p.marginChangedAt ? ` (${new Date(p.marginChangedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })})` : '')
    : '';
  const prevGpTag = showPrevGp ? (
    <span className="text-[10px] leading-none whitespace-nowrap" title={prevGpTitle}
      style={{ color: gpFell ? 'var(--color-danger)' : 'var(--color-success)', fontVariantNumeric: 'tabular-nums' }}>
      {gpFell ? '▾' : '▴'} was {p.prevMargin!.toFixed(1)}%
    </span>
  ) : null;

  return (
    <div className="rounded-2xl px-3 py-2 mb-2 shrink-0" style={{ ...glassTileStyle, minHeight: `${COSTING_TILE_H}px` }}>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <p className="text-sm font-normal text-gray-800 leading-snug flex-1 min-w-0 truncate"
          style={{ fontFamily: 'var(--font-display)', textTransform: 'uppercase' }}>
          {p.name.toUpperCase()}
        </p>
        <div className="flex items-center gap-1.5 shrink-0">
          {edited && (
            <span className="text-xs font-black leading-none" style={{ color: dMargin >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontVariantNumeric: 'tabular-nums' }}
              title={`Margin change vs current ${(p.margin ?? 0).toFixed(1)}%`}>
              {dMargin >= 0 ? '▲' : '▼'}{Math.abs(dMargin).toFixed(1)}
            </span>
          )}
          {netMargin !== null ? (
            // Single row (gross · NET net) so the tile matches the 62px Daily To Do tiles.
            <div className="flex items-center gap-1.5">
              <span className="flex items-center gap-1 text-xs text-gray-400 leading-none" style={{ fontVariantNumeric: 'tabular-nums' }}
                title="Gross margin (before card fees)">
                {prevGpTag}
                {shown.toFixed(1)}%
              </span>
              <span style={{ fontSize: '8px', color: 'var(--color-ink-muted)', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', lineHeight: 1 }}>net</span>
              <span className="text-base font-black leading-none" style={{ color: netColor, fontVariantNumeric: 'tabular-nums' }}
                title="Net margin after Square card processing fees">
                {netMargin.toFixed(1)}%
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              {prevGpTag}
              <span className="text-base font-black leading-none" style={{ color: mc, fontVariantNumeric: 'tabular-nums' }}>
                {shown.toFixed(1)}%
              </span>
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        {p.sellPrice !== null && (() => {
          // Same size/font/box in both modes so nothing shifts when Simulate is
          // toggled — only a dotted underline appears to show it's editable.
          const priceCls = 'text-sm leading-5 h-5 p-0 m-0 bg-transparent border-0 shrink-0 focus:outline-none';
          const priceStyle: React.CSSProperties = {
            width: '3.75em', fontFamily: 'var(--font-display)', fontVariantNumeric: 'tabular-nums',
            color: edited ? 'var(--color-ink)' : 'var(--color-ink-muted)',
          };
          return simulate ? (
            <input
              type="text" inputMode="decimal" aria-label={`Simulated price for ${p.name}`}
              value={priceDraft ?? `$${simPrice.toFixed(2)}`}
              onFocus={e => { setPriceDraft(`$${simPrice.toFixed(2)}`); e.currentTarget.select(); }}
              onChange={e => { setPriceDraft(e.target.value); commitPrice(e.target.value); }}
              onBlur={() => setPriceDraft(null)}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              className={priceCls}
              style={{ ...priceStyle, textDecoration: 'underline dotted', textUnderlineOffset: '3px' }}
            />
          ) : (
            <span className={priceCls} style={priceStyle}>${p.sellPrice.toFixed(2)}</span>
          );
        })()}
        <div className="flex-1 relative h-5 flex items-center">
          <div className="w-full h-1 rounded-full overflow-hidden" style={{ background: 'var(--tint-neutral)' }}>
            <div className="h-full rounded-full" style={{ width: `${bar}%`, background: mc, transition: simulate ? 'none' : 'width 0.3s ease' }} />
          </div>
          {simulate && cost !== null && (
            <input type="range" min={0} max={95} step={0.5} value={Math.min(95, Math.max(0, shown))}
              onChange={e => fromMargin(parseFloat(e.target.value))}
              aria-label={`Drag to set price for ${p.name} (50c steps)`}
              className="margin-slider absolute inset-0 w-full h-5 m-0 cursor-pointer" />
          )}
        </div>
        {weeklyDelta !== null ? (
          <span className="text-xs font-black shrink-0" style={{ color: weeklyDelta >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontVariantNumeric: 'tabular-nums' }}
            title="Approx change in weekly takings at this price (× 7-day Square volume, GST-inc)">
            {weeklyDelta >= 0 ? '+' : '−'}${Math.abs(weeklyDelta).toFixed(0)}/wk
          </span>
        ) : (
          <>
            {weeklyQty !== undefined && (
              <span className="text-xs text-gray-400 shrink-0" style={{ fontVariantNumeric: 'tabular-nums' }}
                title={`Sold ${weeklyQty} in the last 7 days (Square)`}>
                {weeklyQty}/wk
              </span>
            )}
            {review && !simulate && (
              <span className="text-xs font-black shrink-0" style={{ color: 'var(--color-danger)', fontVariantNumeric: 'tabular-nums' }}
                title={`Earning ~$${Math.round(review.shortfall)}/wk less than at the ${bands.green}% target margin`}>
                −${Math.round(review.shortfall)}/wk
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// Height of a costing product tile (py-2 + 20px name/margin row + 20px price/bar row).
// Matches the 62px Daily To Do tiles. The summary tile, search, Simulate and the
// category tabs share it so the widget reads as one grid.
const COSTING_TILE_H = 62;

// Product search for the Coffee / Food costings widgets — a tile-height glass
// tile that sits on one row with the Simulate tile. Uppercase to match tiles.
function ProductSearch({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative flex-1 basis-0 min-w-0">
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value.toUpperCase())}
        placeholder={(placeholder || 'Search').toUpperCase()}
        autoCapitalize="characters"
        className="w-full rounded-2xl pl-3 pr-9 text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)]"
        style={{ ...glassTileStyle, height: `${COSTING_TILE_H}px`, fontFamily: 'var(--font-display)', textTransform: 'uppercase', letterSpacing: '0.02em' }}
      />
      {value && (
        <button onClick={() => onChange('')} aria-label="Clear search"
          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
          style={{ fontSize: '13px', lineHeight: 1 }}><X size={16} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
      )}
    </div>
  );
}

function ProductColumn({ items, height = 272, fill, reviews, sales, feePct, header, search, bands }: { items: CostingProduct[]; height?: number; fill?: boolean; reviews?: Map<string, MarginReviewItem>; sales?: Map<string, number>; feePct?: number; header?: React.ReactNode; search?: { value: string; onChange: (v: string) => void; placeholder?: string }; bands?: MarginBands }) {
  // Non-destructive price simulator: nothing here writes to Square or the sheet —
  // it just recomputes margins in the browser against hypothetical prices.
  const [simulate, setSimulate] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const hasOverrides = Object.keys(overrides).length > 0;

  const newMarginOf = (p: CostingProduct) => {
    const key  = p.name.toUpperCase().trim();
    const cost = (p.sellPrice !== null && p.margin !== null) ? p.sellPrice * (1 - p.margin / 100) : null;
    const price = overrides[key] ?? p.sellPrice ?? 0;
    return (cost !== null && price > 0) ? (price - cost) / price * 100 : (p.margin ?? 0);
  };
  const curAvg = items.length ? items.reduce((s, p) => s + (p.margin ?? 0), 0) / items.length : null;
  const simAvg = items.length ? items.reduce((s, p) => s + newMarginOf(p), 0) / items.length : null;

  const list = items.map(p => {
    const key = p.name.toUpperCase().trim();
    return <ProductItem key={p.id} p={p} review={reviews?.get(key)} weeklyQty={sales?.get(key)} feePct={feePct} bands={bands}
      simulate={simulate} override={overrides[key]} onOverride={(price) => setOverrides(o => ({ ...o, [key]: price }))} />;
  });

  // Simulate tile — same width as search. Once on, the category average
  // (current → simulated) sits beside the label, with a reset icon.
  const simButton = (
    <div className="flex-1 basis-0 min-w-0 rounded-2xl flex items-center gap-2 px-3"
      // Selected state mirrors a selected day in The Week Ahead (peach wash + peach border).
      style={{ ...glassTileStyle, height: `${COSTING_TILE_H}px`, ...(simulate ? glassSelectedStyle : {}) }}>
      <button onClick={() => setSimulate(s => !s)}
        className="text-sm font-semibold shrink-0 h-full inline-flex items-center gap-2"
        style={{ color: 'var(--color-ink-label)', fontFamily: 'var(--font-display)', letterSpacing: '0.04em' }}
        title="Preview margins at hypothetical prices — nothing is saved">
        {simulate
          ? <Check size={16} strokeWidth={2.5} aria-hidden style={{ display: 'block', flexShrink: 0 }} />
          : <SlidersHorizontal size={16} strokeWidth={2.25} aria-hidden style={{ display: 'block', flexShrink: 0 }} />}
        {simulate ? 'SIMULATING' : 'SIMULATE'}
      </button>
      {simulate && curAvg !== null && simAvg !== null && (
        <span className="text-xs text-gray-500 min-w-0 truncate" style={{ fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--font-display)' }} title="Category average margin (current → simulated)">
          AVG <span className="font-bold text-gray-700">{curAvg.toFixed(1)}%</span>
          {hasOverrides && (<><span className="text-gray-300"> → </span><span className="font-bold" style={{ color: simAvg >= curAvg ? 'var(--color-success)' : 'var(--color-danger)' }}>{simAvg.toFixed(1)}%</span></>)}
        </span>
      )}
      {simulate && hasOverrides && (
        <button onClick={() => setOverrides({})} aria-label="Reset simulated prices" title="Reset simulated prices"
          className="ml-auto shrink-0 w-7 h-7 rounded-lg flex items-center justify-center"
          style={{ background: 'var(--tint-neutral)', color: 'var(--color-ink-label)' }}>
          <RotateCcw size={14} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} />
        </button>
      )}
    </div>
  );

  const controls = (
    <>
      {header}
      <div className="flex items-stretch gap-2 mb-2">
        {search ? <ProductSearch {...search} /> : <div className="flex-1 basis-0" />}
        {simButton}
      </div>
    </>
  );

  const empty = <p className="text-xs text-gray-400 uppercase">No matches</p>;

  return (
    <div className="flex-1 min-w-0">
      {fill ? (
        // In the bottom sheet the sheet itself scrolls, so render the list inline.
        // Header + search/simulate stick to the top and stay visible on "No matches".
        <div className="pr-1">
          <div style={{ position: 'sticky', top: 0, zIndex: 10, background: 'var(--sheet-fill)', paddingTop: '6px' }}>{controls}</div>
          {items.length === 0 ? empty : list}
        </div>
      ) : (
        <div>
          {controls}
          {items.length === 0 ? empty : (
            <div className="relative" style={{ height: `${height}px` }}>
              <div className="absolute inset-0 pointer-events-none z-10" style={{ maskImage: FADE_MASK, WebkitMaskImage: FADE_MASK, background: 'transparent' }} />
              <div className="no-scrollbar h-full overflow-y-scroll pr-1" style={{ paddingTop: '10px', paddingBottom: '10px' }}>{list}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MarginBadges({ items, atRisk, atRiskPct, uncosted, week, paymentFees, bands = DEFAULT_BANDS }: { items: CostingProduct[]; atRisk?: number; atRiskPct?: number; uncosted?: number; week?: string; paymentFees?: PaymentFeesData | null; bands?: MarginBands }) {
  const avg    = items.length > 0 ? items.reduce((s, p) => s + p.margin!, 0) / items.length : null;
  // Prefer the live rolling rate once enough days have backfilled; otherwise
  // fall back to the static constant (see MERCHANT_FEE_PCT comment for source).
  const liveFee = paymentFees && paymentFees.feePct !== null && paymentFees.daysCovered >= PAYMENT_FEES_MIN_DAYS
    ? paymentFees.feePct : null;
  const feePct  = liveFee ?? MERCHANT_FEE_PCT;
  const net     = avg !== null ? avg - feePct : null;
  const red    = items.filter(p => p.margin! < bands.red).length;
  const yellow = items.filter(p => p.margin! >= bands.red && p.margin! < bands.green).length;
  const green  = items.filter(p => p.margin! >= bands.green).length;
  const netColor = net !== null ? bandColor(net, bands) : 'var(--color-ink-label)';
  return (
    <div className="rounded-2xl px-3 py-2.5 mb-2 shrink-0 flex items-center gap-2 flex-wrap" style={{ ...glassTileStyle, minHeight: `${COSTING_TILE_H}px` }}>
      {avg !== null && (
        <span className="flex items-center gap-1.5 text-xs">
          <span className="text-gray-500">AVG <span className="font-bold text-gray-700">{avg.toFixed(1)}%</span></span>
          {net !== null && (
            <>
              <span className="text-gray-300" aria-hidden>→</span>
              <span className="font-bold" style={{ color: netColor, fontVariantNumeric: 'tabular-nums' }}
                title={liveFee !== null
                  ? `Net of ${feePct.toFixed(2)}% blended Square processing fee (rolling ${paymentFees!.daysCovered}-day Square fees ÷ revenue, updated ${paymentFees!.updated ? new Date(paymentFees!.updated).toLocaleDateString('en-AU') : '—'})`
                  : `Net of ~${feePct}% blended Square processing fee (static estimate — live tracker still backfilling)`}>
                {net.toFixed(1)}%
              </span>
              <span className="text-gray-400" style={{ fontVariantNumeric: 'tabular-nums' }}>(after {feePct.toFixed(2)}% card)</span>
            </>
          )}
        </span>
      )}
      {[
        { count: red,    label: `under ${bands.red}%`,           dot: 'var(--color-danger)' },
        { count: yellow, label: `${bands.red}–${bands.green}%`, dot: 'var(--color-warning)' },
        { count: green,  label: `over ${bands.green}%`,          dot: 'var(--color-success)' },
      ].map(({ count, label, dot }) => (
        // Same filled-dot marker as the Weekly Flash scorecard.
        <span key={label} className="inline-flex items-center gap-1.5 text-xs" title={`${count} products ${label}`}>
          <Circle size={10} strokeWidth={2.5} aria-hidden fill={dot} style={{ display: 'block', flexShrink: 0, color: dot }} />
          <span className="font-bold text-gray-700" style={{ fontVariantNumeric: 'tabular-nums' }}>{count}</span>
          <span className="text-gray-400" style={{ fontSize: '9px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>{label}</span>
        </span>
      ))}
      {atRisk !== undefined && atRisk > 0 && (
        <span className="text-xs font-bold px-2 py-0.5 rounded-lg uppercase"
          style={{ background: 'var(--tint-danger)', border: '1px solid var(--line-danger)', color: 'var(--color-danger-deep)', fontVariantNumeric: 'tabular-nums' }}
          title={`Weekly profit below the ${bands.green}% target margin, summed across every under-target product in this category${week ? ` — sales week ${week}` : ''}`}>
          ~${Math.round(atRisk)}/wk at risk{atRiskPct !== undefined && atRiskPct > 0 ? ` · ${atRiskPct.toFixed(1)}% of sales` : ''}
        </span>
      )}
      <span className="ml-auto text-xs text-gray-400 uppercase">{items.length} products</span>
    </div>
  );
}

function CostingsCard({ costings, ingredientPrices, priceDrift, marginReview, paymentFees, recipeMap, onIngredientsChanged, onChangedCount, open, onCollapse, focus, supplierTop, supplierTab = 'prices', supplierInvoices }: { costings: CostingProduct[]; ingredientPrices: IngredientPricesData | null; priceDrift: PriceDriftData | null; marginReview: MarginReviewData | null; paymentFees: PaymentFeesData | null; recipeMap: RecipeMapData | null; onIngredientsChanged?: () => void; onChangedCount?: (n: number) => void; open: { costings: boolean; supplier: boolean }; onCollapse: (key: 'costings' | 'supplier') => void; focus?: { name: string; nonce: number } | null;
  // Suppliers widget: tab bar + Invoices tab content, supplied by the dashboard.
  supplierTop?: React.ReactNode; supplierTab?: 'prices' | 'invoices'; supplierInvoices?: React.ReactNode }) {
  // Made-in-house components (sub-recipes like Fennel Slaw, Pickled Onions) are
  // tracked in the Supplier Prices widget, NOT as sellable products. Exclude any
  // costing row whose Notes flag it as a component so it never renders as a tile.
  const isComponent = (p: CostingProduct) => /made in house|component of/i.test(p.notes || '');
  const withMargin  = costings.filter(p => p.margin !== null && !isComponent(p));
  const coffeeItems = [...withMargin].filter(p => p.category === 'Coffee').sort((a, b) => a.margin! - b.margin!);
  const foodItems   = [...withMargin].filter(p => p.category !== 'Coffee' && !isOtherCat(p.category)).sort((a, b) => a.margin! - b.margin!);
  const otherItems  = [...withMargin].filter(p => isOtherCat(p.category));
  // OTHER products with no cost entered yet (no margin) — listed under the badges so they're not invisible.
  const otherUncosted = costings.filter(p => p.margin === null && isOtherCat(p.category) && !isComponent(p));

  // Margin review lookup (Notion names match costing names — both come from
  // the same DB). Rendered inline on each product tile as qty/wk + −$/wk.
  const reviewItems  = marginReview?.items ?? [];
  const reviewMap    = new Map<string, MarginReviewItem>(reviewItems.map(i => [i.name.toUpperCase().trim(), i]));
  const salesMap     = new Map<string, number>((marginReview?.sales ?? []).map(s => [s.name.toUpperCase().trim(), s.weeklyQty]));
  // At-risk $ = category-complete total from the payload (summed over ALL
  // underperformers before the display cap). Fall back to summing the visible
  // items only for older payloads that predate coffee/foodShortfall — those
  // under-report because the list is capped (see MarginReview.js).
  const coffeeAtRisk = marginReview?.coffeeShortfall
    ?? reviewItems.filter(i => i.category === 'Coffee').reduce((s, i) => s + i.shortfall, 0);
  const foodAtRisk   = marginReview?.foodShortfall
    ?? reviewItems.filter(i => i.category !== 'Coffee' && !isOtherCat(i.category)).reduce((s, i) => s + i.shortfall, 0);
  const coffeeAtRiskPct  = marginReview?.coffeeShortfallPct;
  const foodAtRiskPct    = marginReview?.foodShortfallPct;
  const coffeeUncosted   = marginReview?.unmatchedCoffeeCount ?? 0;
  const reviewWeek   = marginReview?.weekStart && marginReview?.weekEnd
    ? `${marginReview.weekStart.slice(5)} – ${marginReview.weekEnd.slice(5)}` : undefined;

  const [firstLoad, setFirstLoad] = useState(false);
  const [ingredientChanges, setIngredientChanges] = useState<IngredientChange[]>([]);

  useEffect(() => {
    if (withMargin.length === 0) return;
    const todayStr = new Date().toISOString().slice(0, 10);
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 7);

    // ── Product margin history (for ingredient impact mapping) ────────────────
    let hist: SnapEntry[] = [];
    try { hist = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch { /* ignore */ }
    const prev = hist.filter(e => e.date !== todayStr && new Date(e.date) >= cutoff).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
    // This derivation reads localStorage (client-only), so it must run in an
    // effect rather than during SSR render — storing the result in state here
    // is intentional and not a cascading-render bug.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFirstLoad(!prev && hist.length === 0);
    const detectedChanges: MarginChange[] = [];
    if (prev) {
      const daysAgo = Math.round((new Date(todayStr).getTime() - new Date(prev.date).getTime()) / 86400000);
      withMargin.forEach(item => {
        const old = prev.d[item.name];
        if (!old) return;
        const dp = item.margin! - old.p;
        if (Math.abs(dp) < 0.15) return;
        const dc = item.sellPrice ? item.sellPrice * (1 - item.margin! / 100) - item.sellPrice * (1 - old.p / 100) : 0;
        detectedChanges.push({ name: item.name, category: item.category, oldPct: old.p, newPct: item.margin!, dp, dc, sellPrice: item.sellPrice, daysAgo });
      });
    }
    const snap: SnapEntry = { date: todayStr, d: {} };
    withMargin.forEach(item => { snap.d[item.name] = { p: item.margin!, s: item.sellPrice ?? 0 }; });
    const updated = [...hist.filter(e => e.date !== todayStr), snap].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
    try { localStorage.setItem(HIST_KEY, JSON.stringify(updated)); } catch { /* ignore */ }

    // ── Ingredient price history ──────────────────────────────────────────────
    const ings = ingredientPrices?.ingredients ?? [];
    if (ings.length > 0) {
      let ingHist: IngSnap[] = [];
      try { ingHist = JSON.parse(localStorage.getItem(ING_HIST_KEY) || '[]'); } catch { /* ignore */ }
      const ingPrev = ingHist.filter(e => e.date !== todayStr && new Date(e.date) >= cutoff).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;

      // Build a fast lookup of which product names contain which ingredient,
      // using recipe_map if it's loaded (correct attribution via made-in-house
      // mixes), falling back to the legacy hardcoded productMatchesIngredient
      // rules for any ingredient key recipe_map doesn't cover.
      const recipeIngToProducts: Record<string, Set<string>> = {};
      const recipeProductDirect: Record<string, Set<string>> = {};
      if (recipeMap) {
        for (const [ingKey, names] of Object.entries(recipeMap.ingredient_to_products || {})) {
          recipeIngToProducts[ingKey] = new Set((names || []).map(n => n.toUpperCase()));
        }
        for (const [pName, prod] of Object.entries(recipeMap.products || {})) {
          recipeProductDirect[pName.toUpperCase()] = new Set((prod.direct || []));
        }
      }
      const subRecipes = recipeMap?.sub_recipes || {};
      const resolveVia = (ingKey: string, productNameUpper: string): string | undefined => {
        const direct = recipeProductDirect[productNameUpper];
        if (!direct) return undefined;
        if (direct.has(ingKey)) return undefined; // direct ingredient — no via
        for (const k of direct) {
          if ((subRecipes[k] || []).indexOf(ingKey) !== -1) return k.replace(/_/g, ' ');
        }
        return undefined;
      };
      const productHasIngredient = (productName: string, ingKey: string): { match: boolean; via?: string } => {
        const upper = productName.toUpperCase();
        // Prefer recipe_map if we have an entry for this ingredient
        if (recipeMap && recipeIngToProducts[ingKey]) {
          if (recipeIngToProducts[ingKey].has(upper)) {
            return { match: true, via: resolveVia(ingKey, upper) };
          }
          return { match: false };
        }
        // Fallback: legacy hardcoded rule map (for any ingredient recipe_map
        // doesn't yet know about, e.g. drift-only keys without recipes)
        return { match: productMatchesIngredient(productName, ingKey) };
      };

      const ingResults: IngredientChange[] = ings.map(ing => {
        const affected = withMargin
          .map(c => {
            const r = productHasIngredient(c.name, ing.key);
            if (!r.match) return null;
            const detected = detectedChanges.find(d => d.name === c.name);
            const base: MarginChange = detected
              ? { ...detected }
              : { name: c.name, category: c.category, oldPct: c.margin!, newPct: c.margin!, dp: 0, dc: 0, sellPrice: c.sellPrice, daysAgo: 0 };
            if (r.via) base.via = r.via;
            return base;
          })
          .filter((x): x is MarginChange => x !== null);
        const result: IngredientChange = { key: ing.key, name: ing.name, unit: ing.unit, supplier: ing.supplier, currentPrice: ing.price, affectedProducts: affected };
        if (ingPrev?.d[ing.key] !== undefined) {
          const oldPrice = ingPrev.d[ing.key];
          if (Math.abs(ing.price - oldPrice) > 0.005) {
            result.oldPrice = oldPrice;
            result.delta = ing.price - oldPrice;
            result.pct = ((ing.price - oldPrice) / oldPrice) * 100;
            result.daysAgo = Math.round((new Date(todayStr).getTime() - new Date(ingPrev.date).getTime()) / 86400000);
          }
        }
        return result;
      })
      // Show ALL ingredients (previously filtered to delta || affected > 0,
      // which hid newly-added ingredient keys whose recipes haven't been wired
      // yet — F.Bomb, Matcha, Sipper Lids, Pinenuts etc. get 0 affected by
      // default until referenced). They still need to render so drift chips
      // can attach and Jonathan can see them.
      .sort((a, b) => {
        if ((a.delta !== undefined) !== (b.delta !== undefined)) return a.delta !== undefined ? -1 : 1;
        return b.affectedProducts.length - a.affectedProducts.length;
      });

      // ── Attach drift warnings ───────────────────────────────────────────────
      // Multiple sheet cells can map to the same ingredient key (e.g. B5 + B8
      // → coffee_beans). Pick the worst severity, or the largest daysStale if
      // severities tie. Cells whose ingredientKey is null get no badge.
      const driftWarnings = priceDrift?.warnings ?? [];
      if (driftWarnings.length > 0) {
        const severityRank: Record<DriftSeverity, number> = { red: 3, amber: 2, yellow: 1 };
        const byKey = new Map<string, DriftWarning>();
        for (const w of driftWarnings) {
          if (!w.ingredientKey) continue;
          const existing = byKey.get(w.ingredientKey);
          if (
            !existing ||
            severityRank[w.severity] > severityRank[existing.severity] ||
            (severityRank[w.severity] === severityRank[existing.severity] &&
              (w.daysStale ?? Infinity) > (existing.daysStale ?? -Infinity))
          ) {
            byKey.set(w.ingredientKey, w);
          }
        }
        ingResults.forEach(r => {
          const d = byKey.get(r.key);
          if (d) r.drift = d;
        });
      }

      setIngredientChanges(ingResults);

      const ingSnap: IngSnap = { date: todayStr, d: {} };
      ings.forEach(ing => { ingSnap.d[ing.key] = ing.price; });
      const updatedIng = [...ingHist.filter(e => e.date !== todayStr), ingSnap].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
      try { localStorage.setItem(ING_HIST_KEY, JSON.stringify(updatedIng)); } catch { /* ignore */ }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [withMargin.length, ingredientPrices, priceDrift, recipeMap]);

  const changedCount = ingredientChanges.filter(i => i.delta !== undefined).length;
  // Report the 7-day shifted-price count up to Home for the Supplier Prices launcher badge.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { onChangedCount?.(changedCount); }, [changedCount]);

  // Per-widget product search (Coffee / Food). Filters the visible list only;
  // the summary badges keep showing the full-category figures.
  const [coffeeQuery, setCoffeeQuery] = useState('');
  const [foodQuery, setFoodQuery] = useState('');
  const [otherQuery, setOtherQuery] = useState('');
  const [costingCat, setCostingCat] = useState<'coffee' | 'food' | 'other'>('coffee');
  const [otherGroup, setOtherGroup] = useState<OtherCat>('Sweets');
  // Deep-link from a "Review pricing" to-do: switch to the item's category tab and
  // filter that tab's list down to it. Adjust-state-on-prop-change pattern (no effect).
  const [focusNonce, setFocusNonce] = useState<number | null>(null);
  if (focus && focus.nonce !== focusNonce) {
    setFocusNonce(focus.nonce);
    const fp = costings.find(p => p.name === focus.name);
    if (fp) {
      const cat = fp.category === 'Coffee' ? 'coffee' : isOtherCat(fp.category) ? 'other' : 'food';
      setCostingCat(cat);
      if (isOtherCat(fp.category)) setOtherGroup(fp.category);
      (cat === 'coffee' ? setCoffeeQuery : cat === 'other' ? setOtherQuery : setFoodQuery)(fp.name);
    }
  }
  const matchName = (p: CostingProduct, q: string) => p.name.toLowerCase().includes(q.trim().toLowerCase());
  const coffeeShown = coffeeQuery.trim() ? coffeeItems.filter(p => matchName(p, coffeeQuery)) : coffeeItems;
  const foodShown   = foodQuery.trim()   ? foodItems.filter(p => matchName(p, foodQuery))     : foodItems;
  const group       = OTHER_GROUPS.find(g => g.cat === otherGroup)!;
  const groupItems  = otherItems.filter(p => p.category === otherGroup).sort((a, b) => a.margin! - b.margin!);
  const groupShown  = otherQuery.trim() ? groupItems.filter(p => matchName(p, otherQuery)) : groupItems;
  const groupUncosted = otherUncosted.filter(p => p.category === otherGroup);

  // Supplier Prices: search + group-by-supplier
  const [priceQuery, setPriceQuery] = useState('');
  const supplierGroups = useMemo(() => {
    const q = priceQuery.trim().toLowerCase();
    const filtered = q
      ? ingredientChanges.filter(i =>
          i.name.toLowerCase().includes(q) || (i.supplier || '').toLowerCase().includes(q))
      : ingredientChanges;
    const map = new Map<string, IngredientChange[]>();
    filtered.forEach(i => {
      const s = (i.supplier || 'Other').trim() || 'Other';
      if (!map.has(s)) map.set(s, []);
      map.get(s)!.push(i);
    });
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([supplier, items]) => ({ supplier, items }));
  }, [ingredientChanges, priceQuery]);
  const filteredCount = supplierGroups.reduce((n, g) => n + g.items.length, 0);

  const [addIngredientOpen, setAddIngredientOpen] = useState(false);
  const [addPrefill, setAddPrefill] = useState<{ query?: string; supplier?: string; price?: number; sig?: string; code?: string; date?: string } | undefined>(undefined);
  // Open the Add-Ingredient modal pre-filled from a "NEW SKU" invoice line.
  const handleAddSku = (sku: UnmappedSku) => {
    setAddPrefill({ query: sku.description, supplier: sku.supplier, price: sku.price, sig: sku.sig, code: sku.code, date: sku.date });
    setAddIngredientOpen(true);
  };

  // Collapsible supplier tiles (Shopping List pattern). Searching auto-expands.
  const isSearching = priceQuery.trim().length > 0;
  const [openSuppliers, setOpenSuppliers] = useState<Set<string>>(new Set());
  const toggleSupplier = (s: string) => setOpenSuppliers(prev => {
    const next = new Set(prev);
    if (next.has(s)) next.delete(s); else next.add(s);
    return next;
  });

  // Same fee logic as MarginBadges — prefer live rolling rate, fall back to static.
  const liveFeeCard = paymentFees && paymentFees.feePct !== null && paymentFees.daysCovered >= PAYMENT_FEES_MIN_DAYS
    ? paymentFees.feePct : null;
  const feePct = liveFeeCard ?? MERCHANT_FEE_PCT;

  // Category switcher — tile-height buttons; the selected one uses the same
  // peach wash + peach border as the Simulate tile when it's on.
  const categoryTabs = (
    <div className="flex items-stretch gap-2 mb-2" role="tablist" aria-label="Costings category">
      {([
        { key: 'coffee', label: 'COFFEE', count: coffeeItems.length },
        { key: 'food',   label: 'FOOD',   count: foodItems.length },
        { key: 'other',  label: 'OTHER',  count: otherItems.length },
      ] as const).map(({ key, label, count }) => {
        const selected = costingCat === key;
        return (
          <button key={key} role="tab" aria-selected={selected} onClick={() => setCostingCat(key)}
            className="flex-1 basis-0 min-w-0 rounded-2xl flex items-center justify-center gap-2 px-2 text-sm font-semibold"
            style={{ ...glassTileStyle, height: `${COSTING_TILE_H}px`, color: 'var(--color-ink-label)', fontFamily: 'var(--font-display)', letterSpacing: '0.04em',
              ...(selected ? glassSelectedStyle : {}) }}>
            <WidgetIcon name={key} chip={28} glyph={17} />
            <span className="truncate">{label}</span>
            <span className="text-xs text-gray-400" style={{ fontVariantNumeric: 'tabular-nums' }}>{count}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      {/* ── Costings — Coffee / Food / Sweets in one card. All three columns stay
          mounted so each keeps its own search + Simulate state when switching. ── */}
      <div style={{ display: open.costings ? 'block' : 'none' }}>
        <Card bare icon={<WidgetIcon name="costings" chip={28} glyph={17} />} title="Costings" onCollapse={() => onCollapse('costings')}>
          <div style={{ display: costingCat === 'coffee' ? 'block' : 'none' }}>
            <ProductColumn items={coffeeShown} fill reviews={reviewMap} sales={salesMap} feePct={feePct} bands={COFFEE_BANDS}
              header={<>{categoryTabs}<MarginBadges items={coffeeItems} atRisk={coffeeAtRisk} atRiskPct={coffeeAtRiskPct} week={reviewWeek} paymentFees={paymentFees} bands={COFFEE_BANDS} /></>}
              search={{ value: coffeeQuery, onChange: setCoffeeQuery, placeholder: 'SEARCH COFFEE PRODUCTS' }} />
          </div>
          <div style={{ display: costingCat === 'food' ? 'block' : 'none' }}>
            <ProductColumn items={foodShown} fill reviews={reviewMap} sales={salesMap} feePct={feePct} bands={FOOD_BANDS}
              header={<>{categoryTabs}<MarginBadges items={foodItems} atRisk={foodAtRisk} atRiskPct={foodAtRiskPct} week={reviewWeek} paymentFees={paymentFees} bands={FOOD_BANDS} /></>}
              search={{ value: foodQuery, onChange: setFoodQuery, placeholder: 'SEARCH FOOD PRODUCTS' }} />
          </div>
          {/* Other — bought-in sweets, cold drinks, merch, beans. GP ex-GST, each group its own bands. */}
          <div style={{ display: costingCat === 'other' ? 'block' : 'none' }}>
            <ProductColumn items={groupShown} fill reviews={reviewMap} sales={salesMap} feePct={feePct} bands={group.bands}
              header={<>
                {categoryTabs}
                <div className="flex gap-1.5 mb-2 flex-wrap" role="tablist" aria-label="Other group">
                  {OTHER_GROUPS.map(g => {
                    const on = g.cat === otherGroup;
                    const n = otherItems.filter(p => p.category === g.cat).length;
                    return (
                      <button key={g.cat} role="tab" aria-selected={on} onClick={() => setOtherGroup(g.cat)}
                        className="rounded-xl px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
                        style={{ ...glassTileStyle, ...(on ? glassSelectedStyle : {}), color: 'var(--color-ink-label)' }}>
                        {g.label}
                        <span style={{ color: 'var(--color-ink-muted)', fontVariantNumeric: 'tabular-nums' }}>{n}</span>
                      </button>
                    );
                  })}
                </div>
                <MarginBadges items={groupItems} week={reviewWeek} paymentFees={paymentFees} bands={group.bands} />
                {groupUncosted.length > 0 && (
                  <p className="text-[11px] mb-2 px-1 leading-snug" style={{ color: 'var(--color-ink-muted)' }}
                    title="Enter PACK PRICE and PORTIONS on the OTHER tab of the Food Costings sheet">
                    Needs a cost: {groupUncosted.map(p => p.name).join(', ')}
                  </p>
                )}
              </>}
              search={{ value: otherQuery, onChange: setOtherQuery, placeholder: `SEARCH ${group.label}` }} />
          </div>
        </Card>
      </div>

      {addIngredientOpen && (
        <AddIngredientModal
          open
          prefill={addPrefill}
          ingredients={ingredientPrices?.ingredients ?? []}
          onClose={() => { setAddIngredientOpen(false); setAddPrefill(undefined); }}
          onSuccess={() => onIngredientsChanged?.()}
        />
      )}

      {/* ── Ingredient Prices — always in DOM ── */}
      <div style={{ display: open.supplier ? 'block' : 'none' }}>
        <Card bare icon={<WidgetIcon name="supplier" chip={28} glyph={17} />} title="Suppliers"
          onCollapse={() => onCollapse('supplier')}>
          {supplierTop}
          {supplierInvoices && <div style={{ display: supplierTab === 'invoices' ? 'block' : 'none' }}>{supplierInvoices}</div>}
          <div style={{ display: supplierTab === 'invoices' ? 'none' : 'block' }}>
          <PackChangeBanner packChanges={priceDrift?.packChanges ?? []} unmappedSkus={priceDrift?.unmappedSkus ?? []} layoutWarnings={priceDrift?.layoutWarnings ?? []} onAddSku={handleAddSku} />
          {firstLoad ? (
            <p className="text-xs text-gray-400 uppercase">Baseline saved — ingredient changes appear from tomorrow.</p>
          ) : ingredientChanges.length === 0 ? (
            <p className="text-xs text-gray-400 uppercase">No ingredient data yet — sync will populate this shortly.</p>
          ) : (
            <>
              <div className="flex items-center gap-2 mb-2 shrink-0">
                {changedCount > 0 && (
                  <span className="text-xs font-bold px-1.5 py-0.5 rounded-full shrink-0 uppercase" style={{ background: 'var(--color-brand-peach-soft)', color: 'var(--color-ink-label)' }}>
                    {changedCount} price {changedCount === 1 ? 'change' : 'changes'}
                  </span>
                )}
                <input
                  value={priceQuery}
                  onChange={e => setPriceQuery(e.target.value)}
                  placeholder="SEARCH INGREDIENT OR SUPPLIER"
                  className="flex-1 min-w-0 text-xs px-3 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all"
                  style={{ height: `${SKU_ROW_H}px`, background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }}
                />
                <span className="text-xs text-gray-400 whitespace-nowrap shrink-0 uppercase">
                  {priceQuery.trim() ? `${filteredCount} of ${ingredientChanges.length}` : `${ingredientChanges.length} tracked`}
                </span>
              </div>
              <div className="flex-1 min-h-0 relative">
                <div className="absolute inset-0 pointer-events-none z-10" style={{ maskImage: FADE_MASK, WebkitMaskImage: FADE_MASK, background: 'transparent' }} />
                <div className="no-scrollbar h-full overflow-y-scroll pr-1" style={{ paddingTop: '10px', paddingBottom: '10px' }}>
                  {filteredCount === 0 ? (
                    <p className="text-xs text-gray-400 uppercase">No matches for &ldquo;{priceQuery.trim()}&rdquo;.</p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 content-start">
                      {supplierGroups.map(group => {
                        const changeCount = group.items.filter(i => i.delta !== undefined).length;
                        const open = isSearching || openSuppliers.has(group.supplier);
                        const tileStyle = { minHeight: '62px', ...glassTileStyle };
                        return (
                          <div key={group.supplier} className={open ? 'md:col-span-2' : ''}>
                            <div onClick={() => toggleSupplier(group.supplier)} role="button" className="rounded-2xl cursor-pointer flex items-center gap-3 px-3 py-2.5" style={tileStyle}>
                              <SupplierIcon name={group.supplier} />
                              <span className="flex-1 min-w-0 text-sm font-normal uppercase truncate text-gray-800" style={{ fontFamily: 'var(--font-display)' }}>{group.supplier}</span>
                              {changeCount > 0 && (
                                <span className="flex items-center justify-center rounded-full font-bold" style={{ minWidth: '22px', height: '22px', padding: '0 6px', background: 'var(--color-brand-peach)', color: 'var(--color-ink-strong)', fontSize: '11px', flexShrink: 0 }}>{changeCount}</span>
                              )}
                              <span className="text-xs text-gray-400" style={{ flexShrink: 0 }}>{group.items.length}</span>
                              <span className="text-gray-400" style={{ fontSize: '10px', width: '10px', flexShrink: 0 }}>{open ? '▼' : '▶'}</span>
                            </div>
                            {open && (
                              <div className="mt-2 pl-3" style={{ borderLeft: '2px solid var(--color-brand-peach)' }}>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4">
                                  {group.items.map(ing => <IngredientChangeCard key={ing.key} ing={ing} />)}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
          </div>
        </Card>
      </div>
    </>
  );
}

const getNextDateStr = (dateStr: string): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const next = new Date(y, m - 1, d + 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
};

// "Today" in Melbourne, computed identically to the server (/api/dashboard):
// Melbourne offset (DST-aware), then YYYY-MM-DD from UTC components. Matching the server exactly
// is what stops the day-rollover check from ever false-triggering a reload.
const melbourneToday = (): string => {
  const d = melbNowDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

// 🚀 TIGER OS Update widget — current version + "What's New" (from git commits)
// on top, then a manual to-do list (tasks + subtasks) that mirrors the Projects
// widget: swipe a task to delete, tap to expand its subtasks, hand any task or
// subtask to Claude with the 🤖 button.
function UpdateWidget({ tasks, onAddTask, onAddSubtask, onToggleSubtask, onToggleDone, onDeleteTask, onDelegate }: {
  tasks: BacklogTask[];
  onAddTask: (name: string) => void;
  onAddSubtask: (taskId: string, text: string) => void;
  onToggleSubtask: (taskId: string, blockId: string, checked: boolean) => void;
  onToggleDone: (taskId: string, done: boolean) => void;
  onDeleteTask: (taskId: string) => void;
  onDelegate: (taskName: string, subtaskText?: string) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [addingTask, setAddingTask] = useState(false);
  const [newTaskText, setNewTaskText] = useState('');
  const [addingSubFor, setAddingSubFor] = useState<string | null>(null);
  const [newSubText, setNewSubText] = useState('');
  const [showAllLog, setShowAllLog] = useState(false);
  const [showVer, setShowVer] = useState(false); // version details hidden until the version badge is tapped

  const toggleExpand = (id: string) => setExpanded(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const submitTask = () => { if (newTaskText.trim()) { onAddTask(newTaskText.trim().toUpperCase()); setNewTaskText(''); setAddingTask(false); } };
  const submitSub = (taskId: string) => { if (newSubText.trim()) { onAddSubtask(taskId, newSubText.trim().toUpperCase()); setNewSubText(''); setAddingSubFor(null); } };

  const openCount = tasks.filter(t => !t.done).length;
  const builtDate = UPDATED ? new Date(UPDATED + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const visibleLog = showAllLog ? COMMITS : COMMITS.slice(0, 5);

  return (
    <div>
      {/* ── Version + What's New (details revealed by tapping the version) ── */}
      <div className="rounded-2xl p-3 mb-4" style={{ ...TILE_STYLE }}>
        <div className="flex items-center gap-2">
          <TigerLogo size={18} />
          <span className="text-xs font-bold tracking-widest uppercase" style={{ fontFamily: 'var(--font-display)', color: 'var(--color-ink-label)' }}>TIGER OS</span>
          <button onClick={() => setShowVer(v => !v)} className="ml-auto tabular-nums" style={btnChip(showVer)} title="Tap for what's new">
            {VERSION}
            <span style={{ fontSize: '8px', opacity: 0.7 }}>{showVer ? '▲' : '▼'}</span>
          </button>
        </div>
        {showVer && (
          <>
            {builtDate && <p className="text-[10px] text-gray-400 uppercase tracking-widest mt-1.5">Updated {builtDate}</p>}
            <div className="mt-2.5 pt-2.5 space-y-1.5" style={{ borderTop: '1px solid var(--line-neutral)' }}>
              <p className="text-[10px] font-bold tracking-widest uppercase text-gray-400">What&rsquo;s New</p>
              {visibleLog.map(c => (
                <div key={c.hash} className="flex gap-2 text-xs leading-snug">
                  <span className="tabular-nums text-gray-300 shrink-0" style={{ width: '38px' }}>{c.date.slice(5)}</span>
                  <span className="text-gray-600 flex-1 min-w-0">{c.subject}</span>
                </div>
              ))}
              {COMMITS.length > 5 && (
                <button onClick={() => setShowAllLog(v => !v)} className="mt-1" style={BTN}>
                  {showAllLog ? '▲ Less' : `▼ ${COMMITS.length - 5} more`}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* ── Manual to-do list ── */}
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[10px] font-bold tracking-widest uppercase text-gray-400">To Do</span>
        <span className="text-xs text-gray-400">{openCount} open</span>
        <button onClick={() => { setAddingTask(true); setNewTaskText(''); }} className="ml-auto" style={BTN}>+ TASK</button>
      </div>

      {addingTask && (
        <div className="flex gap-2 mb-2">
          <input value={newTaskText} onChange={e => setNewTaskText(e.target.value.toUpperCase())} autoFocus
            onKeyDown={e => { if (e.key === 'Enter') submitTask(); if (e.key === 'Escape') { setAddingTask(false); setNewTaskText(''); } }}
            placeholder="NEW TASK" className="flex-1 min-w-0 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all" style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
          <button onClick={submitTask} disabled={!newTaskText.trim()} className="disabled:opacity-40" style={BTN_PRIMARY}>Add</button>
          <button onClick={() => { setAddingTask(false); setNewTaskText(''); }} className="text-gray-400 hover:text-gray-600 transition-colors text-lg leading-none shrink-0">&times;</button>
        </div>
      )}

      <div className="space-y-2">
        {tasks.length === 0 ? <p className="text-sm text-gray-400 uppercase">No tasks yet — add one above.</p> : (
          tasks.map(task => {
            const isOpen = expanded.has(task.id);
            const subDone = task.subtasks.filter(s => s.checked).length;
            return (
              <div key={task.id} className="space-y-2">
                <SwipeToDelete onDelete={() => onDeleteTask(task.id)} onClick={() => toggleExpand(task.id)}>
                  <div className="px-4 flex items-center gap-2.5 cursor-pointer" style={{ minHeight: '62px' }}>
                    <div onClick={e => { e.stopPropagation(); onToggleDone(task.id, !task.done); }} className="shrink-0 w-4 h-4 rounded flex items-center justify-center cursor-pointer" style={{ background: task.done ? 'var(--color-brand-peach)' : 'var(--surface-inset)', border: task.done ? '1.5px solid var(--color-brand-peach)' : '1.5px solid var(--tint-neutral-strong)' }}>
                      {task.done && <svg width="10" height="8" viewBox="0 0 10 8" fill="none"><path d="M1 4L3.5 6.5L9 1" stroke="var(--color-ink-strong)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                    </div>
                    <span className={`flex-1 min-w-0 text-sm font-semibold transition-colors uppercase ${task.done ? 'line-through text-gray-400' : 'text-gray-900'}`}>{task.name}</span>
                    {task.subtasks.length > 0 && <span className="text-xs text-gray-400 shrink-0">{subDone}/{task.subtasks.length}</span>}
                    <button onClick={e => { e.stopPropagation(); onDelegate(task.name); }} className="shrink-0 transition-opacity leading-none opacity-50 hover:opacity-100" aria-label="Ask Claude" title="Ask Claude"><ClaudeLogo size={15} /></button>
                    <span className="text-gray-400" style={{ fontSize: '10px', width: '10px', flexShrink: 0 }}>{isOpen ? '▼' : '▶'}</span>
                  </div>
                </SwipeToDelete>
                {isOpen && (
                  <div className="space-y-2">
                    {task.subtasks.map(s => (
                      <CheckItem key={s.id} id={s.id} text={s.text} checked={s.checked} onChange={(id, checked) => onToggleSubtask(task.id, id, checked)} onDelegate={() => onDelegate(task.name, s.text)} />
                    ))}
                    {addingSubFor === task.id ? (
                      <div className="flex gap-2 mt-1">
                        <input value={newSubText} onChange={e => setNewSubText(e.target.value.toUpperCase())} autoFocus
                          onKeyDown={e => { if (e.key === 'Enter') submitSub(task.id); if (e.key === 'Escape') { setAddingSubFor(null); setNewSubText(''); } }}
                          placeholder="NEW SUBTASK" className="flex-1 min-w-0 text-xs px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all" style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
                        <button onClick={() => submitSub(task.id)} disabled={!newSubText.trim()} className="disabled:opacity-40" style={BTN_PRIMARY}>Add</button>
                        <button onClick={() => { setAddingSubFor(null); setNewSubText(''); }} className="text-gray-400 hover:text-gray-600 transition-colors text-lg leading-none shrink-0">&times;</button>
                      </div>
                    ) : (
                      <button onClick={() => { setAddingSubFor(task.id); setNewSubText(''); }} style={BTN}>+ Add subtask</button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default function Home() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [weeklyFlash, setWeeklyFlash] = useState<WeeklyFlashData>(null);
  const [rosterCheck, setRosterCheck] = useState<RosterCheckData>(null);
  const [calendar, setCalendar] = useState<CalendarData>(null);
  const [flashExtras, setFlashExtras] = useState<FlashExtrasData>(null);
  const [weekTasks, setWeekTasks] = useState<Record<string, WeekDay>>({});
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  // Which pinned "ongoing project" rows have their checklist expanded (sibling
  // tiles below, not nested inside the row) — see the Daily To Do render.
  const [expandedPins, setExpandedPins] = useState<Set<string>>(new Set());
  const [supplierShifted, setSupplierShifted] = useState(0);
  const togglePinExpanded = (id: string) => setExpandedPins(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Which of the four launcher widgets are expanded to full cards. Empty = all
  // collapsed to square tiles (resets every load by design).
  const [openWidgets, setOpenWidgets] = useState<Set<string>>(() => new Set());
  const [socialTab, setSocialTab] = useState<'story' | 'google' | 'research' | 'reels'>('story');
  // Suppliers widget tabs (Prices = old Supplier Prices, Invoices = invoice inbox).
  const [supplierTab, setSupplierTab] = useState<'prices' | 'invoices'>('prices');
  const [invoiceChecks, setInvoiceChecks] = useState(0);   // held invoices waiting for approval
  // THE DOCUMENT launcher badge — net $ owed either way (Isola tally).
  const [docBalance, setDocBalance] = useState<number | null>(null);
  // THE DOCUMENT tab + live Clean Transactions count (the widget's own number wins once it has loaded).
  const [docTab, setDocTab] = useState<'document' | 'clean'>('document');
  const [docCleanLive, setDocCleanLive] = useState<number | null>(null);
  // Partner (Isola / Claudio) login — sees only Supplier Prices, Costings, Weekly Flash and
  // The Document, read-only. Set from /api/whoami before the first data load.
  const [isPartner, setIsPartner] = useState(false);
  const partnerRef = useRef(false);
  const shoppingWidgetRef = useRef<HTMLDivElement>(null);
  // Single-open: tapping a tile opens that widget in the bottom sheet and closes
  // any other. Tapping the same tile (or the sheet's close/▲) closes it. The
  // sheet overlays the dashboard, so no scroll juggling is needed.
  const toggleWidget = (key: string) => {
    setOpenWidgets(prev => prev.has(key) ? new Set() : new Set([key]));
  };
  const closeWidgets = () => setOpenWidgets(new Set());
  // "Review pricing" to-do → open Costings focused on that product.
  const [costingFocus, setCostingFocus] = useState<{ name: string; nonce: number } | null>(null);
  const openCostingFor = (name: string) => {
    setCostingFocus({ name, nonce: Date.now() });
    setOpenWidgets(new Set(['costings']));
  };
  // Google reviews awaiting a reply — set by GoogleReviewsCard (always mounted) for the tile badge.
  const [googlePending, setGooglePending] = useState(0);
  // Printers widget — server offline / failed prints, set by PrintersCard (always mounted) for the tile badge.
  const [printerStatus, setPrinterStatus] = useState<{ offline: boolean; failed: number }>({ offline: false, failed: 0 });
  // Tapping the 5am push opens /?open=morning — jump straight to the Morning card.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get('open');
    if (p === 'morning') { window.history.replaceState(null, '', '/'); setTimeout(() => setOpenWidgets(new Set([p])), 0); }
    // Old /invoices page + Suppliers links.
    if (p === 'invoices' || p === 'suppliers') {
      window.history.replaceState(null, '', '/');
      setTimeout(() => { setOpenWidgets(new Set(['supplier'])); if (p === 'invoices') setSupplierTab('invoices'); }, 0);
    }
    // Old Google / Daily Story links land on the matching Socials tab.
    if (p === 'google' || p === 'story' || p === 'socials') {
      window.history.replaceState(null, '', '/');
      setTimeout(() => { setOpenWidgets(new Set(['socials'])); if (p !== 'socials') setSocialTab(p); }, 0);
    }
  }, []);
  // Daily To Do "Clean Transactions" link row — opens THE DOCUMENT on that tab.
  const openCleanTransactions = () => {
    setDocTab('clean');
    setOpenWidgets(prev => prev.has('document') ? new Set() : new Set(['document']));
  };
  // Used by the Daily To Do shopping link row — opens the Shopping sheet.
  const openShoppingWidget = () => {
    setOpenWidgets(prev => prev.has('shopping') ? new Set() : new Set(['shopping']));
  };
  const [tigerTasks, setTigerTasks] = useState<BacklogTask[]>([]);
  const [serverState, setServerState] = useState<Record<string, string[]>>({});
  // Recent local check/uncheck toggles, keyed by `${date}|${blockId}`. Notion has
  // read-after-write latency on the checked-state code block, so the 30s poll can
  // read a stale value and regress a just-ticked task. We hold local intent for a
  // short window and override the fetched state with it so the poll can't clobber.
  const pendingWrites = useRef<Map<string, { checked: boolean; ts: number }>>(new Map());
  const PENDING_TTL = 15000;
  // All checked-state POSTs from this device go through one queue, so a quick
  // run of ticks can't race each other into a lost update on the single Notion
  // state block (the server also verifies + retries for cross-device overlaps).
  const checkedStateQueue = useRef<Promise<unknown>>(Promise.resolve());
  const postCheckedState = (body: { blockId: string; date: string; checked: boolean }) => {
    // A save that fails (network blip, server error) is retried — a silent failure
    // let the next refresh undo the tick ("it unchecked itself").
    const run = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await fetch('/api/checked-state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          if (r.ok) return;
        } catch { /* retry */ }
        await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));
      }
    };
    const p = checkedStateQueue.current.then(run, run);
    checkedStateQueue.current = p;
    return p;
  };

  // Apply still-fresh local toggles on top of a freshly-fetched server state so a
  // stale poll read can't undo a recent check (or re-add a recent uncheck).
  const reconcilePending = (state: Record<string, string[]>): Record<string, string[]> => {
    const now = Date.now();
    const next: Record<string, string[]> = { ...state };
    for (const [key, { checked, ts }] of pendingWrites.current.entries()) {
      if (now - ts > PENDING_TTL) { pendingWrites.current.delete(key); continue; }
      const [date, blockId] = key.split('|');
      const ids = new Set(next[date] || []);
      if (checked) ids.add(blockId); else ids.delete(blockId);
      if (ids.size) next[date] = [...ids]; else delete next[date];
    }
    return next;
  };
  const [delegateToast, setDelegateToast] = useState<string | null>(null);
  const [costings, setCostings] = useState<CostingProduct[]>([]);
  const [ingredientPrices, setIngredientPrices] = useState<IngredientPricesData | null>(null);
  const [recipeMap, setRecipeMap] = useState<RecipeMapData | null>(null);
  const [priceDrift, setPriceDrift] = useState<PriceDriftData | null>(null);
  const [marginReview, setMarginReview] = useState<MarginReviewData | null>(null);
  const [paymentFees, setPaymentFees] = useState<PaymentFeesData | null>(null);
  // Recurring task IDs moved away from today — suppressed in UI until next refresh/session.
  const [movedRecurringIds, setMovedRecurringIds] = useState<Set<string>>(new Set());
  const [taskContext, setTaskContext] = useState<Record<string, string>>({});
  // Manual drag-to-reorder. taskOrder maps date → ordered block-ids (unchecked
  // tasks). orderPending guards a just-dragged date against a stale Notion read
  // overwriting it (same read-after-write gap as checked-state). sortableIdsRef
  // holds the ids currently rendered in the sortable list for drag-end math.
  const [taskOrder, setTaskOrder] = useState<Record<string, string[]>>({});
  const orderPending = useRef<Record<string, number>>({});
  const sortableIdsRef = useRef<string[]>([]);
  // Pinned (📌) tasks reorder among themselves in their own bottom group. Their
  // order is global (pinned tasks persist across days), stored under PINNED_KEY.
  const pinnedIdsRef = useRef<string[]>([]);
  const PINNED_KEY = '_pinned';
  // id → move-to-day metadata for the currently rendered daily tasks, used when a
  // task is dropped onto a Week Ahead day row.
  const taskMetaRef = useRef<Map<string, { text: string; isRecurring?: boolean; category: string; isSticky?: boolean }>>(new Map());
  const ORDER_PENDING_TTL = 15000;
  const dndSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
  );

  const [addingShopping, setAddingShopping] = useState(false);
  const [newShoppingText, setNewShoppingText] = useState('');
  const [newShoppingQty, setNewShoppingQty] = useState(1);
  const [editingQtyId, setEditingQtyId] = useState<string | null>(null);
  const [editingQtyVal, setEditingQtyVal] = useState('1');

  const todayStr = data?.todayStr ?? '';
  const calendarToday = calendar?.events?.filter(e => e.date === todayStr).length ?? 0;
  // Daily To Do tasks that came from a calendar event → shown with the calendar icon.
  // taskId → its calendar event. Those tasks show the calendar icon, "9AM–10AM · PLACE" as the
  // label line, sit at the top of the Daily To Do in time order, and can't be ticked — they
  // cross themselves off half an hour after the event ends (nowMs ticks every minute; the
  // calendar sync also records them as done server-side).
  const calendarColourMap = useMemo(() => calendarColours(calendar?.events || []), [calendar]);
  const calendarTaskEvents = useMemo(() => new Map<string, CalendarEvent>((calendar?.events || []).filter(e => e.taskId).map(e => [e.taskId!, e])), [calendar]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNowMs(Date.now()), 60_000); return () => clearInterval(t); }, []);
  const reloadCalendar = () => { fetch('/api/calendar').then(r => r.json()).then(d => setCalendar(d)).catch(() => {}); };
  // Deleting an event in TigerOS deletes it from Google Calendar too (that day's occurrence);
  // the sync that runs straight after removes its To Do task. Shared iCloud events (Maddi's)
  // can't be deleted from here — removing their task just takes them off the list.
  const deleteCalendarEvent = (e: CalendarEvent) => {
    if (e.id.startsWith('ics:') || e.holiday) return;
    setCalendar(prev => (prev ? { ...prev, events: prev.events.filter(x => !(x.id === e.id && x.date === e.date)) } : prev));
    fetch('/api/calendar/delete-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: e.id, date: e.date }) })
      .catch(() => {})
      .finally(() => { reloadCalendar(); refreshAfterMutation({ dashboard: e.date === todayStr }).catch(() => {}); });
  };

  // Calendar widget: drag an event to another day → move it in Google Calendar (keeps its times).
  const moveCalendarEvent = async (e: CalendarEvent, to: string): Promise<{ ok: boolean; error?: string }> => {
    if (e.id.startsWith('ics:') || e.holiday || e.date === to) return { ok: false };
    setCalendar(prev => (prev ? { ...prev, events: prev.events.map(x => (x.id === e.id && x.date === e.date ? { ...x, date: to } : x)) } : prev));
    const j = await fetch('/api/calendar/move-event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: e.id, date: e.date, to }) })
      .then(r => r.json()).catch(() => ({ ok: false, error: 'Network error' }));
    reloadCalendar();
    if (e.date === todayStr || to === todayStr) refreshAfterMutation({ dashboard: true }).catch(() => {});
    return j;
  };

  const fetchTaskContext = async () => {
    try {
      const d = await fetch('/api/task-context').then(r => r.json());
      setTaskContext(d.context || {});
    } catch {}
  };

  const fetchTaskOrder = async () => {
    try {
      const d = await fetch('/api/task-order').then(r => r.json());
      const incoming: Record<string, string[]> = d.order || {};
      setTaskOrder(prev => {
        const merged = { ...incoming };
        const now = Date.now();
        for (const [date, ts] of Object.entries(orderPending.current)) {
          // A date dragged within the TTL keeps its local order; a stale Notion
          // read can't undo it. Expired entries fall through to the server value.
          if (now - ts < ORDER_PENDING_TTL && prev[date]) merged[date] = prev[date];
          else delete orderPending.current[date];
        }
        return merged;
      });
    } catch {}
  };

  // Apply manual order to a task list: ordered ids first (in saved order), then any
  // task not yet in the order in its original position (stable sort). Checked tasks
  // are handled separately (they sink to the bottom), so this only orders unchecked.
  const applyTaskOrder = <T extends { id: string }>(tasks: T[], date: string): T[] => {
    const order = taskOrder[date];
    if (!order || !order.length) return tasks;
    const pos = new Map(order.map((id, i) => [id, i]));
    return [...tasks].sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity));
  };

  // Drop zones for day rows are registered with ids like "day:2026-06-30". When the
  // pointer is over one, treat it as a move-to-day; otherwise fall back to reorder
  // collision among the sortable tasks.
  const dndCollision: CollisionDetection = (args) => {
    // A day row under the pointer always wins (move-to-day), for any dragged task.
    const dayHit = pointerWithin(args).find(c => String(c.id).startsWith('day:'));
    if (dayHit) return [dayHit];
    // Otherwise keep reorder collisions inside the dragged task's own group, so
    // pinned tasks only reorder among pinned and normal among normal.
    const activeId = String(args.active.id);
    const groupIds = new Set(pinnedIdsRef.current.includes(activeId) ? pinnedIdsRef.current : sortableIdsRef.current);
    return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(c => groupIds.has(String(c.id))) });
  };

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);
    const fromDate = isViewingOtherDay ? selectedDate! : todayStr;

    // Dropped on a Week Ahead day row → move the task to that day.
    if (overId.startsWith('day:')) {
      const targetDate = overId.slice(4);
      if (targetDate === fromDate) return;
      const meta = taskMetaRef.current.get(activeId);
      if (!meta) return;
      handleMoveToDay(activeId, meta.text, targetDate, meta.isRecurring, fromDate, meta.category || undefined, meta.isSticky);
      return;
    }

    // Otherwise reorder within a list. Pinned tasks reorder among pinned (global
    // PINNED_KEY); everything else reorders within the day list (fromDate key).
    // Cross-group drops are ignored so pinned and normal tasks stay separated.
    if (activeId === overId) return;
    const inPinned = pinnedIdsRef.current.includes(activeId);
    const ids = inPinned ? pinnedIdsRef.current : sortableIdsRef.current;
    const key = inPinned ? PINNED_KEY : fromDate;
    const from = ids.indexOf(activeId);
    const to = ids.indexOf(overId);
    if (from === -1 || to === -1) return;
    const next = arrayMove(ids, from, to);
    orderPending.current[key] = Date.now();
    setTaskOrder(prev => ({ ...prev, [key]: next }));
    fetch('/api/task-order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: key, ids: next }) }).catch(() => {});
  };

  const handleContextSave = async (blockId: string, text: string) => {
    setTaskContext(prev => text.trim() ? { ...prev, [blockId]: text.trim() } : Object.fromEntries(Object.entries(prev).filter(([k]) => k !== blockId)));
    await fetch('/api/task-context', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, text }) });
  };

  // Double-tap-to-edit a Daily To Do task's text. Optimistic in the daily / week
  // view; the route preserves recurrence/pin prefixes and mirrors [D]/[MD:n].
  const handleRenameTask = async (blockId: string, text: string, section: 'daily' | 'week', date?: string) => {
    if (!blockId || blockId.startsWith('header-')) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (section === 'daily') {
      setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.map(t => t.id === blockId ? { ...t, text: trimmed } : t) } : prev);
    } else if (section === 'week' && date) {
      setWeekTasks(prev => prev[date] ? { ...prev, [date]: { ...prev[date], tasks: prev[date].tasks.map(t => t.id === blockId ? { ...t, text: trimmed } : t) } } : prev);
    }
    try {
      await fetch('/api/rename-task', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, text: trimmed }) });
    } catch { /* optimistic update already applied */ }
  };

  const fetchServerState = async (): Promise<Record<string, string[]>> => {
    try {
      const d = await fetch('/api/checked-state').then(r => r.json());
      // Override stale Notion reads with still-fresh local toggles (read-after-write gap).
      const state = reconcilePending(d.state || {});
      setServerState(state);
      return state;
    } catch { return {}; }
  };

  // Update Notion's to_do.checked directly so items stay checked between dashboard
  // loads. getShoppingTasks() in /api/dashboard filters !block.to_do?.checked, so
  // a Notion-level check is the only way to prevent reappearance the next day.
  // Local state update is optimistic; Notion call is fire-and-forget.
  const toggleShopping = (blockId: string, checked: boolean) => {
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.map(t => t.id === blockId ? { ...t, checked } : t) } : prev);
    fetch('/api/check-shopping', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, checked }) }).catch(() => {});
  };

  const deleteShopping = (blockId: string) => {
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.filter(t => t.id !== blockId) } : prev);
    fetch('/api/delete-task', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId }) }).catch(() => {});
  };

  const addShopping = async (name: string, qty: number = 1) => {
    const n = name.trim();
    if (!n) return;
    const text = buildShoppingText(n, qty);
    setNewShoppingText('');
    setNewShoppingQty(1);
    setAddingShopping(false);
    try {
      const res = await fetch('/api/add-shopping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      const d = await res.json();
      if (d.blockId) {
        setData(prev => {
          if (!prev) return prev;
          const hasHeader = prev.dailyTasks.some(t2 => t2.isHeader && t2.text.toUpperCase().includes('SHOPPING'));
          const newItem = { id: d.blockId, text, checked: false, isRecurring: false };
          const additions = hasHeader
            ? [newItem]
            : [{ id: 'header-shopping', text: '🛒 SHOPPING LIST', checked: false, isHeader: true }, newItem];
          return { ...prev, dailyTasks: [...prev.dailyTasks, ...additions] };
        });
      }
    } catch { /* ignore */ }
  };

  // Adjust the quantity of an existing shopping item (writes "name ×N" back to Notion).
  const saveShoppingQty = (blockId: string, name: string) => {
    const qty = Math.max(1, parseInt(editingQtyVal, 10) || 1);
    setEditingQtyId(null);
    const newText = buildShoppingText(name, qty);
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.map(t => t.id === blockId ? { ...t, text: newText } : t) } : prev);
    fetch('/api/update-shopping', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, text: newText }) }).catch(() => {});
  };

  const fetchDashboard = async (state: Record<string, string[]>, bustCache = false) => {
    const url = bustCache ? `/api/dashboard?t=${Date.now()}` : '/api/dashboard';
    const res = await fetch(url);
    if (res.status === 401) { window.location.assign('/login'); return; }
    const d = await res.json();
    // reconcilePending again now: ticks made WHILE this request was loading (e.g. right
    // after switching back to the app) aren't in `state` — without this they vanished.
    const freshTasks = applyServerChecked(d.dailyTasks, d.todayStr, reconcilePending(state));
    setData(prev => {
      // Shopping items ticked this session stay ticked even if Notion hasn't caught up yet.
      const shopTicked = new Set(prev?.dailyTasks.filter(t => t.isShopping && t.checked).map(t => t.id) ?? []);
      if (shopTicked.size) for (let i = 0; i < freshTasks.length; i++) if (freshTasks[i].isShopping && shopTicked.has(freshTasks[i].id)) freshTasks[i] = { ...freshTasks[i], checked: true };
      // getShoppingTasks() only returns unchecked items from Notion — re-inject any
      // shopping items that were checked in this session so they stay visible in the
      // widget with strikethrough across soft refreshes (tab focus, mutation refetches).
      const prevChecked = prev?.dailyTasks.filter(t => t.isShopping && t.checked) ?? [];
      if (prevChecked.length === 0) return { ...d, dailyTasks: freshTasks };
      const freshIds = new Set(freshTasks.map(t => t.id));
      const toInject = prevChecked.filter(t => !freshIds.has(t.id));
      if (toInject.length === 0) return { ...d, dailyTasks: freshTasks };
      const headerIdx = freshTasks.findIndex(t => t.isHeader && t.text.toUpperCase().includes('SHOPPING'));
      if (headerIdx === -1) {
        // All items checked → Notion returns 0 unchecked, so the server drops the
        // whole shopping group (header + items). Recreate the header and re-attach
        // the locally-checked items so the list stays visible (struck through)
        // instead of vanishing on the next soft refresh.
        return { ...d, dailyTasks: [...freshTasks, { id: 'header-shopping', text: '🛒 SHOPPING LIST', checked: false, isHeader: true }, ...toInject] };
      }
      return { ...d, dailyTasks: [...freshTasks.slice(0, headerIdx + 1), ...toInject, ...freshTasks.slice(headerIdx + 1)] };
    });
  };

  const fetchWeekTasks = async (state: Record<string, string[]>, bustCache = false) => {
    const url = bustCache ? `/api/week-tasks?t=${Date.now()}` : '/api/week-tasks';
    const d = await fetch(url).then(r => r.json());
    const live = reconcilePending(state); // + ticks made while loading
    const enriched: Record<string, WeekDay> = {};
    for (const [date, day] of Object.entries(d.days as Record<string, WeekDay>)) {
      enriched[date] = { ...day, tasks: applyServerChecked(day.tasks, date, live) };
    }
    setWeekTasks(enriched);
  };

  // After a mutation (add/move/delete), fetch fresh data bypassing the Vercel edge cache
  // and run state + week-tasks concurrently (they're independent).
  const refreshAfterMutation = async (opts: { dashboard?: boolean } = {}) => {
    const [state, weekRaw] = await Promise.all([
      fetchServerState(),
      fetch(`/api/week-tasks?t=${Date.now()}`).then(r => r.json()),
    ]);
    const live = reconcilePending(state); // + ticks made while loading
    const enriched: Record<string, WeekDay> = {};
    for (const [date, day] of Object.entries(weekRaw.days as Record<string, WeekDay>)) {
      enriched[date] = { ...day, tasks: applyServerChecked(day.tasks, date, live) };
    }
    setWeekTasks(enriched);
    if (opts.dashboard) await fetchDashboard(state, true);
    return state;
  };

  // Weekly Flash feeds: a refresh fires ~13 Notion-backed calls at once, so one can
  // come back ready:false from a rate limit. Retry once after a pause, and never let a
  // not-ready response overwrite good data already on screen (was flipping the card
  // to "still landing" on tab refocus).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const loadFlash = (url: string, set: (fn: (prev: any) => any) => void, retried = false) => {
    fetch(url, { cache: 'no-store' }).then(r => r.json()).then(d => {
      if (!d?.ready && !retried) { setTimeout(() => loadFlash(url, set, true), 2500); }
      set(prev => (d?.ready || !prev?.ready) ? d : prev);
    }).catch(() => { if (!retried) setTimeout(() => loadFlash(url, set, true), 2500); });
  };

  // Partner view: header + only the read-only feeds its four widgets need.
  const refreshPartner = async () => {
    const h = await fetch('/api/header').then(r => r.json()).catch(() => ({}));
    setData({ dateStr: h.dateStr || '', weather: h.weather || '', todayStr: melbourneToday(), dailyTasks: [], projects: [], personalTodos: [] });
    fetch('/api/costings').then(r => r.json()).then(d => setCostings(d.products || [])).catch(() => {});
    fetch('/api/ingredient-prices').then(r => r.json()).then(d => setIngredientPrices(d)).catch(() => {});
    fetch('/api/price-drift').then(r => r.json()).then(d => setPriceDrift(d)).catch(() => {});
    fetch('/api/margin-review').then(r => r.json()).then(d => setMarginReview(d)).catch(() => {});
    fetch('/api/payment-fees').then(r => r.json()).then(d => setPaymentFees(d)).catch(() => {});
    fetch('/api/recipe-map').then(r => r.json()).then(d => setRecipeMap(d)).catch(() => {});
    loadFlash('/api/weekly-flash', setWeeklyFlash);
    loadFlash('/api/flash-extras', setFlashExtras);
  };

  // Pull every data source. Reused on first load and on tab refocus.
  const refreshData = async () => {
    if (partnerRef.current) return refreshPartner();
    const state = await fetchServerState();
    await fetchDashboard(state).catch(() => {});
    fetch('/api/roster').then(r => r.json()).then(d => setShifts(d.shifts || [])).catch(() => {});
    fetchWeekTasks(state).catch(() => {});
    fetch('/api/costings').then(r => r.json()).then(d => setCostings(d.products || [])).catch(() => {});
    fetch('/api/ingredient-prices').then(r => r.json()).then(d => setIngredientPrices(d)).catch(() => {});
    fetch('/api/price-drift').then(r => r.json()).then(d => setPriceDrift(d)).catch(() => {});
    fetch('/api/margin-review').then(r => r.json()).then(d => setMarginReview(d)).catch(() => {});
    fetch('/api/payment-fees').then(r => r.json()).then(d => setPaymentFees(d)).catch(() => {});
    fetch('/api/recipe-map').then(r => r.json()).then(d => setRecipeMap(d)).catch(() => {});
    fetch('/api/tigeros-tasks').then(r => r.json()).then(d => setTigerTasks(d.tasks || [])).catch(() => {});
    loadFlash('/api/weekly-flash', setWeeklyFlash);
    fetch('/api/roster-check').then(r => r.json()).then(d => setRosterCheck(d)).catch(() => {});
    fetch('/api/calendar').then(r => r.json()).then(d => setCalendar(d)).catch(() => {});
    loadFlash('/api/flash-extras', setFlashExtras);
    fetchTaskContext().catch(() => {});
    fetchTaskOrder().catch(() => {});
  };

  useEffect(() => {
    // Safety net: never let a slow or stalled request freeze the app on the loading screen.
    const safety = setTimeout(() => setLoading(false), 12000);
    const init = async () => {
      try {
        const who = await fetch('/api/whoami').then(r => (r.ok ? r.json() : null)).catch(() => null);
        if (who?.role === 'partner') { partnerRef.current = true; setIsPartner(true); }
        await refreshData();
      } finally {
        clearTimeout(safety);
        setLoading(false);
      }
    };
    init();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-refresh: the app usually lives in one always-open tab, so detect the
  // overnight day rollover and reload (exactly what a manual refresh does) so
  // every morning shows the current day without intervention. A minute timer
  // catches it if the machine stays awake; visibilitychange catches the common
  // case where the device slept and is woken in the morning. Same-day refocus
  // just soft-refreshes the data so returning to the tab shows fresh numbers.
  useEffect(() => {
    if (loading || !data?.todayStr) return;
    const loadedDay = data.todayStr;
    const rolledOver = () => {
      if (melbourneToday() !== loadedDay) { window.location.reload(); return true; }
      return false;
    };
    const interval = setInterval(rolledOver, 60000);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!rolledOver()) refreshData();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, data?.todayStr]);

  useEffect(() => {
    if (loading || isPartner) return;
    const interval = setInterval(async () => {
      const state = await fetchServerState();
      setData(prev => prev ? { ...prev, dailyTasks: applyServerChecked(prev.dailyTasks, prev.todayStr, state) } : prev);
      setWeekTasks(prev => {
        const updated: Record<string, WeekDay> = {};
        for (const [date, day] of Object.entries(prev)) updated[date] = { ...day, tasks: applyServerChecked(day.tasks, date, state) };
        return updated;
      });
    }, 30000);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, isPartner]);


  const syncCheckedState = (blockId: string, date: string, checked: boolean) => {
    pendingWrites.current.set(`${date}|${blockId}`, { checked, ts: Date.now() });
    setServerState(prev => {
      const next = { ...prev };
      if (checked) { next[date] = [...new Set([...(next[date] || []), blockId])]; }
      else { next[date] = (next[date] || []).filter(id => id !== blockId); if (!next[date].length) delete next[date]; }
      return next;
    });
    // Restart the pending window when the write actually lands — a queued write
    // can take a few seconds, and the guard must cover Notion's read lag after it.
    const key = `${date}|${blockId}`;
    postCheckedState({ blockId, date, checked }).then(() => {
      const e = pendingWrites.current.get(key);
      if (e && e.checked === checked) e.ts = Date.now();
    });
  };

  const handleSelectDay = (date: string) => setSelectedDate(prev => prev === date ? null : date);

  const handleDeleteTask = async (blockId: string, section: 'daily' | 'week', date?: string, isRecurring?: boolean) => {
    if (section === 'daily') setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.filter(t => t.id !== blockId) } : prev);
    else if (section === 'week' && date) setWeekTasks(prev => ({ ...prev, [date]: { ...prev[date], count: prev[date].count - 1, tasks: prev[date].tasks.filter(t => t.id !== blockId) } }));
    await fetch('/api/delete-task', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId }) });
    // Recurring tasks — especially daily/monthly, which are mirrored across all 7 day
    // pages — need a full refresh so every copy clears from the UI, not just this view.
    if (isRecurring) {
      await refreshAfterMutation({ dashboard: true });
    }
  };

  const handleAddTask = (date: string, text: string, recurrence: string = 'once') => {
    // Optimistic update: increment the roster count immediately so the UI feels instant.
    setWeekTasks(prev => {
      if (!prev[date]) return prev;
      return { ...prev, [date]: { ...prev[date], count: prev[date].count + 1 } };
    });
    // Fire-and-forget: API + refresh run in background so the modal closes instantly.
    const needsDashboard = date === todayStr || recurrence === 'monthly';
    fetch('/api/add-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, text, recurrence }) })
      .then(() => refreshAfterMutation({ dashboard: needsDashboard }))
      .catch(() => {});
  };

  // Convert an existing task to a persistent [STICKY:today] task by rewriting its
  // Notion block. The dashboard's cross-page scan will surface it every day from
  // today onward until ticked off. Optimistic update shows the 📌 badge immediately.
  const handlePinTask = (blockId: string, text: string) => {
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.map(t => t.id === blockId ? { ...t, isSticky: true } : t) } : prev);
    fetch('/api/pin-task', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, text }) })
      .then(() => refreshAfterMutation({ dashboard: true }))
      .catch(() => {});
  };

  // Reverse of handlePinTask — strips the [STICKY...] prefix via /api/unpin-task,
  // reverting to a plain task. If it was an "ongoing project" (had a linked
  // Projects DB page), that page is archived too (recoverable, 30-day Notion
  // trash) rather than left orphaned with its checklist invisible everywhere.
  const handleUnpinTask = (blockId: string, text: string, projectId?: string) => {
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.map(t => t.id === blockId ? { ...t, isSticky: false, projectId: undefined, subtasks: undefined } : t) } : prev);
    fetch('/api/unpin-task', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, text }) })
      .then(() => refreshAfterMutation({ dashboard: true }))
      .catch(() => {});
    if (projectId) {
      fetch('/api/archive-project', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId }) }).catch(() => {});
    }
  };

  const handleMoveToDay = async (blockId: string, text: string, targetDate: string, isRecurring?: boolean, fromDate?: string, category?: string, isSticky?: boolean) => {
    const sourceDate = fromDate ?? todayStr;
    if (sourceDate === todayStr) {
      setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.filter(task => task.id !== blockId) } : prev);
    } else {
      setWeekTasks(prev => ({ ...prev, [sourceDate]: { ...prev[sourceDate], count: prev[sourceDate].count - 1, tasks: prev[sourceDate].tasks.filter(t => t.id !== blockId) } }));
    }

    // Persistent ([STICKY]) tasks already show every day, so "move to <day>" just
    // hides today's instance — no duplicate one-off task, and the [STICKY] block
    // is never touched. It resurfaces on its own tomorrow via the dashboard's
    // sticky scan (still unchecked, not yet in "_sticky_done").
    if (isSticky) {
      setMovedRecurringIds(prev => new Set(prev).add(blockId));
      postCheckedState({ blockId, date: `${sourceDate}:moved`, checked: true });
      return;
    }

    const ops: Promise<Response>[] = [
      fetch('/api/add-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: targetDate, text, category }) }),
    ];
    if (!isRecurring) {
      ops.push(fetch('/api/delete-task', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId }) }));
    } else if (sourceDate === todayStr) {
      // Recurring task moved away from today — suppress it in the UI after server re-fetch
      // so it doesn't reappear (the block stays in Notion so it recurs next week).
      setMovedRecurringIds(prev => new Set(prev).add(blockId));
    }
    // Suppress the task on the day it was dragged FROM — today or any future day.
    // Recurring blocks stay in Notion (so they recur next cycle) and are hidden for
    // that one date via the `${date}:moved` key (applyServerChecked filters it for
    // both the Daily To Do and Week Ahead lists). One-offs are deleted above, but the
    // key also stops a stale Notion read bringing them back for a few seconds.
    // syncCheckedState records it in pendingWrites so the post-move refresh can't
    // undo it before the write lands. Auto-cleaned after 8 days.
    syncCheckedState(blockId, `${sourceDate}:moved`, true);
    await Promise.all(ops);
    await refreshAfterMutation({ dashboard: sourceDate === todayStr || targetDate === todayStr });
  };

  const handleDeferToTomorrow = async (blockId: string, text: string, isRecurring?: boolean) => {
    const [y, m, d] = todayStr.split('-').map(Number);
    const t = new Date(y, m - 1, d + 1);
    const tomorrowStr = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.filter(task => task.id !== blockId) } : prev);
    if (isRecurring) {
      // Suppress recurring task for the rest of this session and persist so it survives a reload.
      setMovedRecurringIds(prev => new Set(prev).add(blockId));
      postCheckedState({ blockId, date: `${todayStr}:moved`, checked: true });
    }
    const ops: Promise<Response>[] = [
      fetch('/api/add-task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: tomorrowStr, text }) }),
    ];
    // Only delete the Notion block for one-time (date-prefixed) tasks.
    // Recurring tasks (no prefix, [F], [M]) must stay in Notion so they reappear next cycle.
    if (!isRecurring) {
      ops.push(fetch('/api/delete-task', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId }) }));
    }
    await Promise.all(ops);
    await refreshAfterMutation();
  };

  // ✕ / swipe-left on a red "not completed yesterday" tile. Never deletes the
  // Notion block (it may be a recurring task) — just records it as dismissed under
  // `${todayStr}:carry-handled`, which stops it rolling forward.
  const handleDismissMissed = (blockId: string) => {
    setMovedRecurringIds(prev => new Set(prev).add(blockId));
    setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.filter(t => t.id !== blockId) } : prev);
    postCheckedState({ blockId, date: `${todayStr}:carry-handled`, checked: true });
  };

  // Hand the action item off to full Claude. Desktop opens a Cowork session
  // (claude:// scheme) with the TIGER OS repo attached and the task prefilled —
  // full tools + memory + native persistence, unlike the old in-app box.
  // Mobile has no chat/Cowork deep link (claude:// is Code-only on phones), so
  // we copy the task to the clipboard and open Claude to paste.
  const REPO_FOLDER = '/Users/gdaytiger/gdaytiger-app';

  // ── TIGER OS Backlog (Update widget) handlers ──
  const fetchTigerTasks = async () => {
    const d = await fetch('/api/tigeros-tasks').then(r => r.json()).catch(() => null);
    if (d) setTigerTasks(d.tasks || []);
  };
  const addTigerTask = async (name: string) => {
    await fetch('/api/tigeros-tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, order: Date.now() }) });
    await fetchTigerTasks();
  };
  const addTigerSubtask = async (taskId: string, text: string) => {
    // Subtasks are child to_do blocks — reuse the project-action endpoint.
    await fetch('/api/add-project-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: taskId, text }) });
    await fetchTigerTasks();
  };
  const toggleTigerSubtask = async (taskId: string, blockId: string, checked: boolean) => {
    setTigerTasks(prev => prev.map(t => t.id === taskId ? { ...t, subtasks: t.subtasks.map(s => s.id === blockId ? { ...s, checked } : s) } : t));
    await fetch('/api/todos', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, checked }) });
  };
  const toggleTigerDone = async (taskId: string, done: boolean) => {
    setTigerTasks(prev => prev.map(t => t.id === taskId ? { ...t, done } : t));
    await fetch('/api/tigeros-tasks', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId, done }) });
  };
  const deleteTigerTask = async (taskId: string) => {
    setTigerTasks(prev => prev.filter(t => t.id !== taskId));
    await fetch('/api/archive-project', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: taskId }) });
  };
  const delegateTigerTask = (taskName: string, subtaskText?: string) => {
    const focus = subtaskText ? `this subtask:\n\n"${subtaskText}"\n\n(part of the task "${taskName}")` : `this task:\n\n"${taskName}"`;
    const prompt = `I'm working on TIGER OS (my café dashboard, repo at ~/gdaytiger-app). Help me with ${focus}`;
    const isMobile = typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile) {
      navigator.clipboard?.writeText(prompt).catch(() => {});
      setDelegateToast('Task copied — paste it into Claude');
      setTimeout(() => setDelegateToast(null), 4000);
      window.location.assign('https://claude.ai/new');
      return;
    }
    window.location.assign(`claude://cowork/new?q=${encodeURIComponent(prompt)}&folder=${encodeURIComponent(REPO_FOLDER)}`);
  };

  const toggleTodo = async (blockId: string, checked: boolean, section: 'daily' | 'personal' | 'week', date?: string, isSticky?: boolean) => {
    if (blockId.startsWith('header-')) return;
    if (section === 'daily') {
      const linkedProjectId = data?.dailyTasks.find(t => t.id === blockId)?.projectId;
      setData(prev => prev ? { ...prev, dailyTasks: prev.dailyTasks.map(t => t.id === blockId ? { ...t, checked } : t) } : prev);
      // Persistent tasks: record completion permanently under "_sticky_done" instead
      // of today's date, so it never resurfaces (no 8-day expiry, unlike a normal tick).
      syncCheckedState(blockId, isSticky ? '_sticky_done' : todayStr, checked);
      // Ticking off a pinned "ongoing project" task closes out its linked Projects DB
      // page too, so it drops out of getProjects() (Done is excluded there) and the
      // row disappears cleanly instead of leaving an orphaned open project behind.
      if (checked && linkedProjectId) {
        fetch('/api/project-status', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: linkedProjectId, status: 'Done' }) }).catch(() => {});
      }
    } else if (section === 'week' && date) {
      setWeekTasks(prev => ({ ...prev, [date]: { ...prev[date], tasks: prev[date].tasks.map(t => t.id === blockId ? { ...t, checked } : t) } }));
      // Persistent tasks tick off permanently (_sticky_done) even from another day's
      // view, matching the Daily To Do — otherwise they'd resurface the next day.
      syncCheckedState(blockId, isSticky ? '_sticky_done' : date, checked);
    } else if (section === 'personal') {
      setData(prev => prev ? { ...prev, personalTodos: prev.personalTodos.map(t => t.id === blockId ? { ...t, checked } : t) } : prev);
      await fetch('/api/todos', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, checked }) });
    }
  };

  // ── Pinned "ongoing project" subtasks (expandable checklist on a Daily To Do
  // row) — the checklist lives on the linked Projects DB page's child to_do
  // blocks, found via task.projectId (see /api/dashboard's sticky→project match). ──
  // Child to_dos under a regular day task (not a pinned project) — same /api/todos PATCH.
  const toggleTaskSubtask = async (taskId: string, blockId: string, checked: boolean) => {
    setData(prev => prev ? {
      ...prev,
      dailyTasks: prev.dailyTasks.map(t => t.id === taskId
        ? { ...t, subtasks: (t.subtasks || []).map(s => s.id === blockId ? { ...s, checked } : s) }
        : t),
    } : prev);
    await fetch('/api/todos', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, checked }) });
  };
  const toggleProjectSubtask = async (projectId: string, blockId: string, checked: boolean) => {
    setData(prev => prev ? {
      ...prev,
      dailyTasks: prev.dailyTasks.map(t => t.projectId === projectId
        ? { ...t, subtasks: (t.subtasks || []).map(s => s.id === blockId ? { ...s, checked } : s) }
        : t),
    } : prev);
    await fetch('/api/todos', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, checked }) });
  };
  // Double-tap-to-edit an ongoing-project subtask (a child to_do on the linked
  // Projects DB page). No recurrence prefix, single block — /api/rename-task
  // handles it generically.
  const handleRenameProjectSubtask = async (projectId: string, blockId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setData(prev => prev ? {
      ...prev,
      dailyTasks: prev.dailyTasks.map(t => t.projectId === projectId
        ? { ...t, subtasks: (t.subtasks || []).map(s => s.id === blockId ? { ...s, text: trimmed } : s) }
        : t),
    } : prev);
    try {
      await fetch('/api/rename-task', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId, text: trimmed }) });
    } catch { /* optimistic update already applied */ }
  };
  const handleDeleteSubtask = async (projectId: string, blockId: string) => {
    setData(prev => prev ? {
      ...prev,
      dailyTasks: prev.dailyTasks.map(t => t.projectId === projectId
        ? { ...t, subtasks: (t.subtasks || []).filter(s => s.id !== blockId) }
        : t),
    } : prev);
    await fetch('/api/delete-task', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId }) });
  };
  // Subtask on a regular day task — appended as a child to_do under the task's own
  // Notion block (add-project-action just PATCHes /blocks/{id}/children).
  // `forDate` set = parent task repeats, so stamp the subtask [YYYY-MM-DD] to keep it
  // on this occurrence only (see shapeSubtasks in dayTasks.ts).
  const handleAddSubtaskToTask = async (taskId: string, text: string, forDate?: string) => {
    if (!text.trim()) return;
    const body = forDate ? `[${forDate}] ${text.trim()}` : text.trim();
    await fetch('/api/add-project-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: taskId, text: body }) });
    await refreshAfterMutation({ dashboard: true });
  };
  const handleAddSubtaskToPinned = async (projectId: string, text: string) => {
    if (!text.trim()) return;
    await fetch('/api/add-project-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, text: text.trim() }) });
    await refreshAfterMutation({ dashboard: true });
  };

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--app-bg)' }}>
      <p className="text-gray-400 text-xs tracking-widest uppercase animate-pulse">Loading...</p>
    </div>
  );

  if (!data) return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-8 text-center" style={{ background: 'var(--app-bg)' }}>
      <p className="text-gray-500 text-sm">Couldn&apos;t load — check your connection.</p>
      <button onClick={() => window.location.reload()} style={BTN_PRIMARY}>Reload</button>
    </div>
  );

  const isViewingOtherDay = selectedDate !== null && selectedDate !== todayStr;
  const displayedTasks = isViewingOtherDay
    ? (weekTasks[selectedDate!]?.tasks ?? [])
    : data.dailyTasks.filter(t => !movedRecurringIds.has(t.id));
  const selectedShift = selectedDate ? shifts.find(s => s.date === selectedDate) : null;
  const displayDayLabel = isViewingOtherDay && selectedShift ? selectedShift.label : null;
  // Week Ahead badge count per day. Today must come from data.dailyTasks (the list
  // the Daily To Do actually renders, incl. [CARRY] tasks the week API doesn't carry)
  // so the number matches the visible list and updates the instant a task is ticked.
  // Other days read the enriched week-tasks list.
  const dayBadgeCount = (dateStr: string): number =>
    uncheckedTaskCount(
      dateStr === todayStr
        ? data.dailyTasks.filter(t => !movedRecurringIds.has(t.id))
        : (weekTasks[dateStr]?.tasks ?? [])
    );
  // Day tasks only (exclude the 🛒 Shopping List group — it has its own tile + count)
  const dailyTasks: typeof displayedTasks = [];
  let inShoppingSection = false;
  for (const t of displayedTasks) {
    if (t.isHeader) { inShoppingSection = t.text.toUpperCase().includes('SHOPPING'); continue; }
    if (!inShoppingSection) dailyTasks.push(t);
  }
  const dailyDone = dailyTasks.filter(t => t.checked).length;

  // Live margin lookup for "Review pricing" to-dos — see withLiveReviewMargin.
  // Use costings (30-min Notion sync, all products) rather than marginReview.items
  // (weekly, flagged items only) so the lookup always resolves.
  const reviewMarginMap = new Map<string, number>(
    costings.filter(p => p.margin !== null).map(p => [p.name.toUpperCase().trim(), p.margin!])
  );

  // ── Launcher tile metadata (counts + attention dots) ──
  const costMargin   = costings.filter(p => p.margin !== null);
  const coffeeAlert  = costMargin.some(p => p.category === 'Coffee' && p.margin! < COFFEE_BANDS.red);
  const isFood       = (p: CostingProduct) => p.category !== 'Coffee' && !isOtherCat(p.category);
  const foodAlert    = costMargin.some(p => isFood(p) && p.margin! < FOOD_BANDS.red);
  const otherAlert   = costMargin.some(p => isOtherCat(p.category) && p.margin! < bandsFor(p.category).red);
  // Launcher badge = products in the red (below their category's margin floor), not the total tracked.
  const costingsRedCount = costMargin.filter(p => p.margin! < bandsFor(p.category).red).length;
  // Launcher badge = suppliers' prices that shifted in the last 7 days (not the total tracked).
  const supplierCount = supplierShifted;
  const supplierAlert = (priceDrift?.warnings?.length ?? 0) > 0;
  const tigerOpenCount = tigerTasks.filter(t => !t.done).length;

  // Shopping items — always derived from today's tasks (not the selected day)
  const _shopAll: typeof data.dailyTasks = [];
  { let _inShop = false; for (const t of data.dailyTasks) { if (t.isHeader) { _inShop = t.text.toUpperCase().includes('SHOPPING'); continue; } if (_inShop) _shopAll.push(t); } }
  const shoppingAllUnchecked = _shopAll.filter(t => !t.checked);
  const shoppingAllChecked = _shopAll.filter(t => t.checked);
  const shoppingBadge = shoppingAllUnchecked.length;
  const cleanBadge = docCleanLive ?? data?.cleanOpen ?? 0;

  const CATEGORIES = ['Coffee', 'Food', 'Sweets', 'Retail', 'Vending', 'Uncategorised'];

  return (
    <div className="min-h-screen text-gray-900 dashboard-unbold" style={{ background: 'var(--app-bg)' }}>
      <div style={{ position: 'fixed', top: '-10%', right: '-5%', width: '400px', height: '400px', background: 'radial-gradient(circle, var(--glow-peach) 0%, transparent 70%)', borderRadius: '50%', pointerEvents: 'none' }} />
      <div style={{ position: 'fixed', bottom: '-10%', left: '-5%', width: '500px', height: '500px', background: 'radial-gradient(circle, var(--glow-indigo) 0%, transparent 70%)', borderRadius: '50%', pointerEvents: 'none' }} />
      <div style={{ position: 'fixed', top: '40%', left: '30%', width: '300px', height: '300px', background: 'radial-gradient(circle, var(--glow-green) 0%, transparent 70%)', borderRadius: '50%', pointerEvents: 'none' }} />

      <div className="max-w-5xl mx-auto px-5 pt-8 pb-4 flex items-center justify-between relative">
        {/* Tap the header (title / date / weather) to open the Morning snapshot */}
        <div role="button" className={isPartner ? '' : 'cursor-pointer'} onClick={() => { if (!isPartner) toggleWidget('morning'); }}>
          <h1 className="text-4xl font-bold tracking-tight text-gray-900" style={{ fontFamily: '"bodoni-pt-variable", "Bodoni 72", "Bodoni MT", Georgia, serif', fontWeight: 700, fontStyle: 'italic', fontVariationSettings: "'opsz' 18, 'wght' 700" }}>
            TIGER <span style={{ color: 'var(--color-brand-peach)' }}>OS</span>
          </h1>
          <p className="text-xs text-gray-500 mt-1 uppercase tracking-widest" style={{ fontFamily: 'var(--font-display)' }}>{data.dateStr}</p>
          <p className="text-xs text-gray-400 mt-0.5 uppercase tracking-widest" style={{ fontFamily: 'var(--font-display)' }}><WeatherLine text={data.weather} /></p>
          <Greeting className="text-xs text-gray-500 mt-1 uppercase tracking-widest" style={{ fontFamily: 'var(--font-display)' }} />
        </div>
        <img src="/logo.png" alt="G'Day Tiger" style={{ width: '56px', height: '56px', objectFit: 'contain', flexShrink: 0, filter: 'var(--shadow-logo)' }} />
      </div>

      <div className="max-w-5xl mx-auto px-5 pb-10 relative">
        {/* ── Stable top section — grid never reflows when widgets open below ── */}
        {/* One DndContext spans Daily To Do + Week Ahead so a task can be dragged to
            reorder (drop on another task) or moved (drop on a day row). */}
        <DndContext sensors={dndSensors} collisionDetection={dndCollision} onDragEnd={handleDragEnd}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

        {/* Partner login: no To Do / Week Ahead — launcher only */}
        {!isPartner && (<>
        {/* DAILY TO DO */}
        <Card icon={<WidgetIcon name="daily" chip={28} glyph={17} />} title={displayDayLabel ? `Tasks — ${displayDayLabel}` : 'Daily To Do'}
          headerRight={
            <div className="flex items-center gap-3">
              <span className="text-xs text-gray-400 uppercase tracking-widest">{dailyDone}/{dailyTasks.length} Done</span>
              {isViewingOtherDay && <button onClick={() => setSelectedDate(null)} style={BTN}>← BACK</button>}
            </div>
          }>
          <div className="space-y-2">
            {(() => {
              const orderDate = isViewingOtherDay ? selectedDate! : todayStr;
              // Flat manual list: keep each task's category (from its header) for the
              // chip, but drop the category grouping/priority sort — order is whatever
              // the user has dragged it to. Shopping List is pulled into its own tile.
              const SHOPPING_CAT = '🛒 SHOPPING LIST';
              let normal: { id: string; task: typeof displayedTasks[0]; category: string }[] = [];
              const shoppingItems: typeof displayedTasks = [];
              let cat = '';
              let inShopping = false;
              for (const task of displayedTasks) {
                if (task.isHeader) {
                  const c = task.text.toUpperCase();
                  inShopping = c === SHOPPING_CAT;
                  if (!inShopping) cat = c;
                  continue;
                }
                if (inShopping) shoppingItems.push(task);
                else normal.push({ id: task.id, task, category: cat });
              }
              // Draggable (unchecked, non-pinned) render in the saved manual order;
              // unknown tasks fall to the end. Pinned (📌) tasks sit at the bottom of
              // the list and aren't draggable; checked tasks sink below them.
              // Unticked "not completed yesterday" tasks sit red at the very top (not
              // draggable); once ticked they fall into checkedItems like any task.
              // Calendar events: pulled out to the top, in time order; once over they're done
              // and sink with the ticked tasks.
              const evOf = (n: { id: string }) => calendarTaskEvents.get(n.id);
              const isDoneEvent = (n: { id: string; task: { checked: boolean } }) => { const e = evOf(n); return !!e && (n.task.checked || eventOver(e, nowMs)); };
              const eventItems = normal.filter(n => evOf(n) && !isDoneEvent(n)).sort((a, b) => eventOrder(evOf(a)!, evOf(b)!));
              const doneEventItems = normal.filter(isDoneEvent).map(n => ({ ...n, task: { ...n.task, checked: true } }));
              normal = normal.filter(n => !evOf(n));
              const missedItems = normal.filter(n => !n.task.checked && n.task.isMissed && !n.task.isSticky);
              const orderedUnchecked = applyTaskOrder(normal.filter(n => !n.task.checked && !n.task.isSticky && !n.task.isMissed), orderDate);
              // Pinned tasks reorder among themselves in their own group (global order).
              const stickyItems = applyTaskOrder(normal.filter(n => !n.task.checked && n.task.isSticky), PINNED_KEY);
              const checkedItems = [...doneEventItems, ...normal.filter(n => n.task.checked)];
              sortableIdsRef.current = orderedUnchecked.map(n => n.id);
              pinnedIdsRef.current = stickyItems.map(n => n.id);
              // Metadata for move-to-day drops onto Week Ahead rows.
              taskMetaRef.current = new Map(normal.map(n => [n.id, { text: n.task.text, isRecurring: n.task.isRecurring, category: n.category, isSticky: n.task.isSticky }]));

              const itemProps = (task: typeof displayedTasks[0], category: string) => ({
                id: task.id,
                text: withLiveReviewMargin(task.text, reviewMarginMap),
                onTextLink: (() => { const rp = findReviewProduct(task.text, costings); return rp ? () => openCostingFor(rp.name) : undefined; })(),
                rawText: task.text,
                onRename: (rid: string, rtext: string) => handleRenameTask(rid, rtext, isViewingOtherDay ? 'week' : 'daily', isViewingOtherDay ? selectedDate! : undefined),
                checked: task.checked,
                label: (task.isMissed && !task.checked ? `${category || 'ADMIN'} • Not completed yesterday` : (calendarTaskEvents.has(task.id) ? eventWhen(calendarTaskEvents.get(task.id)!) : category)) || undefined,
                missed: task.isMissed && !task.checked,
                context: taskContext[task.id],
                onContextSave: handleContextSave,
                isSticky: task.isSticky,
                onChange: (id: string, checked: boolean) => toggleTodo(id, checked, isViewingOtherDay ? 'week' : 'daily', isViewingOtherDay ? selectedDate! : undefined, task.isSticky),
                onDelete: (id: string) => {
                  if (task.isMissed) return handleDismissMissed(id);
                  const ev = calendarTaskEvents.get(id);
                  if (ev) deleteCalendarEvent(ev);
                  return handleDeleteTask(id, isViewingOtherDay ? 'week' : 'daily', isViewingOtherDay ? selectedDate! : undefined, task.isRecurring);
                },
                onSwipeRight: () => handleMoveToDay(task.id, task.text, getNextDateStr(isViewingOtherDay ? selectedDate! : todayStr), task.isRecurring, isViewingOtherDay ? selectedDate! : todayStr, category || undefined, task.isSticky),
                onPin: !isViewingOtherDay && !task.isSticky ? () => handlePinTask(task.id, task.text) : undefined,
                // "Review pricing" tasks are auto-pinned by content (isReviewPricingTask in
                // dayTasks.ts), not by a [STICKY] prefix — unpinning would just get
                // re-flagged as sticky on the next load, so unpin isn't offered on those.
                onUnpin: !isViewingOtherDay && task.isSticky && !/^review pricing\b/i.test(task.text.trim())
                  ? () => handleUnpinTask(task.id, task.text, task.projectId) : undefined,
                // Pinned tasks are highlighted (peach, same recipe as the Week Ahead
                // today/selected row) so they stand out from the rest of the list.
                highlight: task.isSticky,
                isEvent: calendarTaskEvents.has(task.id),
                dragEvent: calendarTaskEvents.get(task.id),
                // Drop a Calendar event here → it becomes a subtask (open the task so it shows).
                onEventDrop: calendarTaskEvents.has(task.id) ? undefined : (ev: AddedEvent) => {
                  const text = eventSubtaskText(ev);
                  if (task.projectId) handleAddSubtaskToPinned(task.projectId, text);
                  else handleAddSubtaskToTask(task.id, text, task.isRecurring && !task.isSticky ? (selectedDate ?? todayStr) : undefined);
                  setExpandedPins(prev => new Set(prev).add(task.id));
                },
                eventColor: calendarColourMap.get(calendarTaskEvents.get(task.id)?.calendar || ''),
                // Pinned tasks with a linked Projects DB page ("ongoing projects") show
                // a done/total badge; the checklist itself renders as sibling tiles
                // below the row (see stickyItems render), not nested inside it.
                subtaskCount: (task.projectId || task.subtasks?.length) ? { done: (task.subtasks || []).filter(s => s.checked).length, total: (task.subtasks || []).length } : undefined,
              });

              const tileStyle = { minHeight: '62px', ...glassTileStyle };
              return (
                <>
                  {eventItems.map(({ task, category }) => (
                    <CheckItem key={task.id} {...itemProps(task, category)} />
                  ))}
                  {missedItems.map(({ task, category }) => (
                    <CheckItem key={task.id} {...itemProps(task, category)} />
                  ))}
                  <SortableContext items={sortableIdsRef.current} strategy={verticalListSortingStrategy}>
                    {orderedUnchecked.map(({ task, category }) => {
                      if (task.projectId) {
                        return <SortableCheckItem key={task.id} {...itemProps(task, category)} />;
                      }
                      // Any task: tap the row to show/hide its child to_dos (subtasks)
                      // plus a "+ Add subtask" row. Replaces the old context panel.
                      const isOpen = expandedPins.has(task.id);
                      return (
                        <SortableWrapper key={task.id} id={task.id}>
                          <div className="space-y-2">
                            <CheckItem {...itemProps(task, category)} onRowClick={() => togglePinExpanded(task.id)} />
                            {isOpen && (
                              <>
                                {(task.subtasks || []).map(s => (
                                  <CheckItem key={s.id} id={s.id} text={s.text} checked={s.checked} rawText={s.text}
                                    onChange={(sid, schecked) => toggleTaskSubtask(task.id, sid, schecked)} />
                                ))}
                                <AddSubtaskRow date={selectedDate ?? todayStr} onEventAdded={reloadCalendar} onAdd={t => handleAddSubtaskToTask(task.id, t, task.isRecurring && !task.isSticky ? (selectedDate ?? todayStr) : undefined)} />
                              </>
                            )}
                          </div>
                        </SortableWrapper>
                      );
                    })}
                  </SortableContext>
                  {/* 🛒 Shopping List — collapsible tile with a count badge. Sits above
                      the pinned tasks so it stays visible while there's shopping to do. */}
                  {!isViewingOtherDay && shoppingBadge > 0 && (
                    <div key="shopping" onClick={openShoppingWidget} role="button"
                      className="rounded-2xl cursor-pointer flex items-center gap-3 px-3"
                      style={{ ...tileStyle, minHeight: '62px', ...(openWidgets.has('shopping') ? { border: '1.5px solid var(--color-brand-peach)', boxShadow: 'var(--glass-shadow), var(--glass-ring)' } : {}) }}>
                      <WidgetIcon name="shopping" chip={28} glyph={17} />
                      <span className="flex-1 text-sm font-semibold text-gray-800 uppercase">Shopping List</span>
                      <span className="flex items-center justify-center rounded-full font-bold" style={{ width: '22px', height: '22px', background: 'var(--color-brand-peach)', color: 'var(--color-ink-strong)', fontSize: '11px', flexShrink: 0 }}>{shoppingBadge}</span>
                      <span className="text-gray-400" style={{ fontSize: '10px', flexShrink: 0 }}>{openWidgets.has('shopping') ? '▼' : '▶'}</span>
                    </div>
                  )}
                  {/* Pinned (📌) tasks — parked at the bottom, highlighted, and now
                      drag-reorderable among themselves (own group, global order). Ones
                      linked to a Projects DB page ("ongoing projects") expand into their
                      checklist as sibling tiles underneath and drag as one block. */}
                  <SortableContext items={pinnedIdsRef.current} strategy={verticalListSortingStrategy}>
                    {stickyItems.map(({ task, category }) => {
                      if (!task.projectId) {
                        // Pinned task with no linked project: child to_dos on its day page.
                        const isOpen = expandedPins.has(task.id);
                        return (
                          <SortableWrapper key={task.id} id={task.id}>
                            <div className="space-y-2">
                              <CheckItem {...itemProps(task, category)} onRowClick={() => togglePinExpanded(task.id)} />
                              {isOpen && (
                                <>
                                  {(task.subtasks || []).map(s => (
                                    <CheckItem key={s.id} id={s.id} text={s.text} checked={s.checked} rawText={s.text}
                                      onChange={(sid, schecked) => toggleTaskSubtask(task.id, sid, schecked)} />
                                  ))}
                                  <AddSubtaskRow date={selectedDate ?? todayStr} onEventAdded={reloadCalendar} onAdd={t => handleAddSubtaskToTask(task.id, t)} />
                                </>
                              )}
                            </div>
                          </SortableWrapper>
                        );
                      }
                      const isOpen = expandedPins.has(task.id);
                      return (
                        <SortableWrapper key={task.id} id={task.id}>
                          <div className="space-y-2">
                            <CheckItem {...itemProps(task, category)} onRowClick={() => togglePinExpanded(task.id)} />
                            {isOpen && (
                              <>
                                {(task.subtasks || []).map(s => (
                                  <CheckItem key={s.id} id={s.id} text={s.text} checked={s.checked}
                                    rawText={s.text}
                                    onRename={(sid, stext) => handleRenameProjectSubtask(task.projectId!, sid, stext)}
                                    onChange={(sid, schecked) => toggleProjectSubtask(task.projectId!, sid, schecked)}
                                    onDelete={(sid) => handleDeleteSubtask(task.projectId!, sid)}
                                    context={taskContext[s.id]}
                                    onContextSave={handleContextSave}
                                  />
                                ))}
                                <AddSubtaskRow date={selectedDate ?? todayStr} onEventAdded={reloadCalendar} onAdd={t => handleAddSubtaskToPinned(task.projectId!, t)} />
                              </>
                            )}
                          </div>
                        </SortableWrapper>
                      );
                    })}
                  </SortableContext>
                  {/* THE DOCUMENT — Clean Transactions link row, same as the shopping row:
                      shows while anything borrowed is still owed; tap opens the Clean tab. */}
                  {!isViewingOtherDay && cleanBadge > 0 && (
                    <div key="clean-transactions" onClick={openCleanTransactions} role="button"
                      className="rounded-2xl cursor-pointer flex items-center gap-3 px-3"
                      style={{ ...tileStyle, minHeight: '62px', ...(openWidgets.has('document') && docTab === 'clean' ? { border: '1.5px solid var(--color-brand-peach)', boxShadow: 'var(--glass-shadow), var(--glass-ring)' } : {}) }}>
                      <WidgetIcon name="document" chip={28} glyph={17} />
                      <span className="flex-1 text-sm font-semibold text-gray-800 uppercase">Clean Transactions</span>
                      <span className="flex items-center justify-center rounded-full font-bold" style={{ width: '22px', height: '22px', background: 'var(--color-brand-peach)', color: 'var(--color-ink-strong)', fontSize: '11px', flexShrink: 0 }}>{cleanBadge}</span>
                      <span className="text-gray-400" style={{ fontSize: '10px', flexShrink: 0 }}>{openWidgets.has('document') && docTab === 'clean' ? '▼' : '▶'}</span>
                    </div>
                  )}
                  {checkedItems.map(({ task, category }) => (
                    <CheckItem key={task.id} {...itemProps(task, category)} />
                  ))}
                </>
              );
            })()}
          </div>
        </Card>

        {/* THE WEEK AHEAD */}
        <Card icon={<WidgetIcon name="week" chip={28} glyph={17} />} title="The Week Ahead">
          <div className="space-y-2">
            {shifts.length === 0 ? <p className="text-sm text-gray-400 uppercase">No shifts found</p> : (
              shifts.map(shift => (
                <DroppableDay key={shift.date} date={shift.date}>
                  {(isOver) => (
                    <RosterRow shift={shift} isToday={shift.date === todayStr} isHighlighted={selectedDate ? shift.date === selectedDate : shift.date === todayStr} taskCount={dayBadgeCount(shift.date)} onAdd={handleAddTask} onEventAdded={() => { reloadCalendar(); refreshAfterMutation({ dashboard: true }); }} onSelectDay={handleSelectDay}
                      isDragOver={isOver}
                    />
                  )}
                </DroppableDay>
              ))
            )}
          </div>
        </Card>

        </>)}

        {/* LAUNCHER — uniform square tiles; tap opens the full widget below */}
        <LauncherGrid>
          {!isPartner && <LauncherTile icon={<WidgetIcon name="calendar" chip={48} glyph={26} />} title="Calendar" badgeText={calendarToday || undefined} active={openWidgets.has('calendar')} onClick={() => toggleWidget('calendar')} />}
          {!isPartner && <LauncherTile icon={<WidgetIcon name="printers" chip={48} glyph={26} />} title="Printers" badgeText={printerStatus.offline ? 'OFF' : printerStatus.failed || undefined} alert={printerStatus.offline || printerStatus.failed > 0} active={openWidgets.has('printers')} onClick={() => toggleWidget('printers')} />}
          {!isPartner && <LauncherTile icon={<WidgetIcon name="shopping" chip={48} glyph={26} />} title="Shopping List" badgeText={shoppingBadge || undefined} active={openWidgets.has('shopping')} onClick={() => toggleWidget('shopping')} />}
          <LauncherTile icon={<WidgetIcon name="supplier" chip={48} glyph={26} />} title="Suppliers" badgeText={supplierCount || undefined} alert={supplierAlert || (!isPartner && invoiceChecks > 0)} active={openWidgets.has('supplier')} onClick={() => toggleWidget('supplier')} />
          <LauncherTile icon={<WidgetIcon name="costings" chip={48} glyph={26} />} title="Costings" badgeText={costingsRedCount || undefined} alert={coffeeAlert || foodAlert || otherAlert} active={openWidgets.has('costings')} onClick={() => toggleWidget('costings')} />
          {!isPartner && <LauncherTile icon={<WidgetIcon name="socials" chip={48} glyph={26} />} title="Socials" badgeText={googlePending || undefined} alert={googlePending > 0} active={openWidgets.has('socials')} onClick={() => toggleWidget('socials')} />}
          <LauncherTile icon={<WidgetIcon name="flash" chip={48} glyph={26} />} title="Weekly Flash" badgeText={weeklyFlash?.salesWoW != null ? `${weeklyFlash.salesWoW >= 0 ? '+' : ''}${weeklyFlash.salesWoW.toFixed(0)}%` : undefined} active={openWidgets.has('flash')} onClick={() => toggleWidget('flash')} />
          <LauncherTile icon={<WidgetIcon name="document" chip={48} glyph={26} />} title="The Document" badgeText={docBalance != null && Math.abs(docBalance) >= 1 ? `${docBalance > 0 ? '+' : '−'}$${Math.round(Math.abs(docBalance))}` : undefined} active={openWidgets.has('document')} onClick={() => toggleWidget('document')} />
          {!isPartner && <LauncherTile icon={<WidgetIcon name="updates" chip={48} glyph={26} />} title="TigerOS Updates" badgeText={tigerOpenCount || undefined} active={openWidgets.has('updates')} onClick={() => toggleWidget('updates')} />}
        </LauncherGrid>
        {isPartner && (
          <button type="button" className="md:col-span-2 justify-self-center" style={BTN}
            onClick={async () => { await fetch('/api/logout', { method: 'POST' }).catch(() => {}); window.location.href = '/login'; }}>
            LOG OUT
          </button>
        )}

        </div>{/* end stable grid */}
        </DndContext>

        {/* ── Widget panels — one at a time: a movable window on desktop, a bottom sheet on phones ── */}
        <BottomSheet open={openWidgets.size > 0} onClose={closeWidgets}>
        <div className="flex flex-col gap-4">

        {/* SHOPPING LIST widget — always in DOM, shown/hidden via CSS to avoid scroll-jump */}
        <div ref={shoppingWidgetRef} style={{ display: openWidgets.has('shopping') ? 'block' : 'none' }}>
          <Card bare icon={<WidgetIcon name="shopping" chip={28} />} title="Shopping List" onCollapse={() => toggleWidget('shopping')}>
            <div className="space-y-2">
              {[...shoppingAllUnchecked, ...shoppingAllChecked].map(item => {
                  const { name, qty } = parseShoppingQty(item.text);
                  const editing = editingQtyId === item.id;
                  return (
                    <SwipeToDelete key={item.id} onDelete={() => deleteShopping(item.id)}>
                    <div className="group flex items-center gap-3 px-3 py-2.5" style={{ minHeight: '62px' }}>
                      <div onClick={() => toggleShopping(item.id, !item.checked)} className="shrink-0 w-4 h-4 rounded flex items-center justify-center cursor-pointer" style={{ background: item.checked ? 'var(--color-brand-peach)' : 'var(--surface-inset)', border: item.checked ? '1.5px solid var(--color-brand-peach)' : '1.5px solid var(--tint-neutral-strong)' }}>
                        {item.checked && <svg width="10" height="8" viewBox="0 0 10 8" fill="none"><path d="M1 4L3.5 6.5L9 1" stroke="var(--color-ink-strong)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                      </div>
                      <span onClick={() => toggleShopping(item.id, !item.checked)} className={`flex-1 text-sm leading-snug font-semibold cursor-pointer transition-colors ${item.checked ? 'line-through text-gray-400' : 'text-gray-800'}`}>{name}</span>
                      {editing ? (
                        <input type="number" min={1} value={editingQtyVal} autoFocus
                          onChange={e => setEditingQtyVal(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') saveShoppingQty(item.id, name); if (e.key === 'Escape') setEditingQtyId(null); }}
                          onBlur={() => saveShoppingQty(item.id, name)}
                          aria-label="Quantity"
                          className="w-14 text-sm text-center px-1 py-1 rounded-lg focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] shrink-0" style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
                      ) : (
                        <button onClick={() => { setEditingQtyId(item.id); setEditingQtyVal(String(qty)); }} className={`shrink-0 text-sm font-semibold tabular-nums px-2 py-1 rounded-lg transition-colors ${item.checked ? 'text-gray-300' : 'text-gray-400 hover:text-gray-600'}`} title="Change quantity" style={{ background: 'var(--tint-neutral)' }}>×{qty}</button>
                      )}
                      <button onClick={e => { e.stopPropagation(); deleteShopping(item.id); }} className="shrink-0 leading-none text-gray-200 hover:text-[color:var(--color-danger)] transition-colors opacity-0 group-hover:opacity-100" aria-label="Delete" title="Delete"><X size={14} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
                    </div>
                    </SwipeToDelete>
                  );
              })}
              {addingShopping ? (
                <div className="flex items-center gap-2 pt-1">
                  <input value={newShoppingText} onChange={e => setNewShoppingText(e.target.value.toUpperCase())} autoFocus
                    onKeyDown={e => { if (e.key === 'Enter') addShopping(newShoppingText, newShoppingQty); if (e.key === 'Escape') { setAddingShopping(false); setNewShoppingText(''); setNewShoppingQty(1); } }}
                    placeholder="ADD ITEM" className="flex-1 min-w-0 text-sm px-3 py-1.5 rounded-lg uppercase focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] transition-all" style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
                  <input type="number" min={1} value={newShoppingQty} onChange={e => setNewShoppingQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    onKeyDown={e => { if (e.key === 'Enter') addShopping(newShoppingText, newShoppingQty); }}
                    aria-label="Quantity" title="Quantity" className="w-12 text-sm text-center px-1 py-1.5 rounded-lg focus:outline-none focus:ring-2 focus:ring-[color:var(--color-brand-peach)] shrink-0" style={{ background: 'var(--surface-raised)', border: '1px solid var(--line-neutral)' }} />
                  <button onClick={() => addShopping(newShoppingText, newShoppingQty)} disabled={!newShoppingText.trim()} className="disabled:opacity-40" style={BTN_PRIMARY}>ADD</button>
                  <button onClick={() => { setAddingShopping(false); setNewShoppingText(''); setNewShoppingQty(1); }} className="text-gray-400 hover:text-gray-600 transition-colors text-lg leading-none shrink-0"><X size={18} strokeWidth={2.25} aria-hidden style={{ display: 'block' }} /></button>
                </div>
              ) : (
                <textarea
                  onClick={() => { setAddingShopping(true); }}
                  readOnly
                  placeholder="ADD ITEM"
                  rows={1}
                  className="w-full rounded-2xl px-4 py-3 text-sm text-gray-800 placeholder-gray-400 uppercase resize-none focus:outline-none cursor-text"
                  style={{ ...TILE_STYLE, minHeight: '62px' }}
                />
              )}
            </div>
          </Card>
        </div>

        {/* TIGER OS UPDATES — always in DOM */}
        <div style={{ display: openWidgets.has('updates') ? 'block' : 'none' }}>
          <Card bare icon={<WidgetIcon name="updates" chip={28} glyph={17} />} title="TigerOS Updates" onCollapse={() => toggleWidget('updates')}>
            <UpdateWidget
              tasks={tigerTasks}
              onAddTask={addTigerTask}
              onAddSubtask={addTigerSubtask}
              onToggleSubtask={toggleTigerSubtask}
              onToggleDone={toggleTigerDone}
              onDeleteTask={deleteTigerTask}
              onDelegate={delegateTigerTask}
            />
          </Card>
        </div>

        {/* PRINTERS — messages + timed reminders/staff jobs to the docket printers (via tiger-srv print service) */}
        {!isPartner && (
          <div style={{ display: openWidgets.has('printers') ? 'block' : 'none' }}>
            <Card bare icon={<WidgetIcon name="printers" chip={28} glyph={17} />} title="Printers" onCollapse={() => toggleWidget('printers')}>
              <PrintersCard active={openWidgets.has('printers')} onStatus={setPrinterStatus} />
            </Card>
          </div>
        )}

        {/* MORNING — 5am snapshot, cash-up entry, phone alerts */}
        <div style={{ display: openWidgets.has('morning') ? 'block' : 'none' }}>
          <Card bare icon={<WidgetIcon name="morning" chip={28} glyph={17} />} title="Morning" onCollapse={() => toggleWidget('morning')}>
            <MorningCard active={openWidgets.has('morning')} />
          </Card>
        </div>

        {/* WEEKLY FLASH — Monday operational scorecard (sales, labour %, gross margin vs ONA zones) */}
        <div style={{ display: openWidgets.has('flash') ? 'block' : 'none' }}>
          <Card bare icon={<WidgetIcon name="flash" chip={28} glyph={17} />} title="Weekly Flash" onCollapse={() => toggleWidget('flash')}>
            <WeeklyFlashCard data={weeklyFlash} extras={flashExtras} />
          </Card>
        </div>

        {/* CALENDAR — Google Calendar, next 14 days (apps-script/CalendarToTasks.js); each event is also a Daily To Do task */}
        {!isPartner && (
          <div style={{ display: openWidgets.has('calendar') ? 'block' : 'none' }}>
            <Card bare icon={<WidgetIcon name="calendar" chip={28} glyph={17} />} title="Calendar" onCollapse={() => toggleWidget('calendar')}>
              <CalendarCard data={calendar} today={todayStr} checked={serverState} rosterCheck={rosterCheck} onEventsChanged={reloadCalendar} onDeleteEvent={deleteCalendarEvent} onMoveEvent={moveCalendarEvent}
                renderTask={(t, a) => (
                  <CheckItem id={t.id} text={t.text} rawText={t.text} checked={t.checked} label={t.category || undefined} isEvent={t.isEvent} eventColor={t.color} dragEvent={t.event}
                    onEventMove={t.movable ? () => a.onMove(t.id) : undefined}
                    onChange={a.onChange} onDelete={t.id.startsWith('pending-') ? undefined : a.onDelete} />
                )}
                onToggleTask={(d, id, c) => {
                  // Keep the Daily To Do / Week Ahead in step when the day is one they show.
                  if (d === todayStr) toggleTodo(id, c, 'daily');
                  else if (weekTasks[d]) toggleTodo(id, c, 'week', d);
                  else syncCheckedState(id, d, c);
                }}
                onDeleteTask={(d, id) => {
                  const ev = calendarTaskEvents.get(id);
                  if (ev) deleteCalendarEvent(ev);
                  fetch('/api/delete-task', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ blockId: id }) })
                    .then(() => refreshAfterMutation({ dashboard: d === todayStr })).catch(() => {});
                }}
                onTasksChanged={(d) => { refreshAfterMutation({ dashboard: d === todayStr }).catch(() => {}); }} />
            </Card>
          </div>
        )}

        {!isPartner && (<>
        {/* SOCIALS — Daily Story (Instagram story maker) + Google (reviews, photos, menu check),
            switched by a tile-height selector like Costings. Both stay mounted so the
            Google badge keeps counting and story edits survive a tab switch. */}
        <div style={{ display: openWidgets.has('socials') ? 'block' : 'none' }}>
          <Card bare icon={<WidgetIcon name="socials" chip={28} glyph={17} />} title="Socials" onCollapse={() => toggleWidget('socials')}>
            <div className="flex items-stretch gap-2 mb-4" role="tablist" aria-label="Socials">
              {([
                { key: 'story', label: 'STORY', count: undefined },
                { key: 'google', label: 'GOOGLE', count: googlePending || undefined },
                { key: 'research', label: 'RESEARCH', count: undefined },
                { key: 'reels', label: 'REELS', count: undefined },
              ] as const).map(({ key, label, count }) => {
                const selected = socialTab === key;
                return (
                  <button key={key} role="tab" aria-selected={selected} onClick={() => setSocialTab(key)}
                    className="flex-1 basis-0 min-w-0 rounded-2xl flex items-center justify-center gap-2 px-1 sm:px-2 text-xs sm:text-sm font-semibold"
                    style={{ ...glassTileStyle, height: `${COSTING_TILE_H}px`, color: 'var(--color-ink-label)', fontFamily: 'var(--font-display)', letterSpacing: '0.04em',
                      ...(selected ? glassSelectedStyle : {}) }}>
                    {/* Four tabs don't fit icon + word on a phone: icons from sm up only. */}
                    <span className="hidden sm:inline-flex shrink-0">
                      {key === 'research' ? <Radar size={17} strokeWidth={2} aria-hidden style={{ color: 'var(--color-ink-label)' }} />
                        : key === 'reels' ? <Clapperboard size={17} strokeWidth={2} aria-hidden style={{ color: 'var(--color-ink-label)' }} />
                        : <WidgetIcon name={key} chip={28} glyph={17} />}
                    </span>
                    <span className="truncate">{label}</span>
                    {count !== undefined && <span className="text-xs text-gray-400" style={{ fontVariantNumeric: 'tabular-nums' }}>{count}</span>}
                  </button>
                );
              })}
            </div>
            <div style={{ display: socialTab === 'story' ? 'block' : 'none' }}>
              <StoryMakerCard active={openWidgets.has('socials') && socialTab === 'story'} />
            </div>
            <div style={{ display: socialTab === 'google' ? 'block' : 'none' }}>
              <GoogleReviewsCard active={openWidgets.has('socials') && socialTab === 'google'} onCount={setGooglePending} />
            </div>
            <div style={{ display: socialTab === 'research' ? 'block' : 'none' }}>
              <ResearchCard active={openWidgets.has('socials') && socialTab === 'research'} calendar={calendar} today={todayStr} onOpenStory={() => setSocialTab('story')} />
            </div>
            <div style={{ display: socialTab === 'reels' ? 'block' : 'none' }}>
              <ReelsCard active={openWidgets.has('socials') && socialTab === 'reels'} />
            </div>
          </Card>
        </div>

        </>)}

        {/* THE DOCUMENT — G'Day Tiger × Isola Di Capri stock tally (also the Isola login's only page, /document).
            Badge: + = Isola owes us, − = we owe Isola. Mounted always so the badge loads on open of the dashboard. */}
        <div style={{ display: openWidgets.has('document') ? 'block' : 'none' }}>
          <Card bare icon={<WidgetIcon name="document" chip={28} glyph={17} />} title="The Document" onCollapse={() => toggleWidget('document')}>
            <TheDocumentCard active={openWidgets.has('document')} onBalance={(b, clean) => { setDocBalance(b); setDocCleanLive(clean); }} tab={docTab} onTabChange={setDocTab} />
          </Card>
        </div>

        {/* COSTINGS — Coffee, Food, Ingredient Prices (each renders only when its tile is open) */}
        <CostingsCard costings={costings} ingredientPrices={ingredientPrices} priceDrift={priceDrift} marginReview={marginReview} paymentFees={paymentFees} recipeMap={recipeMap}
          open={{ costings: openWidgets.has('costings'), supplier: openWidgets.has('supplier') }}
          focus={costingFocus}
          supplierTab={isPartner ? 'prices' : supplierTab}
          supplierTop={isPartner ? null : (
            <div className="flex items-stretch gap-2 mb-4" role="tablist" aria-label="Suppliers">
              {([
                { key: 'prices', label: 'PRICES', icon: <WidgetIcon name="supplier" chip={28} glyph={17} />, count: supplierCount || undefined },
                { key: 'invoices', label: 'INVOICES', icon: <Receipt size={17} strokeWidth={2} aria-hidden style={{ color: 'var(--color-ink-label)' }} />, count: invoiceChecks || undefined },
              ] as const).map(({ key, label, icon, count }) => {
                const selected = supplierTab === key;
                return (
                  <button key={key} role="tab" aria-selected={selected} onClick={() => setSupplierTab(key)}
                    className="flex-1 basis-0 min-w-0 rounded-2xl flex items-center justify-center gap-2 px-2 text-sm font-semibold"
                    style={{ ...glassTileStyle, height: `${COSTING_TILE_H}px`, color: 'var(--color-ink-label)', fontFamily: 'var(--font-display)', letterSpacing: '0.04em',
                      ...(selected ? glassSelectedStyle : {}) }}>
                    {icon}
                    <span className="truncate">{label}</span>
                    {count !== undefined && <span className="text-xs text-gray-400" style={{ fontVariantNumeric: 'tabular-nums' }}>{count}</span>}
                  </button>
                );
              })}
            </div>
          )}
          supplierInvoices={isPartner ? null : <InvoicesCard active={openWidgets.has('supplier') && supplierTab === 'invoices'} onNeedsCheck={setInvoiceChecks} />}
          onCollapse={(k) => toggleWidget(k)}
          onChangedCount={setSupplierShifted}
          onIngredientsChanged={() => fetch('/api/ingredient-prices').then(r => r.json()).then(d => setIngredientPrices(d)).catch(() => {})} />

        </div>{/* end widget panels */}
        </BottomSheet>
      </div>

      {/* DELEGATE TOAST (mobile clipboard handoff) */}
      {delegateToast && (
        <div className="fixed inset-x-0 bottom-6 z-50 flex justify-center px-6 pointer-events-none">
          <div className="text-sm font-semibold px-5 py-3 rounded-2xl shadow-lg" style={{ background: 'var(--toast-fill)', color: 'white' }}>{delegateToast}</div>
        </div>
      )}
    </div>
  );
}