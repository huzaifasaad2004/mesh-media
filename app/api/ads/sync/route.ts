import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { syncAdAccount, DAILY_DAYS, type AdAccountRow } from '@/lib/adsHub'
import { detectAdFatigue } from '@/lib/adFatigue'

export const runtime = 'nodejs'
export const maxDuration = 300

/** "Sync now" (managers): refresh the last week from Meta for every connected
 *  account (or one: { accountId }). Body may set { days } up to 90. */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const days = Math.min(90, Math.max(1, Number(b.days) || DAILY_DAYS))
  const db = serviceRole()
  let q = db.from('ad_accounts').select('*').neq('status', 'paused')
  if (typeof b.accountId === 'string') q = q.eq('id', b.accountId)
  const { data: accounts, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!accounts?.length) return NextResponse.json({ error: 'No ad account connected yet' }, { status: 400 })
  const results = []
  for (const a of accounts) {
    results.push(await syncAdAccount(db, a as AdAccountRow, days, auth.user.id)
      .then((r) => ({ account: a.name, ...r }))
      .catch((e) => ({ account: a.name, error: e instanceof Error ? e.message : 'Sync failed' })))
  }
  const fatigue = await detectAdFatigue(db).catch(() => null)
  return NextResponse.json({ results, fatigue })
}
