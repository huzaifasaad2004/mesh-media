import { NextResponse } from 'next/server'
import { requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { getGrowthSettings, cleanGrowthSettings, describeReward } from '@/lib/growthSettings'

export const dynamic = 'force-dynamic'

/** GET → growth settings (any staff — no money in here beyond the reward). */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const settings = await getGrowthSettings(serviceRole())
  return NextResponse.json({ settings, reward: describeReward(settings) })
}

/** PATCH → owner/admin only. */
export async function PATCH(req: Request) {
  const auth = await requireRoles(['owner', 'admin'])
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const clean = cleanGrowthSettings(body ?? {})
  if ('error' in clean) return NextResponse.json({ error: clean.error }, { status: 400 })
  if (!Object.keys(clean.row).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const db = serviceRole(auth.user.id)
  // Switching auto-onboarding back on starts the safety net from now — older
  // accepted quotes are never onboarded retroactively by the daily job.
  const current = await getGrowthSettings(db)
  const row: Record<string, unknown> = { id: 1, ...clean.row, updated_at: new Date().toISOString() }
  if (clean.row.onboarding_auto === true && !current.onboarding_auto) row.onboarding_auto_since = new Date().toISOString()
  const { error } = await db.from('growth_settings').upsert(row, { onConflict: 'id' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const settings = await getGrowthSettings(db)
  return NextResponse.json({ settings, reward: describeReward(settings) })
}
