import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireCronOrManager } from '@/lib/cron'
import { getClientInsights, syncOrganicPosts } from '@/lib/contentEngine/performance'
import { tagBatch } from '@/lib/contentEngine/footage'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * Daily (vercel.json, 23:00 UTC = 03:00 Dubai):
 *  1. organic Instagram (+ Facebook where allowed) post numbers → social_posts,
 *     matched to content items; "what's working" bullets refreshed for
 *     clients whose numbers changed (≤ 10 Gemini calls);
 *  2. Find-footage backfill: tag up to 20 images / videos (free-tier pace).
 */
async function run(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const started = Date.now()
  const db = serviceRole()

  const sync = await syncOrganicPosts(db).catch((e) => [{ client_id: '', account: null, posts: 0, matched: 0, error: e instanceof Error ? e.message : 'sync failed' }])
  const changed = Array.from(new Set(sync.filter((s) => s.posts > 0).map((s) => s.client_id))).slice(0, 10)
  for (const clientId of changed) await getClientInsights(db, clientId).catch(() => null)

  // Leave the rest of the 5-minute budget for footage (≈ 6–10 s per item).
  const budget = Math.max(0, Math.floor((240_000 - (Date.now() - started)) / 9_000))
  const footage = budget > 0 ? await tagBatch(db, { limit: Math.min(20, budget), delayMs: 2000 }).catch((e) => ({ error: e instanceof Error ? e.message : 'tagging failed' })) : { skipped_for_time: true }

  return NextResponse.json({ ok: true, sync, insights_refreshed: changed.length, footage, ms: Date.now() - started })
}

export const GET = run
export const POST = run
