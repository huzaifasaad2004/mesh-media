import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { isAdmin } from '@/lib/roles'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import {
  LEAVE_APPROVERS, LEAVE_LABEL, LEAVE_TYPES, dateRangeLabel, daysLabel, getHolidays, getLeaveSettings,
  isIsoDate, leaveBalances, todayDubai, workingDays, type LeaveType,
} from '@/lib/leave'

const PERSON = 'person:profiles!leave_requests_user_id_fkey(id, full_name, email, avatar_url)'

/** GET — your own leave + balance for the year; approvers also get the
 *  team's pending requests. `?scope=team` (approvers): the team's requests,
 *  newest first (`&status=pending|approved|rejected|cancelled|all`). */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const canApprove = LEAVE_APPROVERS.includes(auth.role)
  const db = serviceRole()
  const sp = req.nextUrl.searchParams

  if (sp.get('scope') === 'team') {
    if (!canApprove) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
    const status = sp.get('status') ?? 'all'
    let q = db.from('leave_requests').select(`*, ${PERSON}`).order('created_at', { ascending: false }).limit(200)
    if (status !== 'all') q = q.eq('status', status)
    const { data, error } = await q
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json({ requests: data ?? [] })
  }

  const year = Number(sp.get('year')) || Number(todayDubai().slice(0, 4))
  const [{ data: mine, error }, balances, teamPending] = await Promise.all([
    db.from('leave_requests').select('*').eq('user_id', auth.user.id)
      .gte('end_date', `${year - 1}-01-01`).order('start_date', { ascending: false }).limit(100),
    leaveBalances(db, [auth.user.id], year),
    canApprove
      ? db.from('leave_requests').select(`*, ${PERSON}`).eq('status', 'pending').order('start_date').limit(100)
      : Promise.resolve({ data: [] as any[] }),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({
    me: auth.user.id, year, can_approve: canApprove, can_manage: isAdmin(auth.role),
    balance: balances.get(auth.user.id), requests: mine ?? [],
    // Approvers never see their own request as something for them to decide
    // (the owner, who has nobody above them, is the exception).
    team_pending: (teamPending.data ?? []).filter((r: any) => r.user_id !== auth.user.id || auth.role === 'owner'),
  })
}

/** POST — ask for leave. Body: { type, start_date, end_date?, start_half?,
 *  end_half?, note?, attachment_path? }. Managers get Approve / Reject
 *  buttons on the notification. */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))

  const type = b.type as LeaveType
  if (!LEAVE_TYPES.includes(type)) return NextResponse.json({ error: 'Pick a type of leave' }, { status: 400 })
  if (!isIsoDate(b.start_date)) return NextResponse.json({ error: 'Pick the first day' }, { status: 400 })
  const start: string = b.start_date
  const end: string = isIsoDate(b.end_date) ? b.end_date : start
  if (end < start) return NextResponse.json({ error: 'The last day can’t be before the first day' }, { status: 400 })
  if (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`) > 120 * 86400_000) {
    return NextResponse.json({ error: 'That’s more than 120 days — split it into shorter requests' }, { status: 400 })
  }
  const startHalf = b.start_half === true
  const endHalf = end !== start && b.end_half === true
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 2000) || null : null
  // Only a file this person uploaded themselves (POST /api/leave/attachment).
  const attachment = typeof b.attachment_path === 'string' && b.attachment_path.startsWith(`${auth.user.id}/`) && !b.attachment_path.includes('..')
    ? b.attachment_path : null

  const db = serviceRole(auth.user.id)
  const [settings, holidays] = await Promise.all([getLeaveSettings(db), getHolidays(db, start, end)])
  const days = workingDays({ start_date: start, end_date: end, start_half: startHalf, end_half: endHalf }, settings.weekend_days, new Set(holidays.map((h) => h.day)))
  if (days <= 0) return NextResponse.json({ error: 'Those dates are all weekends or public holidays — no leave needed' }, { status: 400 })

  const { data: overlap } = await db.from('leave_requests').select('id, start_date, end_date')
    .eq('user_id', auth.user.id).in('status', ['pending', 'approved']).lte('start_date', end).gte('end_date', start).limit(1)
  if (overlap?.length) {
    return NextResponse.json({ error: `You already have leave on those dates (${dateRangeLabel(overlap[0].start_date, overlap[0].end_date)})` }, { status: 409 })
  }

  const { data, error } = await db.from('leave_requests').insert({
    user_id: auth.user.id, type, start_date: start, end_date: end, start_half: startHalf, end_half: endHalf,
    days, note, attachment_path: attachment,
  }).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  // Heads-up for the approver when annual leave goes past the balance.
  let over = ''
  if (type === 'annual') {
    const bal = (await leaveBalances(db, [auth.user.id], Number(start.slice(0, 4)))).get(auth.user.id)
    if (bal && bal.annual.remaining - bal.annual.pending < 0) over = ` · over balance by ${daysLabel(-(bal.annual.remaining - bal.annual.pending))}`
  }

  const [{ data: approvers }, { data: me }] = await Promise.all([
    db.from('profiles').select('id').in('role', LEAVE_APPROVERS).is('archived_at', null),
    db.from('profiles').select('full_name, email').eq('id', auth.user.id).single(),
  ])
  const who = me?.full_name || me?.email || 'A team member'
  const what = `${LEAVE_LABEL[type]} · ${dateRangeLabel(start, end)} (${daysLabel(days)})`
  await notifyUsers(db, {
    userIds: (approvers ?? []).map((a: any) => a.id).filter((id: string) => id !== auth.user.id),
    title: `Leave request: ${who}`,
    body: `${what}${over}${note ? ` — ${note.slice(0, 140)}` : ''}`,
    href: '/leave?tab=requests',
    category: 'approval_request',
    entityType: 'leave', entityId: data.id, actions: ['approve', 'reject'],
  }).catch(() => {})
  await logActivity(auth.user, 'create', 'leave_request', data.id, what)
  return NextResponse.json(data)
}
