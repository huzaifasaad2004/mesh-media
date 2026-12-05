import { NextResponse } from 'next/server'
import { MANAGERS, requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'

/** Take a shout-out down: the person who gave it, or a manager. Kept (hidden)
 *  rather than deleted, so the activity log still makes sense. */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole(auth.user.id)
  const { data: row } = await db.from('shoutouts').select('id, from_user, hidden_at').eq('id', params.id).maybeSingle()
  if (!row || row.hidden_at) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.from_user !== auth.user.id && !MANAGERS.includes(auth.role)) {
    return NextResponse.json({ error: 'Only the person who gave it or a manager can remove it' }, { status: 403 })
  }
  const { error } = await db.from('shoutouts').update({ hidden_at: new Date().toISOString(), hidden_by: auth.user.id }).eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'shoutout', params.id, 'Shout-out removed')
  return NextResponse.json({ success: true })
}
