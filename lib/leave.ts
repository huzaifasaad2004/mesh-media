import type { SupabaseClient, User } from '@supabase/supabase-js'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'

/** Leave requests, balances and the team calendar.
 *  Tables: leave_requests / leave_allowances / leave_settings / public_holidays
 *  (supabase/migrations/20261206120000_people_ops.sql). */

export * from '@/lib/leaveShared'
import { LEAVE_APPROVERS, LEAVE_LABEL, dateRangeLabel, daysLabel, workingDays, type LeaveRequest, type LeaveSettings, type LeaveType } from '@/lib/leaveShared'

const DEFAULTS: LeaveSettings = { annual_days: 30, sick_days: 15, weekend_days: [0, 6] }

export async function getLeaveSettings(db: SupabaseClient): Promise<LeaveSettings> {
  const { data } = await db.from('leave_settings').select('annual_days, sick_days, weekend_days').eq('id', 1).maybeSingle()
  if (!data) return DEFAULTS
  return {
    annual_days: Number(data.annual_days ?? DEFAULTS.annual_days),
    sick_days: Number(data.sick_days ?? DEFAULTS.sick_days),
    weekend_days: Array.isArray(data.weekend_days) ? data.weekend_days.map(Number) : DEFAULTS.weekend_days,
  }
}

export async function getHolidays(db: SupabaseClient, from: string, to: string) {
  const { data } = await db.from('public_holidays').select('id, day, name').gte('day', from).lte('day', to).order('day')
  return (data ?? []) as { id: string; day: string; name: string }[]
}

export type Balance = {
  year: number
  annual: { allowance: number; carried_over: number; used: number; pending: number; remaining: number }
  sick: { allowance: number; used: number; pending: number; remaining: number }
  unpaid: { used: number; pending: number }
  other: { used: number; pending: number }
}

/** Balances for these people in a calendar year (days are counted inside the
 *  year only, so a request over New Year is split correctly). */
export async function leaveBalances(db: SupabaseClient, userIds: string[], year: number) {
  const from = `${year}-01-01`, to = `${year}-12-31`
  const [settings, holidays, { data: allowances }, { data: requests }] = await Promise.all([
    getLeaveSettings(db),
    getHolidays(db, from, to),
    db.from('leave_allowances').select('user_id, annual_days, sick_days, carried_over').eq('year', year).in('user_id', userIds),
    db.from('leave_requests').select('user_id, type, start_date, end_date, start_half, end_half, status')
      .in('user_id', userIds).in('status', ['pending', 'approved']).lte('start_date', to).gte('end_date', from),
  ])
  const holidaySet = new Set(holidays.map((h) => h.day))
  const allowanceBy = new Map((allowances ?? []).map((a: any) => [a.user_id, a]))
  const out = new Map<string, Balance>()
  for (const id of userIds) {
    const a: any = allowanceBy.get(id)
    const annual = a?.annual_days != null ? Number(a.annual_days) : settings.annual_days
    const sick = a?.sick_days != null ? Number(a.sick_days) : settings.sick_days
    out.set(id, {
      year,
      annual: { allowance: annual, carried_over: Number(a?.carried_over ?? 0), used: 0, pending: 0, remaining: 0 },
      sick: { allowance: sick, used: 0, pending: 0, remaining: 0 },
      unpaid: { used: 0, pending: 0 },
      other: { used: 0, pending: 0 },
    })
  }
  for (const r of (requests ?? []) as LeaveRequest[]) {
    const b = out.get(r.user_id)
    if (!b) continue
    const n = workingDays(r, settings.weekend_days, holidaySet, { from, to })
    const bucket = b[r.type as LeaveType]
    if (r.status === 'approved') bucket.used += n
    else bucket.pending += n
  }
  for (const b of Array.from(out.values())) {
    b.annual.remaining = Math.round((b.annual.allowance + b.annual.carried_over - b.annual.used) * 10) / 10
    b.sick.remaining = Math.round((b.sick.allowance - b.sick.used) * 10) / 10
  }
  return out
}

/** Approved leave covering a day → who's off (and whether only for half of it). */
export async function onLeaveOn(db: SupabaseClient, day: string) {
  const { data } = await db.from('leave_requests').select('user_id, type, start_date, end_date, start_half, end_half')
    .eq('status', 'approved').lte('start_date', day).gte('end_date', day)
  const out = new Map<string, { type: LeaveType; half: boolean }>()
  for (const r of (data ?? []) as LeaveRequest[]) {
    const half = (r.start_date === day && r.start_half) || (r.end_date === day && r.end_date !== r.start_date && r.end_half)
    out.set(r.user_id, { type: r.type, half })
  }
  return out
}

/** Approve or reject a pending request — shared by the Leave page, the
 *  Approvals page and the Approve / Reject buttons on notifications.
 *  The caller has already checked the role (LEAVE_APPROVERS). */
export async function decideLeave(db: SupabaseClient, opts: {
  id: string; decision: 'approve' | 'reject'; user: User; role: string; note?: string | null
}): Promise<{ ok: true; request: LeaveRequest; message: string } | { ok: false; status: number; error: string }> {
  if (!LEAVE_APPROVERS.includes(opts.role)) return { ok: false, status: 403, error: 'Only managers can decide leave' }
  const { data: existing } = await db.from('leave_requests').select('id, user_id, status').eq('id', opts.id).maybeSingle()
  if (!existing) return { ok: false, status: 404, error: 'Leave request not found' }
  // Nobody signs off their own leave — except the owner, who has nobody above them.
  if (existing.user_id === opts.user.id && opts.role !== 'owner') {
    return { ok: false, status: 403, error: 'Someone else needs to approve your own leave' }
  }
  const status = opts.decision === 'approve' ? 'approved' : 'rejected'
  const note = typeof opts.note === 'string' ? opts.note.trim().slice(0, 1000) || null : null
  const { data, error } = await db.from('leave_requests')
    .update({ status, decided_by: opts.user.id, decided_at: new Date().toISOString(), decision_note: note })
    .eq('id', opts.id).eq('status', 'pending').select('*').maybeSingle()
  if (error) return { ok: false, status: 400, error: error.message }
  if (!data) return { ok: false, status: 409, error: 'This leave request was already decided' }
  const r = data as LeaveRequest

  // Every approver's buttons go away once one of them has decided.
  await db.from('notifications').update({
    read: true, available_actions: [], action_completed_at: new Date().toISOString(), action_completed_by: opts.user.id,
  }).eq('entity_type', 'leave').eq('entity_id', r.id)

  const what = `${LEAVE_LABEL[r.type]} · ${dateRangeLabel(r.start_date, r.end_date)} (${daysLabel(Number(r.days))})`
  await notifyUsers(db, {
    userIds: [r.user_id],
    title: status === 'approved' ? 'Leave approved ✓' : 'Leave not approved',
    body: `${what}${note ? ` — ${note}` : ''}`,
    href: '/leave', category: 'approval_request',
  }).catch(() => {})
  await logActivity(opts.user, status === 'approved' ? 'approve' : 'reject', 'leave_request', r.id, what)
  return { ok: true, request: r, message: status === 'approved' ? 'Leave approved' : 'Leave rejected' }
}
