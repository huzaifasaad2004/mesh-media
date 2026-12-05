import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { cleanTemplate, TEMPLATE_FIELDS } from '@/lib/salesSettings'

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const clean = cleanTemplate(await req.json().catch(() => ({})))
  if (clean.name === '' || clean.body === '') return NextResponse.json({ error: 'Name and message can’t be empty' }, { status: 400 })
  const db = serviceRole()
  const { data: before } = await db.from('whatsapp_templates').select('id, language').eq('id', params.id).maybeSingle()
  if (!before) return NextResponse.json({ error: 'Template not found' }, { status: 404 })
  if (clean.is_default) {
    await db.from('whatsapp_templates').update({ is_default: false }).eq('language', (clean.language as string) ?? before.language).neq('id', params.id)
  }
  const { data, error } = await db.from('whatsapp_templates').update({ ...clean, updated_at: new Date().toISOString() })
    .eq('id', params.id).select(TEMPLATE_FIELDS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const { error } = await serviceRole().from('whatsapp_templates').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
