import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers } from '@/lib/notify'
import { addDays } from '@/lib/taskDates'
import { nextOccurrenceAfter, occurrencesBetween, ruleFromRow, type RepeatFreq } from '@/lib/recurrence'
import { parseApplyInput, planTasks, templateFromRow } from '@/lib/taskTemplates'

/**
 * Creates the upcoming occurrences of recurring tasks. Every task row gets a
 * unique `recurrence_key` (series:date[:line:n]) and is inserted with
 * ON CONFLICT DO NOTHING — so running this twice, or two runs overlapping,
 * never makes duplicates. Deleting one occurrence skips just that one (the
 * series has already moved past it).
 *
 * `db` must be the service role, after a role gate (or from the cron).
 */
export type SeriesRow = {
  id: string
  created_by: string | null
  title: string | null
  description: string | null
  client_id: string | null
  project_id: string | null
  assigned_to: string | null
  priority: string
  visibility: string
  deliverable_type: string | null
  reference_url: string | null
  template_id: string | null
  template_input: Record<string, unknown> | null
  freq: RepeatFreq
  interval_n: number
  weekdays: number[] | null
  month_day: number | null
  starts_on: string
  ends_on: string | null
  lead_days: number
  active: boolean
  generated_through: string | null
}

export const SERIES_COLUMNS =
  'id, created_by, title, description, client_id, project_id, assigned_to, priority, visibility, deliverable_type, reference_url, template_id, template_input, freq, interval_n, weekdays, month_day, starts_on, ends_on, lead_days, active, generated_through'

type GenerateOptions = {
  /** Never create occurrences before this day (default: two days ago, to catch up a missed run). */
  from?: string
  /** Create the first occurrence even if it's beyond the lead window (a brand-new series). */
  ensureFirst?: boolean
  /** Skip notifications (e.g. the person creating it is looking at it right now). */
  quiet?: boolean
}

const later = (a: string, b: string) => (a > b ? a : b)

