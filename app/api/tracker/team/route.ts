import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { activityPct, dubaiDayRange, TRACKER_VIEWERS } from '@/lib/tracker'
import { attendanceFor } from '@/lib/attendance'
import { getHolidays } from '@/lib/leave'

/** Everyone's day at a glance (managers+): working now, hours, activity.
 *  Others get just themselves. ?date=YYYY-MM-DD */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const canSeeAll = TRACKER_VIEWERS.includes(auth.role)
  const { day, start, end } = dubaiDayRange(req.nextUrl.searchParams.get('date'))
  const db = serviceRole()
  let peopleQ = db.from('profiles').select('id, full_name, email, avatar_url, role').in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null).order('full_name')
  if (!canSeeAll) peopleQ = peopleQ.eq('id', auth.user.id)
  const [{ data: people }, { data: blocks }, { data: status }] = await Promise.all([
    peopleQ,
    db.from('tracker_blocks').select('user_id, tracked_seconds, active_seconds, block_start').is('deleted_at', null).gte('block_start', start).lt('block_start', end),
    db.from('tracker_status').select('user_id, last_seen_at, tracking, app_version, platform, screen_permission'),
  ])
  const byUser = new Map<string, { tracked: number; active: number; first: string | null; last: string | null }>()
  for (const b of blocks ?? []) {
    const u = byUser.get(b.user_id) ?? { tracked: 0, active: 0, first: null, last: null }
    u.tracked += b.tracked_seconds; u.active += Math.min(b.active_seconds, b.tracked_seconds)
    if (!u.first || b.block_start < u.first) u.first = b.block_start
    if (!u.last || b.block_start > u.last) u.last = b.block_start
    byUser.set(b.user_id, u)
  }
  const st = new Map((status ?? []).map((s) => [s.user_id, s]))
  // Attendance (in / out / worked, incl. timer entries) and who's on leave.
  const ids = (people ?? []).map((p) => p.id)
  const [attendance, holidays] = await Promise.all([
    ids.length ? attendanceFor(db, ids, day, day).catch(() => null) : Promise.resolve(null),
    getHolidays(db, day, day).catch(() => []),
  ])
  const now = Date.now()
  return NextResponse.json({
    day, holiday: holidays[0]?.name ?? null, can_see_all: canSeeAll, me: auth.user.id, can_delete_any: ['owner', 'admin'].includes(auth.role),
    people: (people ?? []).map((p) => {
      const u = byUser.get(p.id); const s = st.get(p.id); const a = attendance?.get(p.id)?.get(day)
      const online = !!s && now - Date.parse(s.last_seen_at) < 3 * 60_000
      return {
        id: p.id, name: p.full_name || p.email, avatar_url: p.avatar_url, role: p.role,
        tracked_seconds: u?.tracked ?? 0, active_pct: u ? activityPct(u.active, u.tracked) : null,
        first_block: u?.first ?? null, last_block: u?.last ?? null,
        working_now: online && !!s?.tracking, tracker_online: online, has_tracker: !!s,
        last_seen_at: s?.last_seen_at ?? null, screen_permission: s?.screen_permission ?? null, platform: s?.platform ?? null,
        on_leave: a?.leave ?? null,
        attendance: a ? { first_in: a.first_in, last_out: a.last_out, worked_seconds: a.worked_seconds, running: a.running } : null,
      }
    }),
  })
}
