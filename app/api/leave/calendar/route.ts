import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { LEAVE_APPROVERS, getHolidays, getLeaveSettings, todayDubai } from '@/lib/leave'

/** GET ?month=YYYY-MM — the team calendar: who's off and public holidays.
 *  Everyone on the team sees who's away (so they can plan); the kind of leave
 *  (e.g. sick) and pending requests are only shown to managers and to the
 *  person themself. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const param = req.nextUrl.searchParams.get('month')
  const month = param && /^\d{4}-(0[1-9]|1[0-2])$/.test(param) ? param : todayDubai().slice(0, 7)
  const [y, m] = month.split('-').map(Number)
  const from = `${month}-01`
  const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  const isApprover = LEAVE_APPROVERS.includes(auth.role)

  const db = serviceRole()
  const [settings, holidays, { data: rows, error }, { data: people }] = await Promise.all([
    getLeaveSettings(db),
    getHolidays(db, from, to),
    db.from('leave_requests').select('id, user_id, type, start_date, end_date, start_half, end_half, days, status')
      .in('status', ['approved', 'pending']).lte('start_date', to).gte('end_date', from).order('start_date'),
    db.from('profiles').select('id, full_name, email, avatar_url')
      .in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null).order('full_name'),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  const entries = (rows ?? [])
    .filter((r) => r.status === 'approved' || isApprover || r.user_id === auth.user.id)
    .map((r) => {
      const detail = isApprover || r.user_id === auth.user.id
      return { ...r, type: detail ? r.type : null, days: detail ? r.days : null }
    })
  const onCalendar = new Set(entries.map((e) => e.user_id))
  return NextResponse.json({
    month, from, to, me: auth.user.id, weekend_days: settings.weekend_days, holidays,
    people: (people ?? []).filter((p) => onCalendar.has(p.id)).map((p) => ({ id: p.id, name: p.full_name || p.email, avatar_url: p.avatar_url })),
    entries,
  })
}
