import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole, stripProtected } from '@/lib/apiAuth'
import { MANAGERS } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { hasPermission } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { cleanContentFields } from '@/lib/deliverables'

// RLS-scoped: managers+ see everything; a member sees their own submissions
// plus items for clients they're assigned to.
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { data, error } = await auth.db
    .from('content_items')
    .select('*, client:clients(company_name), project:projects(name), creator:profiles!content_items_created_by_fkey(full_name), manager:profiles!content_items_manager_id_fkey(full_name), assigned_manager:profiles!content_items_assigned_manager_id_fkey(full_name)')
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

// Body: { client_id, project_id?, title, description?, file_url?, manager_id,
//         scheduled_for?, platform?, deliverable_type?, media_type?, media_urls?, thumbnail_url? }
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const body = stripProtected(await req.json())
  const { client_id, title, manager_id } = body as { client_id?: string; title?: string; manager_id?: string }
  if (!client_id || !title) return NextResponse.json({ error: 'client_id and title are required' }, { status: 400 })
  if (!manager_id) return NextResponse.json({ error: 'Pick a manager to send this to' }, { status: 400 })

  // A member may only submit content for a client they're actually assigned
  // to — never leaves the "employees must never submit directly to a
  // client" requirement to the UI alone.
  if (!MANAGERS.includes(auth.role)) {
    const { data: allowed } = await auth.db.rpc('my_assigned_client_ids')
    const allowedIds = new Set((allowed ?? []).map((r: any) => r.my_assigned_client_ids ?? r))
    if (!allowedIds.has(client_id)) {
      return NextResponse.json({ error: 'You are not assigned to this client' }, { status: 403 })
    }
  }

  // Optional calendar/media fields (post date, platform, deliverable type, slides).
  const extra = cleanContentFields(body as Record<string, unknown>)
  if ('error' in extra) return NextResponse.json({ error: extra.error }, { status: 400 })
  delete extra.fields.task_id // linked later via PATCH, which checks the task's client

  const db = serviceRole()

  // The chosen recipient must actually be a manager+ — never trust the client body alone.
  const { data: managerProfile } = await db.from('profiles').select('id, full_name, role').eq('id', manager_id).maybeSingle()
  if (!managerProfile || !MANAGERS.includes(managerProfile.role)) {
    return NextResponse.json({ error: 'That person is not a manager' }, { status: 400 })
  }

  const { data, error } = await db.from('content_items').insert({
    client_id,
    project_id: body.project_id || null,
    title,
    description: body.description || null,
    file_url: body.file_url || null,
    ...extra.fields,
    created_by: auth.user.id,
    assigned_manager_id: managerProfile.id,
    status: 'pending_manager',
  }).select('*, client:clients(company_name)').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  await logActivity(auth.user, 'create', 'content_item', data.id, `${title} · ${data.client?.company_name ?? ''}`)

  // Notify the chosen manager directly — never the client at this stage.
  // With content.approve they can also answer from the notification itself
  // (Send to client / Send back); the action endpoint re-checks it.
  const canApprove = isAdmin(managerProfile.role) || await hasPermission(db, managerProfile.id, managerProfile.role, 'content.approve')
  await notifyUsers(db, {
    userIds: [managerProfile.id],
    title: 'Content pending your review',
    body: `${title} · ${data.client?.company_name ?? ''}`,
    href: `/content?item=${data.id}`,
    category: 'content_review',
    ...(canApprove ? { entityType: 'content' as const, entityId: data.id, actions: ['approve' as const, 'reject' as const], pushCategory: 'content' as const } : {}),
  })

  return NextResponse.json(data)
}
