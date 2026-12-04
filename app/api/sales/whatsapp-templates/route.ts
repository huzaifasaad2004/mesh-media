import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireLeadsRead, requireRoles, serviceRole } from '@/lib/apiAuth'
import { cleanTemplate, TEMPLATE_FIELDS } from '@/lib/salesSettings'

/** WhatsApp greeting templates (English + Arabic) for the one-tap WhatsApp
 *  button. Placeholders: {first_name} {company} {campaign} {ad} {my_name} {agency}. */
export async function GET() {
  const auth = await requireLeadsRead()
  if ('res' in auth) return auth.res
  const { data, error } = await serviceRole().from('whatsapp_templates').select(TEMPLATE_FIELDS).order('position').order('created_at')
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

/** Managers add templates. Body: { name, language, body, is_default? } */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const clean = cleanTemplate(await req.json().catch(() => ({})))
  if (!clean.name || !clean.body) return NextResponse.json({ error: 'Name and message are required' }, { status: 400 })
  const db = serviceRole()
  const language = (clean.language as string) ?? 'en'
  // One default per language.
  if (clean.is_default) await db.from('whatsapp_templates').update({ is_default: false }).eq('language', language)
  const { count } = await db.from('whatsapp_templates').select('id', { count: 'exact', head: true })
  const { data, error } = await db.from('whatsapp_templates')
    .insert({ position: count ?? 0, ...clean, language, created_by: auth.user.id }).select(TEMPLATE_FIELDS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}
