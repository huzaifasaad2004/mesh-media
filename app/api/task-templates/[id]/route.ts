import { NextRequest, NextResponse } from 'next/server'
import { requireTasksManage, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { parseTemplateLines, templateFromRow } from '@/lib/taskTemplates'
import { describeTemplate, loadTemplate, TEMPLATE_COLUMNS } from '@/lib/taskTemplateServer'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res
  const def = await loadTemplate(serviceRole(), params.id)
  if (!def) return NextResponse.json({ error: 'Template not found' }, { status: 404 })
  return NextResponse.json(describeTemplate(def))
}

// Body: any of { name, description, period, lines }
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res
  if (params.id.startsWith('builtin:')) return NextResponse.json({ error: 'Built-in templates can’t be edited — save a copy instead' }, { status: 400 })
  const body = await req.json().catch(() => ({}))
  const patch: Record<string, unknown> = {}
  if ('name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
    if (!name) return NextResponse.json({ error: 'Give the template a name' }, { status: 400 })
    patch.name = name
  }
  if ('description' in body) patch.description = typeof body.description === 'string' ? body.description.trim().slice(0, 1000) || null : null
  if ('period' in body) patch.period = body.period === 'month' ? 'month' : 'none'
  if ('lines' in body) {
    try {
      patch.lines = parseTemplateLines(body.lines)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Check the task lines' }, { status: 400 })
    }
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  const db = serviceRole()
  const { data, error } = await db.from('task_templates').update(patch).eq('id', params.id).is('archived_at', null).select(TEMPLATE_COLUMNS).maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Template not found' }, { status: 404 })
  await logActivity(auth.user, 'update', 'task_template', data.id, data.name)
  return NextResponse.json(describeTemplate(templateFromRow(data), { created_by: data.created_by, updated_at: data.updated_at }))
}

/** Archives the template (tasks already made from it, and repeating
 *  packages, keep working — they carry their own copy of the lines). */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res
  if (params.id.startsWith('builtin:')) return NextResponse.json({ error: 'Built-in templates can’t be removed' }, { status: 400 })
  const db = serviceRole()
  const { data, error } = await db.from('task_templates').update({ archived_at: new Date().toISOString() }).eq('id', params.id).is('archived_at', null).select('id, name').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Template not found' }, { status: 404 })
  await logActivity(auth.user, 'delete', 'task_template', data.id, data.name)
  return NextResponse.json({ success: true })
}
