import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireStaff, requireTasksManage, requireUser, serviceRole, stripProtected } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { attachTaskImageUrls } from '@/lib/taskAttachments'
import { normalizeTaskReferenceUrl } from '@/lib/taskReference'
import { isTaskVisibility, taskAuditLabel } from '@/lib/taskVisibility'

export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { data, error } = await auth.db
    .from('tasks')
    .select('*, assignee:profiles!tasks_assigned_to_fkey(full_name, avatar_url, email), creator:profiles!tasks_created_by_fkey(full_name, avatar_url, email), client:clients(company_name), attachments:task_attachments(id, task_id, storage_path, file_name, mime_type, file_size, uploaded_by, created_at)')
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(await attachTaskImageUrls(data ?? []))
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

  const body = stripProtected(await req.json())
  try {
    body.reference_url = normalizeTaskReferenceUrl(body.reference_url)
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid reference link' }, { status: 400 })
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

  const db = serviceRole()
  const { data, error } = await db.from('tasks').insert({ ...body, created_by: auth.user.id }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'create', 'task', data.id, taskAuditLabel(data))

  if (data.assigned_to && data.assigned_to !== auth.user.id) {
    await notifyUsers(db, {
      userIds: [data.assigned_to],
      title: 'New task assigned to you',
      body: data.title,
      href: '/tasks',
      category: 'task_assignment',
      entityType: 'task', entityId: data.id, actions: ['complete', 'reply'],
    })
  }

  return NextResponse.json(data)
}
