import { NextRequest, NextResponse } from 'next/server'
import { requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { getHolidays, isIsoDate, todayDubai } from '@/lib/leave'

/** GET ?year= — public holidays (whole team). */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const year = Number(req.nextUrl.searchParams.get('year')) || Number(todayDubai().slice(0, 4))
  return NextResponse.json({ year, holidays: await getHolidays(serviceRole(), `${year}-01-01`, `${year}-12-31`) })
}

/** POST { day, name } — add or rename a holiday (admins / team.manage).
 *  Requests already made aren't recounted; approvers see the new day. */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(['owner', 'admin'], 'team.manage')
  if ('res' in auth) return auth.res
  const { day, name } = await req.json().catch(() => ({}))
  const label = typeof name === 'string' ? name.trim().slice(0, 120) : ''
  if (!isIsoDate(day) || !label) return NextResponse.json({ error: 'Date and name are required' }, { status: 400 })
  const { data, error } = await serviceRole(auth.user.id).from('public_holidays')
    .upsert({ day, name: label }, { onConflict: 'day' }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'public_holiday', data.id, `${day} · ${label}`)
  return NextResponse.json(data)
}

/** DELETE ?id= */
export async function DELETE(req: NextRequest) {
  const auth = await requireRoles(['owner', 'admin'], 'team.manage')
  if ('res' in auth) return auth.res
  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const { data } = await db.from('public_holidays').select('day, name').eq('id', id).maybeSingle()
  const { error } = await db.from('public_holidays').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'public_holiday', id, data ? `${data.day} · ${data.name}` : null)
  return NextResponse.json({ success: true })
}
