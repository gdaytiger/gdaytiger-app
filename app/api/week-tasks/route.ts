import { NextRequest, NextResponse } from 'next/server';
import { DAY_PAGES, parseDayTaskBlocks, formatYMD, ParsedTask, shapeSubtasks } from '@/app/lib/dayTasks';
import { melbNowDate } from '@/app/lib/melbTime';
import { notionTaskFetch } from '@/app/lib/taskStore';

const NOTION_API_KEY = process.env.NOTION_API_KEY;

async function getTasksForDay(dateStr: string, todayStr: string): Promise<ParsedTask[]> {
  const [year, month, day] = dateStr.split('-').map(Number);
  const renderDate = new Date(year, month - 1, day);
  const pageId = DAY_PAGES[renderDate.getDay()];

  const res = await notionTaskFetch(`https://api.notion.com/v1/blocks/${pageId}/children?page_size=100`, {
    headers: {
      Authorization: `Bearer ${NOTION_API_KEY}`,
      'Notion-Version': '2022-06-28',
    },
    cache: 'no-store',
  });
  const data = await res.json();
  const tasks = parseDayTaskBlocks(data.results || [], { renderDate, todayStr });
  // Attach child to_dos as `subtasks` (same as /api/dashboard does for today) —
  // without this, subtasks added while viewing another day saved to Notion but
  // never rendered in the week view.
  await Promise.all(tasks.filter(t => t.hasChildren).map(async t => {
    const kr = await notionTaskFetch(`https://api.notion.com/v1/blocks/${t.id}/children?page_size=50`, {
      headers: { Authorization: `Bearer ${NOTION_API_KEY}`, 'Notion-Version': '2022-06-28' },
      cache: 'no-store',
    });
    const kids = await kr.json();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    t.subtasks = shapeSubtasks(kids.results || [], dateStr, todayStr);
  }));
  return tasks;
}

// ?date=YYYY-MM-DD returns just that one day (any date) — used by the Calendar widget
// when you tap into a day. No param: the usual 7 days from today.
export async function GET(req: NextRequest) {
  const melbNow = melbNowDate();
  const todayStr = formatYMD(melbNow);
  const one = req.nextUrl.searchParams.get('date');

  const dateStrs = one && /^\d{4}-\d{2}-\d{2}$/.test(one) ? [one] : Array.from({ length: 7 }, (_, i) =>
    formatYMD(new Date(melbNow.getTime() + i * 24 * 60 * 60 * 1000))
  );

  const taskArrays = await Promise.all(dateStrs.map(d => getTasksForDay(d, todayStr)));

  // Persistent [STICKY] tasks are intentionally NOT injected here — they live only
  // on the current day (rolling forward until ticked), so they're counted via the
  // dashboard's daily list, not pre-populated across future days.
  const days: Record<string, { count: number; tasks: ParsedTask[] }> = {};
  dateStrs.forEach((dateStr, i) => {
    const tasks = taskArrays[i];
    const count = tasks.filter(t => !t.id.startsWith('header-')).length;
    days[dateStr] = { count, tasks };
  });

  return NextResponse.json(
    { days },
    { headers: { 'Cache-Control': 's-maxage=30, stale-while-revalidate=60' } }
  );
}
