import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { TRACKER_VIEWERS } from '@/lib/tracker'
import { attendanceFor } from '@/lib/attendance'
import { isIsoDate, todayDubai } from '@/lib/leave'

/** GET ?user=&from=&to= — one person's attendance per day (default: the last
 *  7 days). Managers+ can look at anyone; everyone else only themselves. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const sp = req.nextUrl.searchParams
  const user = sp.get('user') || auth.user.id
  if (user !== auth.user.id && !TRACKER_VIEWERS.includes(auth.role)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }
  const to = isIsoDate(sp.get('to')) ? sp.get('to')! : todayDubai()
  const fromParam = sp.get('from')
  const from = isIsoDate(fromParam) ? fromParam : new Date(Date.parse(`${to}T12:00:00Z`) - 6 * 86400_000).toISOString().slice(0, 10)
  if (from > to || Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 62 * 86400_000) {
    return NextResponse.json({ error: 'Pick up to two months' }, { status: 400 })
  }
  const data = await attendanceFor(serviceRole(), [user], from, to)
  const days = Array.from(data.get(user)?.values() ?? []).sort((a, b) => (a.day < b.day ? 1 : -1))
  const worked = days.reduce((s, d) => s + d.worked_seconds, 0)
  return NextResponse.json({ user_id: user, from, to, worked_seconds: worked, days })
}
