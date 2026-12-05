import { NextRequest, NextResponse } from 'next/server'
import { requireTasksManage, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { idempotent } from '@/lib/idempotency'
import { resolvePlan } from '@/lib/taskTemplateServer'
import { defaultLeadDays, describeRepeat, parseRepeat, ruleToRow, type RepeatRule } from '@/lib/recurrence'
import { monthRange } from '@/lib/taskDates'

/**
 * Creates every task a template lays out (same body as /preview, so what
 * was previewed is what's made). Optional `repeat`: `true` for a monthly
 * template (the package is made again every month), or a repeat rule for
 * other templates — the daily job then creates each next round ahead of time.
 * Safe to replay with an Idempotency-Key (double-taps never double the work).
 */
export async function POST(req: NextRequest) {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res

  return idempotent(req, auth.user.id, 'task-templates:apply', async () => {
    const body = await req.json().catch(() => ({}))
    const db = serviceRole()
    let resolved
    try {
      resolved = await resolvePlan(db, body)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Couldn’t use this template' }, { status: 400 })
    }
    const { def, input, plan, clientName } = resolved

    // Repeating: save the rule + a copy of the template's lines.
    let series: { id: string } | null = null
    let rule: RepeatRule | null = null
    let anchor = plan.start
    if (body.repeat) {
      try {
        if (def.period === 'month') {
          anchor = monthRange(plan.start.slice(0, 7)).start
          rule = { freq: 'monthly', interval: 1, weekdays: [], month_day: 1, starts_on: anchor, ends_on: null }
        } else {
          rule = parseRepeat(body.repeat, plan.start)
        }
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid repeat rule' }, { status: 400 })
      }
      if (rule) {
        const { data, error } = await db.from('task_series').insert({
          created_by: auth.user.id,
          title: `${def.name}${clientName ? ` · ${clientName}` : ''}`,
          client_id: input.client_id,
          project_id: input.project_id,
          visibility: input.visibility,
          template_id: def.builtin ? null : def.id,
          template_input: {
            template: { name: def.name, lines: def.lines },
            client_id: input.client_id,
            project_id: input.project_id,
            quantities: input.quantities,
            people: input.people,
            role_people: input.role_people,
            visibility: input.visibility,
          },
          ...ruleToRow(rule),
          lead_days: def.period === 'month' ? 10 : defaultLeadDays(rule.freq),
          generated_through: anchor,
        }).select('id').single()
        if (error || !data) return NextResponse.json({ error: error?.message ?? 'Couldn’t save the repeat' }, { status: 400 })
        series = data
      }
    }

    const rows = plan.tasks.map((t) => ({
      title: t.title,
      description: t.description,
      deliverable_type: t.deliverable_type,
      priority: t.priority,
      due_date: t.due_date,
      assigned_to: t.assigned_to,
      client_id: input.client_id,
      project_id: input.project_id,
      visibility: input.visibility,
      status: 'todo',
      created_by: auth.user.id,
      ...(series ? { series_id: series.id, recurrence_key: `${series.id}:${anchor}:${t.line}:${t.n}` } : {}),
    }))

    const created: { id: string; assigned_to: string | null; title: string }[] = []
    for (let i = 0; i < rows.length; i += 200) {
      const { data, error } = await db.from('tasks').insert(rows.slice(i, i + 200)).select('id, assigned_to, title')
      if (error) {
        // Never leave half a package behind.
        if (created.length) await db.from('tasks').delete().in('id', created.map((t) => t.id))
        if (series) await db.from('task_series').delete().eq('id', series.id)
        return NextResponse.json({ error: error.message }, { status: 400 })
      }
      created.push(...((data ?? []) as typeof created))
    }

    await logActivity(auth.user, 'apply_template', 'task_template', def.builtin ? null : def.id,
      `${def.name}${clientName ? ` · ${clientName}` : ''} — ${created.length} tasks${rule ? ` (${describeRepeat(rule)})` : ''}`)

    // One summary per person (not one ping per task).
    const byPerson = new Map<string, typeof created>()
    for (const t of created) {
      if (!t.assigned_to || t.assigned_to === auth.user.id) continue
      byPerson.set(t.assigned_to, [...(byPerson.get(t.assigned_to) ?? []), t])
    }
    for (const [userId, tasks] of Array.from(byPerson.entries())) {
      await notifyUsers(db, {
        userIds: [userId],
        title: tasks.length === 1 ? 'New task assigned to you' : `${tasks.length} new tasks assigned to you`,
        body: `${clientName ? `${clientName} · ` : ''}${plan.label || def.name}: ${tasks[0].title}${tasks.length > 1 ? ` and ${tasks.length - 1} more` : ''}`,
        href: tasks.length === 1 ? `/tasks?task=${tasks[0].id}` : '/tasks',
        category: 'task_assignment',
        email: false,
        ...(tasks.length === 1 ? { entityType: 'task' as const, entityId: tasks[0].id } : {}),
      }).catch(() => {})
    }

    return NextResponse.json({
      created: created.length,
      task_ids: created.map((t) => t.id),
      series_id: series?.id ?? null,
      repeat_summary: rule ? describeRepeat(rule) : null,
      label: plan.label,
    })
  })
}
