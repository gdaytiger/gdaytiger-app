/* eslint-disable @typescript-eslint/no-explicit-any */
// ─────────────────────────────────────────────────────────────────────────────
// Supabase task store — Daily To Do data, off Notion (Dec 2026).
//
// Switched on with TASKS_BACKEND=supabase (+ SUPABASE_URL, SUPABASE_SECRET_KEY).
// Off (default) = everything still goes to Notion exactly as before.
//
// How it plugs in: TigerOS's task code talks the Notion *block* API (day pages,
// task blocks, child to_dos). Rather than rewrite every route at once, this file
// answers those same block calls from Supabase:
//   GET    /blocks/<day page>/children   → that weekday's tasks as blocks, under category headings
//   PATCH  /blocks/<day page>/children   → insert task(s)
//   GET    /blocks/<task>                → the task as a block
//   PATCH  /blocks/<task>                → rename / pin / unpin / reschedule (text with prefix codes)
//   DELETE /blocks/<task|subtask>        → soft-delete task / delete subtask
//   GET    /blocks/<task>/children       → subtasks as to_do blocks
//   PATCH  /blocks/<task>/children       → add subtask(s)
//   PATCH  /blocks/<subtask>             → tick / rename subtask
// Anything else (project pages, Shopping List, OS page, costings…) falls through to Notion.
//
// Data is stored as real columns (repeats / weekday / on_date / week_parity …). The old
// prefix codes ([F2], [MD:25], [STICKY:date:project] …) only exist in transit, so the
// existing parser keeps working. Phase 2 replaces this shim with native queries.
// ─────────────────────────────────────────────────────────────────────────────

export const TASKS_ON_SUPABASE = process.env.TASKS_BACKEND === 'supabase';

const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SECRET_KEY || '';

// Same ids as DAY_PAGES in dayTasks.ts (kept local to avoid an import cycle).
const DAY_PAGE_IDS: Record<string, number> = {
  '3403c99c0e8581fa80d7ef629e63aa9c': 0,
  '3403c99c0e858139bd34e9f3873dc7ef': 1,
  '3403c99c0e858133bb31f63559b18716': 2,
  '3403c99c0e85814fab17e09b32693999': 3,
  '3403c99c0e8581a39fd1e3587887a1e0': 4,
  '3403c99c0e858192bfa7d94c8189fe3c': 5,
  '3403c99c0e8581b3a01dc82031df8f09': 6,
};
// Notion pages TigerOS hits constantly that are never tasks — skip the Supabase lookup.
const KNOWN_NOTION_IDS = new Set([
  '3403c99c0e858113a941c2118b3cdef9', // OS page (checked-state, order, context, data blocks)
  '3683c99c0e8581c7b19cc2eec6b27b47', // Shopping List
  'f7712afe4c7247d7b1690f2e1ecc1a0d', // Projects DB
]);

export const CATEGORY_ORDER = ['ORDER', 'ADMIN', 'STAFF', 'MAINTENANCE', 'MERCHANDISE', 'PERSONAL', 'COSTING', 'PAYROLL'];

type Repeats = 'weekly' | 'fortnightly' | 'monthly_first_week' | 'monthly_day' | 'once' | 'pinned' | 'daily' | 'carry';
type TaskRow = {
  id: string; title: string; category: string; repeats: Repeats;
  weekday: number | null; day_of_month: number | null; week_parity: 'odd' | 'even' | null;
  on_date: string | null; notes: string | null; notion_project_id: string | null;
  sort_order: number; deleted_at: string | null;
};
type SubtaskRow = { id: string; task_id: string; title: string; done: boolean; for_date: string | null; sort_order: number };

const norm = (id: string) => id.replace(/-/g, '').toLowerCase();
const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

