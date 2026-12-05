import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireUser, requireTasksManage, serviceRole, stripProtected } from '@/lib/apiAuth'
import { isAdmin } from '@/lib/roles'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers, staffIds } from '@/lib/notify'
import { emitAutomationEvent } from '@/lib/automations/engine'
import { normalizeTaskReferenceUrl } from '@/lib/taskReference'
import { canSeeTask, isTaskVisibility, taskAuditLabel } from '@/lib/taskVisibility'
import { normalizeDeliverableType } from '@/lib/taskDeliverables'
import { idempotent } from '@/lib/idempotency'

/** The caller's own to-do: they created it and it's assigned to them (or nobody). */
const isOwnTask = (task: { created_by?: string | null; assigned_to?: string | null }, userId: string) =>
  task.created_by === userId && (!task.assigned_to || task.assigned_to === userId)

/** Fields a non-manager may edit on their own to-do (never client/project/assignee). */
const OWN_TASK_FIELDS = ['title', 'description', 'status', 'priority', 'due_date', 'reference_url', 'visibility', 'deliverable_type']

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const managesAuth = await requireTasksManage()
  const isManager = !('res' in managesAuth)
  if (!isManager && !OPS_WRITE.includes(auth.role)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }

  // Safe to replay: the phone sends an Idempotency-Key for changes made offline.
  return idempotent(req, auth.user.id, `tasks:update:${params.id}`, async () => {
    let body = stripProtected(await req.json())
    // Offline replay guard: the status the phone saw before the change. If
    // someone else has moved the task on since, don't overwrite their change.
    const expectedStatus = typeof body.expected_status === 'string' ? body.expected_status : null
    delete body.expected_status
    // Set only by the recurring-task engine / computed for lists.
    delete body.series_id
    delete body.recurrence_key
    delete body.comment_count
    delete body.unread_comments
    if ('reference_url' in body) {
      try {
        body.reference_url = normalizeTaskReferenceUrl(body.reference_url)
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid reference link' }, { status: 400 })
      }
    }
    if ('deliverable_type' in body) {
      try {
        body.deliverable_type = normalizeDeliverableType(body.deliverable_type)
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid deliverable type' }, { status: 400 })
      }
    }
    const db = serviceRole()
    const { data: before } = await db.from('tasks').select('assigned_to, created_by, status, title, visibility').eq('id', params.id).single()
    // Someone else's private task doesn't exist as far as this caller is concerned.
    if (!before || !canSeeTask(before, auth.user.id, auth.role)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }
    if (expectedStatus && 'status' in body && before.status !== expectedStatus && before.status !== body.status) {
      return NextResponse.json({
        error: `“${taskAuditLabel(before) ?? 'This task'}” was moved to ${String(before.status).replace('_', ' ')} by someone else, so your change wasn’t applied`,
        current_status: before.status,
      }, { status: 409 })
    }

    if (!isManager) {
      if (isOwnTask(before, auth.user.id) && OPS_WRITE.includes(auth.role)) {
        // Their own to-do: edit the details, but it stays theirs.
        if ('assigned_to' in body && body.assigned_to && body.assigned_to !== auth.user.id) {
          return NextResponse.json({ error: 'You can only assign your own tasks to yourself' }, { status: 403 })
        }
        body = Object.fromEntries(Object.entries(body).filter(([key]) => OWN_TASK_FIELDS.includes(key)))
        if (Object.keys(body).length === 0) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
      } else {
        // A member may only update the status of a task already assigned to
        // them — not reassign it, retitle it, or touch any other field.
        if (before.assigned_to !== auth.user.id) {
          return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
        }
        body = 'status' in body ? { status: body.status } : {}
        if (!body.status) return NextResponse.json({ error: 'Members may only update task status' }, { status: 403 })
      }
    }

    if ('visibility' in body) {
      if (!isTaskVisibility(body.visibility)) {
        return NextResponse.json({ error: 'Choose who can see this task' }, { status: 400 })
      }
      // Only the person who made the task decides who can see it (admins may
      // set it on old tasks with no recorded creator).
      const mayChange = before.created_by === auth.user.id || (!before.created_by && isAdmin(auth.role))
      if (body.visibility !== (before.visibility ?? 'team') && !mayChange) {
        return NextResponse.json({ error: 'Only the person who created this task can change who can see it' }, { status: 403 })
      }
    }
    const nextVisibility = 'visibility' in body ? body.visibility : before.visibility
    const nextAssignee = 'assigned_to' in body ? body.assigned_to : before.assigned_to
    if (nextVisibility === 'private' && nextAssignee && nextAssignee !== before.created_by) {
      return NextResponse.json({ error: 'An "Only me" task can only be assigned to the person who created it' }, { status: 400 })
    }

    const { data, error } = await db.from('tasks').update(body).eq('id', params.id).select().single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    await logActivity(auth.user, 'update', 'task', params.id, taskAuditLabel(data))

    if (data.assigned_to && data.assigned_to !== before?.assigned_to && data.assigned_to !== auth.user.id) {
      await notifyUsers(db, {
        userIds: [data.assigned_to],
        title: 'Task assigned to you',
        body: data.title,
        href: `/tasks?task=${data.id}`,
        category: 'task_assignment',
        entityType: 'task', entityId: data.id, actions: ['complete', 'reply'],
      })
    }

    // Sent for review: whoever created the task (or the owners) needs to look.
    if (data.status === 'review' && before?.status !== 'review') {
      const reviewers = data.created_by && data.created_by !== auth.user.id ? [data.created_by] : data.created_by ? [] : await staffIds(db, ['owner', 'admin'], auth.user.id)
      await notifyUsers(db, {
        userIds: reviewers, title: 'Task ready for review', body: data.title,
        href: '/tasks', category: 'task_feedback', entityType: 'task', entityId: data.id, email: false,
      }).catch(() => {})
    }

    // Closing the loop: tell whoever created the task once it's marked done
    // (skip if they did it themselves, or if it was already done — status
    // toggled back and forth shouldn't re-notify every time).
    if (data.status === 'done' && before?.status !== 'done') {
      await db.from('notifications').update({
        available_actions: [], action_completed_at: new Date().toISOString(), action_completed_by: auth.user.id,
      }).eq('entity_type', 'task').eq('entity_id', data.id)
    }
    if (data.status === 'done' && before?.status !== 'done' && data.created_by && data.created_by !== auth.user.id) {
      await notifyUsers(db, {
        userIds: [data.created_by],
        title: 'Task marked done',
        body: data.title,
        href: '/tasks',
        category: 'task_feedback',
      })
    }
    // Automations can post to shared channels — never for a non-team task.
    if (data.status === 'done' && before?.status !== 'done' && (data.visibility ?? 'team') === 'team') {
      await emitAutomationEvent('task_completed', {
        eventKey: data.id, actorId: auth.user.id, entityId: data.id, entityType: 'task', clientId: data.client_id, projectId: data.project_id,
        values: { task_title: data.title, status: data.status, priority: data.priority, assigned_to: data.assigned_to },
      })
    }

    return NextResponse.json(data)
  })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  // Holders of tasks.manage can delete tasks; anyone else only their own to-dos.
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: existing } = await db.from('tasks').select('title, visibility, created_by, assigned_to').eq('id', params.id).single()
  if (!existing || !canSeeTask(existing, auth.user.id, auth.role)) {
    return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  }
  const managesAuth = await requireTasksManage()
  const mayDelete = !('res' in managesAuth) || (OPS_WRITE.includes(auth.role) && isOwnTask(existing, auth.user.id))
  if (!mayDelete) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  const { data: attachments } = await db.from('task_attachments').select('storage_path').eq('task_id', params.id)
  const { error } = await db.from('tasks').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const paths = (attachments ?? []).map(attachment => attachment.storage_path).filter(Boolean)
  if (paths.length) await db.storage.from('task-attachments').remove(paths)
  await logActivity(auth.user, 'delete', 'task', params.id, taskAuditLabel(existing))
  return NextResponse.json({ success: true })
}
