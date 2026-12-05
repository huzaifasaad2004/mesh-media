import { NextRequest, NextResponse } from 'next/server'
import { requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { getLeaveSettings } from '@/lib/leave'

export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  return NextResponse.json(await getLeaveSettings(serviceRole()))
}

/** PUT { annual_days, sick_days, weekend_days? } — the agency's default
 *  allowance per person per year (admins / team.manage). */
export async function PUT(req: NextRequest) {
  const auth = await requireRoles(['owner', 'admin'], 'team.manage')
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const annual = Math.round(Number(b.annual_days) * 2) / 2
  const sick = Math.round(Number(b.sick_days) * 2) / 2
  if (!(annual >= 0 && annual <= 365) || !(sick >= 0 && sick <= 365)) {
    return NextResponse.json({ error: 'Days must be between 0 and 365' }, { status: 400 })
  }
  const weekend = Array.isArray(b.weekend_days)
    ? Array.from(new Set(b.weekend_days.map(Number).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)))
    : undefined
  const { data, error } = await serviceRole(auth.user.id).from('leave_settings').upsert({
    id: 1, annual_days: annual, sick_days: sick, ...(weekend ? { weekend_days: weekend } : {}),
    updated_at: new Date().toISOString(), updated_by: auth.user.id,
  }).select('annual_days, sick_days, weekend_days').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'leave_settings', null, `annual ${annual}, sick ${sick}`)
  return NextResponse.json(data)
}
