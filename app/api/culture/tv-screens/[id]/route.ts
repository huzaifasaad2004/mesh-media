import { NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'

/** Turn a TV link off. The screen goes dark on its next refresh (≤ 1 min). */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const db = serviceRole(auth.user.id)
  const { data, error } = await db.from('tv_screens')
    .update({ revoked_at: new Date().toISOString(), revoked_by: auth.user.id })
    .eq('id', params.id).is('revoked_at', null).select('id, name').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Not found or already turned off' }, { status: 404 })
  await logActivity(auth.user, 'delete', 'tv_screen', data.id, `${data.name} turned off`)
  return NextResponse.json({ success: true })
}
