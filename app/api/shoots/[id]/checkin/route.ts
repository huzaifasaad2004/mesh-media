import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireStaff, serviceRole } from '@/lib/apiAuth'
import { idempotent } from '@/lib/idempotency'
import { notifyUsers, staffIds } from '@/lib/notify'
import { CHECKIN_RADIUS_M, clientTime, distanceM, dubaiTime, fmtDistance, shootAccess, withinCheckIn } from '@/lib/shoots'

/**
 * "I'm here" — crew check-in. Body: { lat?, lng?, accuracy?, at? }.
 *  - With a location and a pinned shoot: must be within 300 m of the pin
 *    (plus up to 150 m for the phone's GPS accuracy), otherwise refused
 *    with how far away they are.
 *  - Without a location (permission off) or with no pin: accepted but
 *    marked unverified, so managers can see it wasn't confirmed.
 *  - `at` = when they tapped it offline (replayed later, ≤ 24 h).
 * The first check-in counts; repeats return it unchanged. The planner and
 * managers get a quiet in-app/phone notification.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  const { shoot } = access
  if (!access.isCrew) return NextResponse.json({ error: 'You’re not on the crew for this shoot' }, { status: 403 })
  if (shoot.status === 'cancelled') return NextResponse.json({ error: 'This shoot was cancelled' }, { status: 409 })

  return idempotent(req, auth.user.id, 'shoots:checkin', async () => {
    const b = await req.json().catch(() => ({}))
    const db = serviceRole(auth.user.id)
    const { data: existing } = await db.from('shoot_crew').select('*').eq('shoot_id', shoot.id).eq('user_id', auth.user.id).maybeSingle()
    if (existing?.checked_in_at) return NextResponse.json({ ...existing, already: true })

    const lat = typeof b.lat === 'number' && Math.abs(b.lat) <= 90 ? b.lat : null
    const lng = typeof b.lng === 'number' && Math.abs(b.lng) <= 180 ? b.lng : null
    const accuracy = typeof b.accuracy === 'number' && b.accuracy >= 0 ? Math.round(Math.min(b.accuracy, 100000)) : null
    const at = clientTime(b.at) ?? new Date()

    // Not earlier than 12 hours before the call (a check-in for the wrong day).
    if (at.getTime() < Date.parse(shoot.call_at) - 12 * 3600_000) {
      return NextResponse.json({ error: `Check-in opens on the shoot day (call ${dubaiTime(shoot.call_at)})` }, { status: 409 })
    }

    let distance: number | null = null
    let verified = false
    if (lat !== null && lng !== null && shoot.lat != null && shoot.lng != null) {
      distance = Math.round(distanceM({ lat, lng }, { lat: shoot.lat, lng: shoot.lng }))
      if (!withinCheckIn(distance, accuracy)) {
        return NextResponse.json({
          error: `You’re ${fmtDistance(distance)} from the location — check in when you’re within ${CHECKIN_RADIUS_M} m.`,
          distance_m: distance,
        }, { status: 422 })
      }
      verified = true
    }

    const { data, error } = await db.from('shoot_crew').update({
      checked_in_at: at.toISOString(), check_in_lat: lat, check_in_lng: lng,
      check_in_accuracy_m: accuracy, check_in_distance_m: distance, check_in_verified: verified,
    }).eq('shoot_id', shoot.id).eq('user_id', auth.user.id).is('checked_in_at', null).select('*').maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    if (!data) {
      const { data: again } = await db.from('shoot_crew').select('*').eq('shoot_id', shoot.id).eq('user_id', auth.user.id).maybeSingle()
      return NextResponse.json({ ...again, already: true })
    }

    // Tell the planner (and managers when nobody planned it) — no email.
    const { data: me } = await db.from('profiles').select('full_name').eq('id', auth.user.id).maybeSingle()
    const late = at.getTime() > Date.parse(shoot.call_at) + 5 * 60_000
    const recipients = shoot.created_by ? [shoot.created_by] : await staffIds(db, MANAGERS)
    await notifyUsers(db, {
      userIds: recipients.filter((id) => id !== auth.user.id),
      title: `📍 ${me?.full_name ?? 'Crew'} checked in · ${shoot.title}`,
      body: `${dubaiTime(at)}${late ? ' (after call time)' : ''}${verified ? '' : ' · location not verified'}`,
      href: `/shoots/${shoot.id}`, category: 'meeting', email: false,
    }).catch(() => {})

    return NextResponse.json(data)
  })
}
