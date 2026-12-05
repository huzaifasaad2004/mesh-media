import { NextRequest, NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { contentCommentAccess } from '@/lib/contentComments'

// PATCH { resolved: boolean } — staff or the item's client mark a pin done.
export async function PATCH(req: NextRequest, { params }: { params: { id: string; commentId: string } }) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const admin = serviceRole()
  const access = await contentCommentAccess(admin, auth.db, auth.user.id, auth.role, params.id)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  const input = await req.json().catch(() => ({}))
  if (typeof input?.resolved !== 'boolean') return NextResponse.json({ error: 'resolved must be true or false' }, { status: 400 })
  const { data, error } = await admin.from('content_item_comments')
    .update(input.resolved ? { resolved_at: new Date().toISOString(), resolved_by: auth.user.id } : { resolved_at: null, resolved_by: null })
    .eq('id', params.commentId).eq('content_item_id', params.id).select('id, resolved_at').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
  return NextResponse.json(data)
}

// DELETE — only the author, and only while nobody else has replied.
export async function DELETE(_req: NextRequest, { params }: { params: { id: string; commentId: string } }) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const admin = serviceRole()
  const access = await contentCommentAccess(admin, auth.db, auth.user.id, auth.role, params.id)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  const { data: comment } = await admin.from('content_item_comments').select('id, author_id').eq('id', params.commentId).eq('content_item_id', params.id).maybeSingle()
  if (!comment) return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
  if (comment.author_id !== auth.user.id) return NextResponse.json({ error: 'You can only delete your own comments' }, { status: 403 })
  const { data: replies } = await admin.from('content_item_comments').select('id').eq('parent_id', params.commentId).neq('author_id', auth.user.id).limit(1)
  if (replies?.length) return NextResponse.json({ error: 'Someone has already replied — mark it resolved instead' }, { status: 400 })
  const { error } = await admin.from('content_item_comments').delete().eq('id', params.commentId)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ success: true })
}
