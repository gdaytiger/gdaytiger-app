import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/app/lib/auth';
import { readOsBlocks } from '@/app/lib/osBlocks';

// Socials → Research: the weekly research agents' latest results.
//   research_sales   — apps-script/ResearchSales.js (Sales Movers, Mondays 5am via Scheduler.gs)
//   research_reviews — apps-script-gbp/GbpResearch.js (Review Miner, Mondays ~5am)
//   research_search  — apps-script-gbp/GbpSearchTerms.js (Search Terms, Mondays ~5am)
// "What's On" is worked out in the browser from the Calendar feed — no block.
export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;
  try {
    const b = await readOsBlocks(['research_sales', 'research_reviews', 'research_search']);
    return NextResponse.json({ sales: b.research_sales, reviews: b.research_reviews, search: b.research_search }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
