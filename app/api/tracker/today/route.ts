import { NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { activityPct, dubaiDayRange } from '@/lib/tracker'

/** Today's tracked time + activity for the person (tracker window). */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { start, end } = dubaiDayRange()
  const { data } = await serviceRole().from('tracker_blocks').select('tracked_seconds, active_seconds')
    .eq('user_id', auth.user.id).is('deleted_at', null).gte('block_start', start).lt('block_start', end)
  const tracked = (data ?? []).reduce((s, b) => s + b.tracked_seconds, 0)
  const active = (data ?? []).reduce((s, b) => s + Math.min(b.active_seconds, b.tracked_seconds), 0)
  return NextResponse.json({ tracked_seconds: tracked, active_pct: activityPct(active, tracked), blocks: data?.length ?? 0 })
}
