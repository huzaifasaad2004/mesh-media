import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { cleanPreset, PRESET_FIELDS } from '@/lib/salesSettings'

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'finance.write')
  if ('res' in auth) return auth.res
  const clean = cleanPreset(await req.json().catch(() => ({})))
  if (clean.name === '') return NextResponse.json({ error: 'Name can’t be empty' }, { status: 400 })
  const { data, error } = await serviceRole().from('service_presets').update({ ...clean, updated_at: new Date().toISOString() })
    .eq('id', params.id).select(PRESET_FIELDS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'finance.write')
  if ('res' in auth) return auth.res
  const { error } = await serviceRole().from('service_presets').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
