import type { SupabaseClient } from '@supabase/supabase-js'
import { BUILTIN_TEMPLATES, parseApplyInput, planTasks, templateFromRow, templateRoles, type ApplyInput, type Plan, type TemplateDef } from '@/lib/taskTemplates'
import { dubaiToday } from '@/lib/taskDates'

/** Server-side template helpers (service-role `db`, after a tasks.manage gate). */

export const TEMPLATE_COLUMNS = 'id, name, description, period, lines, created_by, created_at, updated_at'

export async function loadTemplate(db: SupabaseClient, id: string): Promise<TemplateDef | null> {
  const builtin = BUILTIN_TEMPLATES.find((t) => t.id === id)
  if (builtin) return builtin
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await db.from('task_templates').select(TEMPLATE_COLUMNS).eq('id', id).is('archived_at', null).maybeSingle()
  return data ? templateFromRow(data) : null
}

export const describeTemplate = (def: TemplateDef, extra: Record<string, unknown> = {}) => ({
  ...def,
  builtin: !!def.builtin,
  roles: templateRoles(def),
  ...extra,
})

export type ResolvedPlan = {
  def: TemplateDef
  input: ApplyInput
  plan: Plan
  clientName: string | null
  people: Map<string, string>
}

/**
 * Validates a preview/apply request and lays out the tasks. Throws an Error
 * with a friendly message (→ 400) when something doesn't check out.
 */
export async function resolvePlan(db: SupabaseClient, body: Record<string, unknown>): Promise<ResolvedPlan> {
  const id = typeof body.template_id === 'string' ? body.template_id : ''
  const def = await loadTemplate(db, id)
  if (!def) throw new Error('That template no longer exists')
  const input = parseApplyInput(body)

  let clientName: string | null = null
  if (input.client_id) {
    const { data: client } = await db.from('clients').select('id, company_name').eq('id', input.client_id).maybeSingle()
    if (!client) throw new Error('Choose a client from the list')
    clientName = client.company_name
  }
  if (input.project_id) {
    const { data: project } = await db.from('projects').select('id, client_id').eq('id', input.project_id).maybeSingle()
    if (!project) throw new Error('Choose a project from the list')
    if (input.client_id && project.client_id && project.client_id !== input.client_id) throw new Error('That project belongs to a different client')
  }

  const plan = planTasks(def, input, { clientName, today: dubaiToday() })
  if (!plan.tasks.length) throw new Error(def.builtin ? 'Set how many of each deliverable to make' : 'This template makes no tasks — set at least one quantity')

  // Everyone the plan assigns work to must be an active team member.
  const { data: staff } = await db.from('profiles').select('id, full_name, email')
    .in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null)
  const people = new Map<string, string>((staff ?? []).map((p: { id: string; full_name: string | null; email: string | null }): [string, string] => [p.id, p.full_name ?? p.email ?? 'Team member']))
  const unknown = plan.assignees.filter((pid) => !people.has(pid))
  if (unknown.length) throw new Error('Someone picked for this work is no longer on the team — choose again')

  return { def, input, plan, clientName, people }
}

/** Preview rows with names, plus a per-person tally. */
export function previewOf({ plan, people }: ResolvedPlan) {
  const tally = new Map<string, number>()
  for (const t of plan.tasks) tally.set(t.assigned_to ?? '', (tally.get(t.assigned_to ?? '') ?? 0) + 1)
  return {
    start: plan.start,
    end: plan.end,
    label: plan.label,
    count: plan.tasks.length,
    tasks: plan.tasks.map((t) => ({ ...t, assignee_name: t.assigned_to ? people.get(t.assigned_to) ?? null : null })),
    by_person: Array.from(tally.entries())
      .map(([id, count]) => ({ id: id || null, name: id ? people.get(id) ?? 'Team member' : 'Unassigned', count }))
      .sort((a, b) => b.count - a.count),
  }
}