// ── Supabase REST ────────────────────────────────────────────────────────────
export async function sb(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<any> {
  if (!SB_URL || !SB_KEY) throw new Error('Supabase not configured (SUPABASE_URL / SUPABASE_SECRET_KEY)');
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
      method: init.method || 'GET',
      headers: {
        apikey: SB_KEY,
        'Content-Type': 'application/json',
        Prefer: init.prefer ?? 'return=representation',
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      cache: 'no-store',
    });
    if (res.ok) {
      const txt = await res.text();
      return txt ? JSON.parse(txt) : null;
    }
    if (attempt === 0 && (res.status >= 500 || res.status === 429)) { await new Promise(r => setTimeout(r, 400)); continue; }
    throw new Error(`Supabase ${init.method || 'GET'} ${path.split('?')[0]} → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}

// ── Prefix codes ⇄ columns ───────────────────────────────────────────────────
const STICKY_RE = /^\[STICKY(?::(\d{4}-\d{2}-\d{2}))?(?::([0-9a-fA-F-]{32,36}))?\]\s*/;

export function encodeTask(r: TaskRow): string {
  switch (r.repeats) {
    case 'fortnightly': return `[${r.week_parity === 'even' ? 'F2' : 'F'}] ${r.title}`;
    case 'monthly_first_week': return `[M] ${r.title}`;
    case 'monthly_day': return `[MD:${r.day_of_month}] ${r.title}`;
    case 'once': return `[${r.on_date}] ${r.title}`;
    case 'daily': return `[D] ${r.title}`;
    case 'carry': return `[CARRY] ${r.title}`;
    case 'pinned': return `[STICKY${r.on_date ? `:${r.on_date}` : ''}${r.notion_project_id ? `:${r.notion_project_id}` : ''}] ${r.title}`;
    default: return r.title;
  }
}

// Text as the old code writes it → column values. Weekday is decided by the caller.
export function decodeTask(raw: string): Partial<TaskRow> {
  const t = raw.trim();
  let m: RegExpMatchArray | null;
  const blank = { day_of_month: null, week_parity: null, on_date: null } as const;
  if ((m = t.match(/^\[(\d{4}-\d{2}-\d{2})\]\s*/))) return { ...blank, repeats: 'once', on_date: m[1], title: t.slice(m[0].length) };
  if (t.startsWith('[F2]')) return { ...blank, repeats: 'fortnightly', week_parity: 'even', title: t.slice(4).trim() };
  if (t.startsWith('[F]')) return { ...blank, repeats: 'fortnightly', week_parity: 'odd', title: t.slice(3).trim() };
  if (t.startsWith('[D]')) return { ...blank, repeats: 'daily', title: t.slice(3).trim() };
  if ((m = t.match(/^\[MD:(\d{1,2})\]\s*/))) return { ...blank, repeats: 'monthly_day', day_of_month: Number(m[1]), title: t.slice(m[0].length) };
  if (t.startsWith('[M]')) return { ...blank, repeats: 'monthly_first_week', title: t.slice(3).trim() };
  if (t.startsWith('[CARRY]')) return { ...blank, repeats: 'carry', title: t.slice(7).trim() };
  if ((m = t.match(STICKY_RE))) return { ...blank, repeats: 'pinned', on_date: m[1] || null, notion_project_id: m[2] || null, title: t.slice(m[0].length) };
  return { ...blank, repeats: 'weekly', notion_project_id: null, title: t };
}

const DATED_SUB_RE = /^\[(\d{4}-\d{2}-\d{2})\]\s*/;
const subText = (s: SubtaskRow) => (s.for_date ? `[${s.for_date}] ` : '') + s.title;
function decodeSub(raw: string): { title: string; for_date: string | null } {
  const m = raw.trim().match(DATED_SUB_RE);
  return m ? { title: raw.trim().slice(m[0].length), for_date: m[1] } : { title: raw.trim(), for_date: null };
}

// ── Notion-shaped blocks ─────────────────────────────────────────────────────
const rt = (s: string) => [{ type: 'text', text: { content: s }, plain_text: s }];
const taskBlock = (r: TaskRow, hasChildren: boolean) => ({
  object: 'block', id: r.id, type: 'bulleted_list_item', has_children: hasChildren, archived: !!r.deleted_at,
  bulleted_list_item: { rich_text: rt(encodeTask(r)) },
});
const subBlock = (s: SubtaskRow) => ({
  object: 'block', id: s.id, type: 'to_do', has_children: false, archived: false,
  to_do: { rich_text: rt(subText(s)), checked: s.done },
});
const headingId = (cat: string, wd: number) => `heading-${cat}-${wd}`;
const list = (results: unknown[]) => ({ object: 'list', results, has_more: false, next_cursor: null });

function richTextOf(body: any): string | null {
  const b = body?.bulleted_list_item || body?.to_do;
  if (!b?.rich_text) return null;
  return b.rich_text.map((r: any) => r.plain_text ?? r.text?.content ?? '').join('');
}

// ── Reads ────────────────────────────────────────────────────────────────────
async function dayPageBlocks(weekday: number) {
  const rows: TaskRow[] = await sb(
    `tasks?deleted_at=is.null&or=(weekday.eq.${weekday},repeats.in.(monthly_day,daily))&order=sort_order.asc,created_at.asc`);
  const withKids = new Set<string>();
  if (rows.length) {
    const subs: { task_id: string }[] = await sb(`subtasks?select=task_id&task_id=in.(${rows.map(r => r.id).join(',')})`);
    subs.forEach(s => withKids.add(s.task_id));
  }
  const cats = [...CATEGORY_ORDER, ...[...new Set(rows.map(r => r.category))].filter(c => !CATEGORY_ORDER.includes(c))];
  const blocks: unknown[] = [];
  for (const cat of cats) {
    // Every heading is always emitted (empty ones are dropped by the parser) so
    // add-task can always find the section to insert under.
    blocks.push({ object: 'block', id: headingId(cat, weekday), type: 'heading_2', has_children: false, heading_2: { rich_text: rt(cat) } });
    for (const r of rows.filter(x => x.category === cat)) blocks.push(taskBlock(r, withKids.has(r.id)));
  }
  return list(blocks);
}

async function kindOf(id: string): Promise<'task' | 'subtask' | null> {
  if (!UUID_RE.test(id) || KNOWN_NOTION_IDS.has(norm(id))) return null;
  const rows: { kind: 'task' | 'subtask' }[] = await sb(`item_kinds?select=kind&id=eq.${id}`);
  return rows[0]?.kind ?? null;
}

const getTask = async (id: string): Promise<TaskRow | null> => (await sb(`tasks?id=eq.${id}`))[0] ?? null;
const melbDow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Melbourne' })).getDay();
const needsWeekday = (r: Repeats) => r === 'weekly' || r === 'fortnightly' || r === 'monthly_first_week';

// ── Writes ───────────────────────────────────────────────────────────────────
async function insertTasks(weekday: number, children: any[], after?: string) {
  let category = 'ADMIN';
  if (after) {
    const h = after.match(/^heading-(.+)-\d$/);
    if (h) category = h[1];
    else if (UUID_RE.test(after)) category = (await getTask(after))?.category || category;
  }
  const rows = children.map((c, i) => {
    const d = decodeTask(richTextOf(c) || '');
    const wd = d.repeats === 'once' && d.on_date ? new Date(`${d.on_date}T00:00:00Z`).getUTCDay() : weekday;
    return { ...d, category, weekday: d.repeats === 'monthly_day' || d.repeats === 'daily' ? null : wd, sort_order: Math.floor(Date.now() / 1000) + i };
  }).filter(r => r.title);
  if (!rows.length) return list([]);
  const created: TaskRow[] = await sb('tasks', { method: 'POST', body: rows });
  return list(created.map(r => taskBlock(r, false)));
}

async function insertSubtasks(taskId: string, children: any[]) {
  const base = Math.floor(Date.now() / 1000);
  const rows = children.map((c, i) => ({ task_id: taskId, ...decodeSub(richTextOf(c) || ''), done: !!c?.to_do?.checked, sort_order: base + i }))
    .filter(r => r.title);
  if (!rows.length) return list([]);
  const created: SubtaskRow[] = await sb('subtasks', { method: 'POST', body: rows });
  return list(created.map(subBlock));
}

async function patchTask(id: string, body: any) {
  if (body?.archived === true || body?.in_trash === true) return deleteItem(id, 'task');
  const text = richTextOf(body);
  const cur = await getTask(id);
  if (!cur) return { object: 'error', status: 404, message: 'Task not found' };
  if (text === null) return taskBlock(cur, false);
  const d = decodeTask(text);
  const patch: Partial<TaskRow> = { ...d };
  // Unpin / reschedule keeps the task on the weekday it lived on.
  if (needsWeekday(d.repeats!) && cur.weekday === null) patch.weekday = melbDow();
  if (d.repeats === 'once' && d.on_date) patch.weekday = new Date(`${d.on_date}T00:00:00Z`).getUTCDay();
  if (d.repeats === 'pinned' && !d.notion_project_id && cur.repeats === 'pinned') patch.notion_project_id = cur.notion_project_id;
  if (d.repeats !== 'pinned') patch.notion_project_id = null;
  const [row]: TaskRow[] = await sb(`tasks?id=eq.${id}`, { method: 'PATCH', body: patch });
  return taskBlock(row, false);
}

async function patchSubtask(id: string, body: any) {
  const patch: Partial<SubtaskRow> = {};
  if (typeof body?.to_do?.checked === 'boolean') patch.done = body.to_do.checked;
  const text = richTextOf(body);
  if (text !== null) Object.assign(patch, decodeSub(text));
  if (body?.archived === true || body?.in_trash === true) return deleteItem(id, 'subtask');
  const [row]: SubtaskRow[] = Object.keys(patch).length
    ? await sb(`subtasks?id=eq.${id}`, { method: 'PATCH', body: patch })
    : await sb(`subtasks?id=eq.${id}`);
  return row ? subBlock(row) : { object: 'error', status: 404, message: 'Subtask not found' };
}

async function deleteItem(id: string, kind: 'task' | 'subtask') {
  if (kind === 'task') await sb(`tasks?id=eq.${id}`, { method: 'PATCH', body: { deleted_at: new Date().toISOString() }, prefer: 'return=minimal' });
  else await sb(`subtasks?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' });
  return { object: 'block', id, archived: true };
}

// ── Router ───────────────────────────────────────────────────────────────────
// Returns the Notion-shaped JSON when the call is a Supabase task call, or
// undefined when it should go to Notion as normal.
export async function taskApi(path: string, method = 'GET', body?: any): Promise<any | undefined> {
  if (!TASKS_ON_SUPABASE) return undefined;
  const m = path.match(/^\/blocks\/([^/?]+)(\/children)?(?:\?.*)?$/);
  if (!m) return undefined;
  const [, id, children] = m;
  const M = method.toUpperCase();

  const weekday = DAY_PAGE_IDS[norm(id)];
  if (weekday !== undefined) {
    if (!children) return undefined; // the page object itself stays in Notion
    if (M === 'GET') return dayPageBlocks(weekday);
    if (M === 'PATCH') return insertTasks(weekday, body?.children || [], body?.after);
    return undefined;
  }

  const kind = await kindOf(id);
  if (!kind) return undefined;
  if (children) {
    if (kind !== 'task') return list([]);
    if (M === 'GET') {
      const subs: SubtaskRow[] = await sb(`subtasks?task_id=eq.${id}&order=sort_order.asc,created_at.asc`);
      return list(subs.map(subBlock));
    }
    if (M === 'PATCH') return insertSubtasks(id, body?.children || []);
    return undefined;
  }
  if (M === 'DELETE') return deleteItem(id, kind);
  if (M === 'GET') {
    if (kind === 'task') { const r = await getTask(id); return r ? taskBlock(r, false) : undefined; }
    const [s]: SubtaskRow[] = await sb(`subtasks?id=eq.${id}`);
    return s ? subBlock(s) : undefined;
  }
  if (M === 'PATCH') return kind === 'task' ? patchTask(id, body) : patchSubtask(id, body);
  return undefined;
}

// Drop-in for fetch() on api.notion.com URLs: answers task calls from Supabase,
// passes everything else straight to Notion.
export async function notionTaskFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (TASKS_ON_SUPABASE && url.startsWith('https://api.notion.com/v1/blocks/')) {
    const path = url.slice('https://api.notion.com/v1'.length);
    let body: any;
    try { body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
    try {
      const out = await taskApi(path, init.method || 'GET', body);
      if (out !== undefined) {
        const status = out?.object === 'error' ? (out.status || 400) : 200;
        return new Response(JSON.stringify(out), { status, headers: { 'Content-Type': 'application/json' } });
      }
    } catch (e) {
      console.error('taskStore:', e);
      return new Response(JSON.stringify({ object: 'error', status: 502, message: String(e) }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    }
  }
  return fetch(url, init);
}

// ── Checked state (ticks / moves / dismissals) ──────────────────────────────
export async function sbGetCheckedState(cutoff: string): Promise<Record<string, string[]>> {
  // Keys are "YYYY-MM-DD…" or "_…" — "_" sorts above digits, so one >= filter keeps both.
  const rows: { key: string; item_id: string }[] = await sb(`checks?select=key,item_id&key=gte.${encodeURIComponent(cutoff)}&order=created_at.asc`);
  const state: Record<string, string[]> = {};
  for (const r of rows) (state[r.key] ||= []).push(r.item_id);
  return state;
}

export async function sbSetChecked(key: string, ids: string[], checked: boolean): Promise<void> {
  if (!ids.length) return;
  if (checked) {
    await sb('checks?on_conflict=key,item_id', { method: 'POST', body: ids.map(item_id => ({ key, item_id })), prefer: 'resolution=ignore-duplicates,return=minimal' });
  } else {
    await sb(`checks?key=eq.${encodeURIComponent(key)}&item_id=in.(${ids.map(i => `"${i}"`).join(',')})`, { method: 'DELETE', prefer: 'return=minimal' });
  }
}
