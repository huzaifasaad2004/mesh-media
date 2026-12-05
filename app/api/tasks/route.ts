import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireStaff, requireTasksManage, requireUser, serviceRole, stripProtected } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { attachTaskImageUrls } from '@/lib/taskAttachments'
import { normalizeTaskReferenceUrl } from '@/lib/taskReference'
import { isTaskVisibility, taskAuditLabel } from '@/lib/taskVisibility'
import { normalizeDeliverableType } from '@/lib/taskDeliverables'
import { withCommentCounts } from '@/lib/taskCommentCounts'
import { idempotent } from '@/lib/idempotency'
import { defaultLeadDays, describeRepeat, parseRepeat, ruleToRow } from '@/lib/recurrence'
import { generateSeries, SERIES_COLUMNS, type SeriesRow } from '@/lib/taskSeries'
import { dubaiToday } from '@/lib/taskDates'

export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { data, error } = await auth.db
    .from('tasks')
    .select('*, assignee:profiles!tasks_assigned_to_fkey(full_name, avatar_url, email), creator:profiles!tasks_created_by_fkey(full_name, avatar_url, email), client:clients(company_name), attachments:task_attachments(id, task_id, storage_path, file_name, mime_type, file_size, uploaded_by, created_at)')
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(await withCommentCounts(auth.db, (await attachTaskImageUrls(data ?? [])) as { id: string }[]))
}

export async function POST(req: NextRequest) {
  // Holders of tasks.manage (managers+ by default, editable in the
  // permissions matrix) can create and assign any task. Every other working
  // team member may only create their OWN to-do: assigned to themselves (or
  // nobody), with no client/project attached.
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const managesAuth = await requireTasksManage()
  const isManager = !('res' in managesAuth)
  if (!isManager && !OPS_WRITE.includes(auth.role)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }

  // Safe to replay: the phone sends an Idempotency-Key for tasks made offline.
  return idempotent(req, auth.user.id, 'tasks:create', async () => {
    const body = stripProtected(await req.json())
    const repeatInput = body.repeat
    delete body.repeat
    // Set only by the recurring-task engine.
    delete body.series_id
    delete body.recurrence_key
    delete body.comment_count
    delete body.unread_comments

    try {
      body.reference_url = normalizeTaskReferenceUrl(body.reference_url)
      body.deliverable_type = normalizeDeliverableType(body.deliverable_type)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid task details' }, { status: 400 })
    }

    if (body.visibility == null || body.visibility === '') body.visibility = 'team'
    if (!isTaskVisibility(body.visibility)) {
      return NextResponse.json({ error: 'Choose who can see this task' }, { status: 400 })
    }
    if (!isManager) {
      if (body.assigned_to && body.assigned_to !== auth.user.id) {
        return NextResponse.json({ error: 'You can only create tasks for yourself' }, { status: 403 })
      }
      body.assigned_to = auth.user.id
      body.client_id = null
      body.project_id = null
    }
    if (body.visibility === 'private' && body.assigned_to && body.assigned_to !== auth.user.id) {
      return NextResponse.json({ error: 'An "Only me" task can only be assigned to yourself' }, { status: 400 })
    }

    const today = dubaiToday()
    let rule
    try {
      rule = parseRepeat(repeatInput, (body.due_date as string) || today)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid repeat rule' }, { status: 400 })
    }

    const db = serviceRole()
    let data: Record<string, any>

    if (rule) {
      // A repeating task: save the rule, then create the first occurrence(s)
      // now — the daily job makes the rest ahead of time.
      const { data: series, error: seriesError } = await db.from('task_series').insert({
        created_by: auth.user.id,
        title: body.title,
        description: body.description ?? null,
        client_id: body.client_id ?? null,
        project_id: body.project_id ?? null,
        assigned_to: body.assigned_to ?? null,
        priority: body.priority ?? 'medium',
        visibility: body.visibility,
        deliverable_type: body.deliverable_type,
        reference_url: body.reference_url ?? null,
        ...ruleToRow(rule),
        lead_days: defaultLeadDays(rule.freq),
      }).select(SERIES_COLUMNS).single()
      if (seriesError || !series) return NextResponse.json({ error: seriesError?.message ?? 'Couldn’t save the repeat' }, { status: 400 })

      const { created } = await generateSeries(db, series as SeriesRow, today, { from: today, ensureFirst: true, quiet: true })
      const first = [...created].sort((a, b) => a.due_date.localeCompare(b.due_date))[0]
      if (!first) {
        await db.from('task_series').delete().eq('id', series.id)
        return NextResponse.json({ error: 'That repeat has no dates from today on — check the start and end dates' }, { status: 400 })
      }
      const { data: row, error } = await db.from('tasks').select().eq('id', first.id).single()
      if (error || !row) return NextResponse.json({ error: error?.message ?? 'Couldn’t load the new task' }, { status: 400 })
      data = { ...row, repeat_summary: describeRepeat(rule), occurrences_created: created.length }
      await logActivity(auth.user, 'create', 'task_series', series.id, body.visibility === 'private' ? 'Private recurring task' : `${body.title} (${describeRepeat(rule)})`)
    } else {
      const { data: row, error } = await db.from('tasks').insert({ ...body, created_by: auth.user.id }).select().single()
      if (error) return NextResponse.json({ error: error.message }, { status: 400 })
      data = row
    }
    await logActivity(auth.user, 'create', 'task', data.id, taskAuditLabel(data))

    if (data.assigned_to && data.assigned_to !== auth.user.id) {
      await notifyUsers(db, {
        userIds: [data.assigned_to],
        title: rule ? 'Recurring task assigned to you' : 'New task assigned to you',
        body: rule ? `${data.title} · ${describeRepeat(rule)}` : data.title,
        href: `/tasks?task=${data.id}`,
        category: 'task_assignment',
        entityType: 'task', entityId: data.id, actions: ['complete', 'reply'],
      })
    }

    return NextResponse.json(data)
  })
}
