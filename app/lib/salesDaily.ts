// Daily net sales (Square, ex-GST, ex-tips) from the rolling `sales_daily` Notion block
// (last ~180 days, written by apps-script/SalesDaily.js). Older days: SALES_NET_HISTORY.
// Shared by /api/roster-check and /api/busy-weeks.

const NOTION_API_KEY = process.env.NOTION_API_KEY;
const NOTION_PAGE_ID = '3403c99c0e858113a941c2118b3cdef9';

// Net sales per day from the rolling `sales_daily` Notion block (last ~180 days).
export async function readSalesDaily(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let blocks: any[] = [];
    let cursor: string | undefined;
    do {
      const res = await fetch(
        `https://api.notion.com/v1/blocks/${NOTION_PAGE_ID}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`,
        { headers: { Authorization: `Bearer ${NOTION_API_KEY}`, 'Notion-Version': '2022-06-28' }, cache: 'no-store' },
      );
      const data = await res.json();
      blocks = blocks.concat(data.results || []);
      cursor = data.has_more ? data.next_cursor : undefined;
    } while (cursor);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const textOf = (b: any) => (b.code?.rich_text || []).map((r: any) => r.plain_text).join('');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const block = blocks.find((b: any) => b.type === 'code' && textOf(b).includes('"sales_daily"'));
    if (!block) return map;
    const payload = JSON.parse(textOf(block));
    for (const d of payload.days || []) if (d?.date && typeof d.net === 'number') map.set(d.date, d.net);
  } catch {
    // Fail soft — the seeded history still covers last summer.
  }
  return map;
}