export async function generateSeries(db: SupabaseClient, series: SeriesRow, today: string, opts: GenerateOptions = {}) {
  if (!series.active) return { created: [] as { id: string; due_date: string }[], through: series.generated_through }
  const rule = ruleFromRow(series)

  let from = later(series.starts_on, opts.from ?? addDays(today, -2))
  if (series.generated_through) from = later(from, addDays(series.generated_through, 1))
  let horizon = addDays(today, series.lead_days ?? 7)
  if (opts.ensureFirst) {
    const first = occurrencesBetween(rule, from, addDays(from, 800), 1)[0]
    if (first && first > horizon) horizon = first
  }
  if (series.ends_on && series.ends_on < horizon) horizon = series.ends_on
  if (from > horizon) return { created: [], through: series.generated_through }

  const dates = occurrencesBetween(rule, from, horizon, 62)
  // Hit the safety cap: stop at the last date made; the next run continues.
  if (dates.length === 62) horizon = dates[61]

  // Only people who still work here get new tasks.
  const { data: activePeople } = await db.from('profiles').select('id').in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null)
  const active = new Set((activePeople ?? []).map((p: { id: string }) => p.id))
  const stillHere = (id: string | null) => (id && active.has(id) ? id : null)

  const base = {
    client_id: series.client_id,
    project_id: series.project_id,
    visibility: series.visibility,
    created_by: series.created_by,
    series_id: series.id,
    status: 'todo',
    reference_url: series.reference_url,
  }

  const rows: Record<string, unknown>[] = []
  let clientName: string | null = null
  if (series.template_input && series.client_id) {
    const { data: client } = await db.from('clients').select('company_name').eq('id', series.client_id).maybeSingle()
    clientName = client?.company_name ?? null
  }

  for (const date of dates) {
    if (series.template_input) {
      // A repeating template: each occurrence lays the template out over the
      // period until the next occurrence (e.g. the whole month).
      const snapshot = (series.template_input.template ?? {}) as { name?: string; lines?: unknown }
      const def = templateFromRow({ id: series.template_id ?? 'series', name: snapshot.name ?? 'Template', description: null, period: 'none', lines: snapshot.lines })
      if (!def.lines.length) continue
      const next = nextOccurrenceAfter(rule, date)
      const end = next ? addDays(next, -1) : addDays(date, 30)
      let input
      try {
        input = parseApplyInput({ ...series.template_input, month: null, start: date, end })
      } catch {
        continue
      }
      const plan = planTasks(def, input, { clientName, today: date })
      for (const t of plan.tasks) {
        rows.push({
          ...base,
          visibility: series.visibility === 'private' ? 'team' : series.visibility,
          title: t.title,
          description: t.description,
          deliverable_type: t.deliverable_type,
          priority: t.priority,
          due_date: t.due_date,
          assigned_to: stillHere(t.assigned_to),
          recurrence_key: `${series.id}:${date}:${t.line}:${t.n}`,
        })
      }
    } else {
      rows.push({
        ...base,
        title: series.title ?? 'Recurring task',
        description: series.description,
        deliverable_type: series.deliverable_type,
        priority: series.priority,
        due_date: date,
        assigned_to: series.visibility === 'private' ? series.created_by : stillHere(series.assigned_to),
        recurrence_key: `${series.id}:${date}`,
      })
    }
  }

  const created: { id: string; due_date: string; assigned_to: string | null; title: string }[] = []
  for (let i = 0; i < rows.length; i += 200) {
    const { data, error } = await db
      .from('tasks')
      .upsert(rows.slice(i, i + 200), { onConflict: 'recurrence_key', ignoreDuplicates: true })
      .select('id, due_date, assigned_to, title')
    if (error) throw new Error(error.message)
    created.push(...((data ?? []) as typeof created))
  }

  await db.from('task_series').update({ generated_through: horizon }).eq('id', series.id)

  // Let people know new recurring work landed on them (not for daily
  // repeats — those would be a ping every day; and never your own).
  if (!opts.quiet && created.length && series.visibility !== 'private' && (series.template_input || series.freq !== 'daily')) {
    const byPerson = new Map<string, typeof created>()
    for (const t of created) {
      if (!t.assigned_to || t.assigned_to === series.created_by) continue
      byPerson.set(t.assigned_to, [...(byPerson.get(t.assigned_to) ?? []), t])
    }
    for (const [userId, tasks] of Array.from(byPerson.entries())) {
      await notifyUsers(db, {
        userIds: [userId],
        title: tasks.length === 1 ? 'Recurring task assigned to you' : `${tasks.length} new tasks assigned to you`,
        body: tasks.length === 1 ? tasks[0].title : `${tasks[0].title} and ${tasks.length - 1} more`,
        href: tasks.length === 1 ? `/tasks?task=${tasks[0].id}` : '/tasks',
        category: 'task_assignment',
        email: false,
        ...(tasks.length === 1 ? { entityType: 'task' as const, entityId: tasks[0].id } : {}),
      }).catch(() => {})
    }
  }

  return { created, through: horizon }
}

/**
 * Future occurrences that haven't been touched yet — safe to rewrite or
 * remove when a series changes or stops: still "To do", due after today,
 * no comments and no time logged against them.
 */
export async function untouchedFutureOccurrences(db: SupabaseClient, seriesId: string, today: string) {
  const { data: future } = await db.from('tasks').select('id').eq('series_id', seriesId).eq('status', 'todo').gt('due_date', today)
  const ids: string[] = (future ?? []).map((t: { id: string }) => t.id)
  if (!ids.length) return []
  const [{ data: commented }, { data: timed }] = await Promise.all([
    db.from('task_comments').select('task_id').in('task_id', ids),
    db.from('time_entries').select('task_id').in('task_id', ids),
  ])
  const touched = new Set([...(commented ?? []), ...(timed ?? [])].map((r: { task_id: string | null }) => r.task_id))
  return ids.filter((id) => !touched.has(id))
}
