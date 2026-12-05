import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { getCultureSettings } from '@/lib/culture/settings'
import { giveShoutout, listShoutouts } from '@/lib/culture/shoutouts'

export const dynamic = 'force-dynamic'

/** Latest shout-outs (everyone on the team sees the same feed). */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  if (!(await getCultureSettings(db)).enabled) return NextResponse.json({ enabled: false, shoutouts: [] })
  const limit = Math.min(60, Math.max(1, Number(req.nextUrl.searchParams.get('limit')) || 20))
  const shoutouts = await listShoutouts(db, { limit, viewer: { id: auth.user.id, role: auth.role } })
  return NextResponse.json({ enabled: true, shoutouts })
}

/** Give a shout-out: { to_user, note, value_tag? } */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const res = await giveShoutout(serviceRole(auth.user.id), { id: auth.user.id, role: auth.role }, body ?? {})
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  await logActivity(auth.user, 'create', 'shoutout', res.id, 'Shout-out')
  return NextResponse.json({ id: res.id })
}
