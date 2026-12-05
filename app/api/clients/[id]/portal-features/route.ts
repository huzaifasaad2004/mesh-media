import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { logActivity } from '@/lib/activityLog'

// What this client sees in their portal beyond the basics.
// GET → { show_ad_results }   PATCH { show_ad_results: boolean } (managers+)
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaffForClient(params.id)
  if ('res' in auth) return auth.res
  const { data } = await serviceRole().from('clients').select('*').eq('id', params.id).maybeSingle()
  if (!data) return NextResponse.json({ error: 'Client not found' }, { status: 404 })
  return NextResponse.json({ show_ad_results: (data as any).portal_show_ad_results ?? true, can_edit: MANAGERS.includes(auth.role) })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'clients.write')
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  if (typeof body?.show_ad_results !== 'boolean') return NextResponse.json({ error: 'show_ad_results must be true or false' }, { status: 400 })
  const { data, error } = await serviceRole().from('clients')
    .update({ portal_show_ad_results: body.show_ad_results }).eq('id', params.id).select('id, company_name').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Client not found' }, { status: 404 })
  await logActivity(auth.user, 'update', 'client', params.id, `${data.company_name} · ad results ${body.show_ad_results ? 'shown in' : 'hidden from'} portal`)
  return NextResponse.json({ show_ad_results: body.show_ad_results })
}
