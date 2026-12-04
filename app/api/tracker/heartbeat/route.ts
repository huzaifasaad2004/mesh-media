import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { TRACKER_SETTINGS } from '@/lib/tracker'

/** The desktop tracker says "I'm here" every minute (powers "Working now"). */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  await serviceRole().from('tracker_status').upsert({
    user_id: auth.user.id, last_seen_at: new Date().toISOString(), tracking: !!b.tracking,
    time_entry_id: typeof b.time_entry_id === 'string' ? b.time_entry_id : null,
    app_version: typeof b.app_version === 'string' ? b.app_version.slice(0, 20) : null,
    platform: typeof b.platform === 'string' ? b.platform.slice(0, 20) : null,
    screen_permission: typeof b.screen_permission === 'string' ? b.screen_permission.slice(0, 20) : null,
  })
  return NextResponse.json({ ok: true, settings: TRACKER_SETTINGS })
}
