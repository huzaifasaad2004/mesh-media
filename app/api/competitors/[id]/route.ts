import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { requireOpsFor } from '@/lib/contentEngine/access'
import { adLibraryLink } from '@/lib/contentEngine/competitors'

async function gate(id: string) {
  const staff = await requireStaff()
  if ('res' in staff) return staff
  const { data } = await serviceRole().from('competitors').select('id, client_id, facebook_page').eq('id', id).maybeSingle()
  if (!data) return { res: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  const auth = await requireOpsFor(data.client_id)
  if ('res' in auth) return auth
  return { auth, row: data }
}

// PATCH { name?, facebook_page?, notes?, active? }
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await gate(params.id)
  if ('res' in g) return g.res
  const body = await req.json().catch(() => ({}))
  const patch: Record<string, unknown> = {}
  if (typeof body.name === 'string') {
    if (!body.name.trim()) return NextResponse.json({ error: 'Name can’t be empty' }, { status: 400 })
    patch.name = body.name.trim().slice(0, 120)
  }
  if ('facebook_page' in body) {
    patch.facebook_page = typeof body.facebook_page === 'string' ? body.facebook_page.trim().slice(0, 300) || null : null
    if (patch.facebook_page !== g.row.facebook_page) patch.page_id = null // re-resolve on the next check
  }
  if ('notes' in body) patch.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 3000) || null : null
  if (typeof body.active === 'boolean') patch.active = body.active
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const { data, error } = await serviceRole(g.auth.user.id).from('competitors').update(patch).eq('id', params.id).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ...data, ad_library_url: adLibraryLink(data) })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const g = await gate(params.id)
  if ('res' in g) return g.res
  const { error } = await serviceRole(g.auth.user.id).from('competitors').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
