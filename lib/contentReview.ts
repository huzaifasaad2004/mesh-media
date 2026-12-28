import type { SupabaseClient, User } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { COMPANY } from '@/lib/company'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#039;')

/** A manager's sign-off on submitted content: 'forward' sends it to the
 *  client, 'reject' returns it to the team. Shared by the Content page and
 *  the Approve / Send back buttons on notifications. The caller has already
 *  checked `content.approve` (requireContentApprove). */
export async function reviewContentItem(db: SupabaseClient, opts: {
  id: string; decision: 'forward' | 'reject'; comment?: string | null; user: User; baseUrl: string
}): Promise<{ ok: true; item: any } | { ok: false; status: number; error: string }> {
  const status = opts.decision === 'forward' ? 'pending_client' : opts.decision === 'reject' ? 'manager_rejected' : null
  if (!status) return { ok: false, status: 400, error: 'Invalid decision' }
  const comment = typeof opts.comment === 'string' ? opts.comment.trim().slice(0, 2000) || null : null

  const { data: item } = await db.from('content_items')
    .select('id, title, status, created_by, client_id, client:clients(company_name, email, contact_person)')
    .eq('id', opts.id).single()
  if (!item) return { ok: false, status: 404, error: 'Not found' }
  if (item.status !== 'pending_manager') {
    return { ok: false, status: 409, error: `This item is already ${String(item.status).replace('_', ' ')}` }
  }

  const { data: updated, error } = await db.from('content_items').update({
    status,
    manager_id: opts.user.id,
    manager_comment: comment,
    manager_decided_at: new Date().toISOString(),
  }).eq('id', opts.id).eq('status', 'pending_manager').select().maybeSingle()
  if (error) return { ok: false, status: 400, error: error.message }
  if (!updated) return { ok: false, status: 409, error: 'This item was already reviewed' }

  // Buttons on the reviewer's notification are spent.
  await db.from('notifications').update({
    read: true, available_actions: [], action_completed_at: new Date().toISOString(), action_completed_by: opts.user.id,
  }).eq('entity_type', 'content').eq('entity_id', opts.id)

  await logActivity(opts.user, 'update', 'content_item', opts.id, `${item.title} → ${status}`)

  // Tell the creator either way — never the client on a rejection.
  if (item.created_by) {
    await notifyUsers(db, {
      userIds: [item.created_by],
      title: opts.decision === 'forward' ? 'Content forwarded to client' : 'Content sent back for changes',
      body: `${item.title}${comment ? ` — ${comment}` : ''}`,
      href: '/content',
      category: 'content_review',
    })
  }

  // Forwarding to the client — email them, matching the quotation/document-request pattern.
  const client = (item as any).client
  if (opts.decision === 'forward' && process.env.RESEND_API_KEY && client?.email) {
    const resend = new Resend(process.env.RESEND_API_KEY)
    await resend.emails.send({
      from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'hello@m3m.ae'}>`,
      to: client.email,
      subject: `Ready for your review: ${item.title}`,
      html: `<p>Dear ${escapeHtml(client.contact_person ?? client.company_name ?? '')},</p>
<p>New content is ready for your review: <strong>${escapeHtml(item.title)}</strong>.</p>
<p><a href="${opts.baseUrl}/portal">Review in your portal →</a></p>
<p>${COMPANY.name}</p>`,
    }).catch(() => {})
  }

  return { ok: true, item: updated }
}

/** How long a manager can pull a post back after sending it to the client. */
export const UNDO_FORWARD_HOURS = 48

/** Undo "Approve & send": while the client hasn't answered yet (and within
 *  UNDO_FORWARD_HOURS), the post goes back to "awaiting manager", which hides
 *  it from the client portal again. The email already sent can't be recalled. */
export async function undoContentForward(db: SupabaseClient, opts: { id: string; user: User }):
  Promise<{ ok: true; item: any } | { ok: false; status: number; error: string }> {
  const { data: item } = await db.from('content_items')
    .select('id, title, status, manager_decided_at').eq('id', opts.id).single()
  if (!item) return { ok: false, status: 404, error: 'Not found' }
  if (item.status === 'client_approved' || item.status === 'client_declined') {
    return { ok: false, status: 409, error: 'The client has already answered, so it can’t be pulled back' }
  }
  if (item.status !== 'pending_client') return { ok: false, status: 409, error: 'This item isn’t with the client' }
  const sentAt = item.manager_decided_at ? Date.parse(item.manager_decided_at) : NaN
  if (!Number.isFinite(sentAt) || Date.now() - sentAt > UNDO_FORWARD_HOURS * 3600_000) {
    return { ok: false, status: 409, error: `It was sent more than ${UNDO_FORWARD_HOURS} hours ago, so it can’t be undone` }
  }

  const { data: updated, error } = await db.from('content_items').update({
    status: 'pending_manager', manager_comment: null, manager_decided_at: null,
  }).eq('id', opts.id).eq('status', 'pending_client').select().maybeSingle()
  if (error) return { ok: false, status: 400, error: error.message }
  if (!updated) return { ok: false, status: 409, error: 'The client has just answered, so it can’t be pulled back' }

  await logActivity(opts.user, 'update', 'content_item', opts.id, `${item.title} → pulled back from the client`)
  return { ok: true, item: updated }
}
