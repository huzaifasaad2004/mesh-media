import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireStaff, serviceRole } from '@/lib/apiAuth'
import { cleanContentFields } from '@/lib/deliverables'
import { logActivity } from '@/lib/activityLog'

// PATCH — set a content item's calendar/media details: post date, platform,
// deliverable type, media type, extra carousel slides, thumbnail, linked
// task. Managers+ for any item; a member only for items they submitted.
// The approval status is NOT editable here (see /review and the portal's
// /respond, which keep the existing approval rules).
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res

  // RLS-scoped read: the caller must be able to see the item at all.
  const { data: item } = await auth.db.from('content_items').select('id, title, client_id, created_by').eq('id', params.id).maybeSingle()
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!MANAGERS.includes(auth.role) && item.created_by !== auth.user.id) {
    return NextResponse.json({ error: 'Only a manager or the person who submitted it can edit this' }, { status: 403 })
  }

  const body = await req.json().catch(() => ({}))
  const parsed = cleanContentFields(body ?? {})
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  if (!Object.keys(parsed.fields).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })

  const db = serviceRole()
  if (parsed.fields.task_id) {
    const { data: task } = await db.from('tasks').select('id, client_id').eq('id', parsed.fields.task_id as string).maybeSingle()
    if (!task || task.client_id !== item.client_id) return NextResponse.json({ error: 'That task belongs to a different client' }, { status: 400 })
  }

  const { data, error } = await db.from('content_items').update(parsed.fields).eq('id', params.id).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'content_item', params.id, `${item.title} · details updated`)
  return NextResponse.json(data)
}
