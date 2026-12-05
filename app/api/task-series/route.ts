import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireStaff, requireTasksManage, requireUser, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { canSeeTask } from '@/lib/taskVisibility'
import { addDays, dubaiToday } from '@/lib/taskDates'
import { defaultLeadDays, describeRepeat, isOccurrence, nextOccurrenceAfter, occurrencesBetween, parseRepeat, ruleFromRow, ruleToRow } from '@/lib/recurrence'
import { generateSeries, SERIES_COLUMNS, type SeriesRow } from '@/lib/taskSeries'

/** Repeating tasks you can see (yours, and — for task managers — the team's). */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { data, error } = await auth.db
    .from('task_series')
    .select(`${SERIES_COLUMNS}, client:clients(company_name), assignee:profiles!task_series_assigned_to_fkey(full_name)`)
    .order('active', { ascending: false })
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const today = dubaiToday()
  return NextResponse.json((data ?? []).map((s: any) => ({
    ...s,
    summary: describeRepeat(ruleFromRow(s)),
    next_date: s.active ? nextOccurrenceAfter(ruleFromRow(s), addDays(today, -1)) : null,
  })))
}

/**
 * Make an existing task repeat. Body: { task_id, repeat: { freq, interval?,
 * weekdays?, month_day?, starts_on?, ends_on? } }. Task managers can do this
 * for any task they can see; everyone else for their own to-dos.
 */
export async function POST(req: NextRequest) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const managesAuth = await requireTasksManage()
  const isManager = !('res' in managesAuth)
  if (!isManager && !OPS_WRITE.includes(auth.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  const body = await req.json().catch(() => ({}))
  const db = serviceRole()
  const { data: task } = await db.from('tasks')
    .select('id, title, description, client_id, project_id, assigned_to, created_by, priority, visibility, deliverable_type, reference_url, due_date, series_id')
    .eq('id', typeof body.task_id === 'string' ? body.task_id : '')
    .maybeSingle()
  if (!task || !canSeeTask(task, auth.user.id, auth.role)) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  const own = task.created_by === auth.user.id && (!task.assigned_to || task.assigned_to === auth.user.id)
  if (!isManager && !own) return NextResponse.json({ error: 'Only a manager can make this task repeat' }, { status: 403 })
  if (task.series_id) return NextResponse.json({ error: 'This task already repeats' }, { status: 400 })

  const today = dubaiToday()
  let rule
  try {
    rule = parseRepeat(body.repeat, task.due_date ?? today)
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid repeat rule' }, { status: 400 })
  }
  if (!rule) return NextResponse.json({ error: 'Choose how often it repeats' }, { status: 400 })

  // This task becomes the first occurrence (it gets the first date if it had none).
  const first = occurrencesBetween(rule, rule.starts_on, addDays(rule.starts_on, 800), 1)[0] ?? null
  const linkDate = task.due_date ? (isOccurrence(rule, task.due_date) ? task.due_date : null) : first

  const { data: series, error } = await db.from('task_series').insert({
    created_by: task.created_by ?? auth.user.id,
    title: task.title,
    description: task.description,
    client_id: task.client_id,
    project_id: task.project_id,
    assigned_to: task.assigned_to,
    priority: task.priority,
    visibility: task.visibility ?? 'team',
    deliverable_type: task.deliverable_type,
    reference_url: task.reference_url,
    ...ruleToRow(rule),
    lead_days: defaultLeadDays(rule.freq),
    generated_through: linkDate ?? task.due_date ?? addDays(rule.starts_on, -1),
  }).select(SERIES_COLUMNS).single()
  if (error || !series) return NextResponse.json({ error: error?.message ?? 'Couldn’t save the repeat' }, { status: 400 })

  await db.from('tasks').update({
    series_id: series.id,
    ...(linkDate ? { recurrence_key: `${series.id}:${linkDate}`, due_date: linkDate } : {}),
  }).eq('id', task.id)

  const { created } = await generateSeries(db, series as SeriesRow, today, { from: today, quiet: true })
  await logActivity(auth.user, 'create', 'task_series', series.id, task.visibility === 'private' ? 'Private recurring task' : `${task.title} (${describeRepeat(rule)})`)
  return NextResponse.json({ ...series, summary: describeRepeat(rule), occurrences_created: created.length })
}
