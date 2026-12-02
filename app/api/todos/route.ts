import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { notionTaskFetch } from '@/app/lib/taskStore';

const NOTION_API_KEY = process.env.NOTION_API_KEY;

export async function PATCH(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  const { blockId, checked } = await req.json();

  const res = await notionTaskFetch(`https://api.notion.com/v1/blocks/${blockId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${NOTION_API_KEY}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ to_do: { checked } }),
  });

  const data = await res.json();
  return NextResponse.json({ success: true, data });
}
