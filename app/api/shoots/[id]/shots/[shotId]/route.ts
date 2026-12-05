import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { idempotent } from '@/lib/idempotency'
import { clientTime, shootAccess } from '@/lib/shoots'

/** Tick / untick a shot (crew or managers). Body: { done: boolean, at? }.
 *  Safe to replay from the phone's offline queue: it sets the state rather
 *  than toggling, and `at` is when it was ticked (offline). */
export async function POST(req: NextRequest, { params }: { params: { id: string; shotId: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  if (!access.canWork) return NextResponse.json({ error: 'Only the crew can tick off shots' }, { status: 403 })

  return idempotent(req, auth.user.id, 'shoots:shot', async () => {
    const b = await req.json().catch(() => ({}))
    if (typeof b.done !== 'boolean') return NextResponse.json({ error: 'Say whether the shot is done' }, { status: 400 })
    const at = clientTime(b.at) ?? new Date()
    const { data, error } = await serviceRole(auth.user.id).from('shoot_shots')
      .update(b.done ? { done_at: at.toISOString(), done_by: auth.user.id } : { done_at: null, done_by: null })
      .eq('id', params.shotId).eq('shoot_id', access.shoot.id)
      .select('id, done_at, done_by').maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    if (!data) return NextResponse.json({ error: 'That shot was removed from the list' }, { status: 404 })
    return NextResponse.json(data)
  })
}
