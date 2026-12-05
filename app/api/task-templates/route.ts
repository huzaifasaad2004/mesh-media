import { NextRequest, NextResponse } from 'next/server'
import { requireTasksManage, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { BUILTIN_TEMPLATES, parseTemplateLines, templateFromRow } from '@/lib/taskTemplates'
import { describeTemplate, TEMPLATE_COLUMNS } from '@/lib/taskTemplateServer'

/** Task templates (built-in + the agency's own). People who can create and assign tasks only. */
export async function GET() {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data, error } = await db.from('task_templates').select(TEMPLATE_COLUMNS).is('archived_at', null).order('name')
  // The built-in template still works before the migration is applied.
  const own = error ? [] : (data ?? []).map((row: any) => describeTemplate(templateFromRow(row), { created_by: row.created_by, updated_at: row.updated_at }))
  return NextResponse.json([...BUILTIN_TEMPLATES.map((t) => describeTemplate(t)), ...own])
}

// Body: { name, description?, period: 'none' | 'month', lines: TemplateLine[] }
export async function POST(req: NextRequest) {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) return NextResponse.json({ error: 'Give the template a name' }, { status: 400 })
  let lines
  try {
    lines = parseTemplateLines(body.lines)
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Check the task lines' }, { status: 400 })
  }
  const db = serviceRole()
  const { data, error } = await db.from('task_templates').insert({
    name,
    description: typeof body.description === 'string' ? body.description.trim().slice(0, 1000) || null : null,
    period: body.period === 'month' ? 'month' : 'none',
    lines,
    created_by: auth.user.id,
  }).select(TEMPLATE_COLUMNS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'create', 'task_template', data.id, name)
  return NextResponse.json(describeTemplate(templateFromRow(data), { created_by: data.created_by, updated_at: data.updated_at }))
}
