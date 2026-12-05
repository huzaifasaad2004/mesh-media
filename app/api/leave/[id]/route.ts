import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { LEAVE_APPROVERS, LEAVE_LABEL, dateRangeLabel, decideLeave, todayDubai, type LeaveRequest } from '@/lib/leave'

/** PATCH — { decision: 'approve' | 'reject', note? } (managers), or
 *  { action: 'cancel' } (the person: anything pending, or approved leave
 *  that hasn't started yet). */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const db = serviceRole(auth.user.id)

  if (b.decision === 'approve' || b.decision === 'reject') {
    const result = await decideLeave(db, { id: params.id, decision: b.decision, note: b.note, user: auth.user, role: auth.role })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result.request)
  }

  if (b.action === 'cancel') {
    const { data: r } = await db.from('leave_requests').select('*').eq('id', params.id).maybeSingle()
    if (!r || (r.user_id !== auth.user.id && !LEAVE_APPROVERS.includes(auth.role))) {
      return NextResponse.json({ error: 'Leave request not found' }, { status: 404 })
    }
    const req_ = r as LeaveRequest
    const startedAlready = req_.start_date <= todayDubai()
    if (req_.status !== 'pending' && !(req_.status === 'approved' && !startedAlready)) {
      return NextResponse.json({ error: req_.status === 'approved' ? 'This leave has already started' : `This request is already ${req_.status}` }, { status: 409 })
    }
    const { data, error } = await db.from('leave_requests').update({ status: 'cancelled' })
      .eq('id', params.id).eq('status', req_.status).select('*').maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    if (!data) return NextResponse.json({ error: 'This request just changed — refresh and try again' }, { status: 409 })
    await db.from('notifications').update({ available_actions: [], read: true })
      .eq('entity_type', 'leave').eq('entity_id', params.id)
    const what = `${LEAVE_LABEL[req_.type]} · ${dateRangeLabel(req_.start_date, req_.end_date)}`
    // Approved leave being cancelled changes the team's plans — tell whoever approved it.
    if (req_.status === 'approved' && req_.decided_by && req_.decided_by !== auth.user.id) {
      await notifyUsers(db, { userIds: [req_.decided_by], title: 'Leave cancelled', body: what, href: '/leave', category: 'approval_request', email: false }).catch(() => {})
    }
    await logActivity(auth.user, 'cancel', 'leave_request', params.id, what)
    return NextResponse.json(data)
  }

  return NextResponse.json({ error: 'Nothing to do' }, { status: 400 })
}
