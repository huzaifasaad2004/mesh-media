import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { syncAdAccount, DAILY_DAYS, type AdAccountRow } from '@/lib/adsHub'
import { detectAdFatigue } from '@/lib/adFatigue'

export const runtime = 'nodejs'
export const maxDuration = 300

/** Daily: refresh Mesh's own ad accounts (last week of numbers + creatives)
 *  and upsert this month's (and, early in a month, last month's) ad-spend
 *  expense. Nothing connected yet → nothing to do. */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: accounts, error } = await db.from('ad_accounts').select('*').neq('status', 'paused')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const out = []
  for (const a of accounts ?? []) {
    out.push(await syncAdAccount(db, a as AdAccountRow, DAILY_DAYS)
      .then((r) => ({ id: a.id, ...r }))
      .catch((e) => ({ id: a.id, error: e instanceof Error ? e.message : 'failed' })))
  }
  // Creative fatigue check on the fresh numbers (warns owner/managers once per ad).
  const fatigue = await detectAdFatigue(db).catch((e) => ({ error: e instanceof Error ? e.message : 'fatigue check failed' }))
  return NextResponse.json({ success: true, accounts: out, fatigue })
}
