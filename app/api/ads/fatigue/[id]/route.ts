import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'

/** Managers dismiss a "refresh the creative" warning (e.g. already replaced).
 *  Dismisses that ad's open warnings; a new one appears only if it tires again. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: a } = await db.from('ad_fatigue_alerts').select('id, level, object_id, ad_account_id').eq('id', params.id).maybeSingle()
  if (!a) return NextResponse.json({ error: 'Warning not found' }, { status: 404 })
  const { error } = await db.from('ad_fatigue_alerts').update({ status: 'dismissed', dismissed_by: auth.user.id })
    .eq('ad_account_id', a.ad_account_id).eq('level', a.level).eq('object_id', a.object_id).eq('status', 'open')
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
