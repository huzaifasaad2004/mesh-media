import { NextRequest, NextResponse } from 'next/server'
import { requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { LEAVE_APPROVERS, getLeaveSettings, leaveBalances, todayDubai } from '@/lib/leave'

const num = (v: unknown, max = 365) => {
  if (v === null || v === '' || v === undefined) return null
  const n = Math.round(Number(v) * 2) / 2 // whole or half days
  return Number.isFinite(n) && n >= 0 && n <= max ? n : undefined
}

/** GET ?year= — balances per person. Managers+ see the whole team; everyone
 *  else just themselves. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const year = Number(req.nextUrl.searchParams.get('year')) || Number(todayDubai().slice(0, 4))
  const db = serviceRole()
  let q = db.from('profiles').select('id, full_name, email, avatar_url, role')
    .in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null).order('full_name')
  if (!LEAVE_APPROVERS.includes(auth.role)) q = q.eq('id', auth.user.id)
  const { data: people, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const [balances, settings] = await Promise.all([leaveBalances(db, (people ?? []).map((p) => p.id), year), getLeaveSettings(db)])
  return NextResponse.json({
    year, settings,
    people: (people ?? []).map((p) => ({ id: p.id, name: p.full_name || p.email, avatar_url: p.avatar_url, balance: balances.get(p.id) })),
  })
}

/** PUT { user_id, year, annual_days?, sick_days?, carried_over? } — one
 *  person's allowance for a year (empty = agency default). Admins, or anyone
 *  given team.manage. */
export async function PUT(req: NextRequest) {
  const auth = await requireRoles(['owner', 'admin'], 'team.manage')
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const year = Number(b.year)
  if (typeof b.user_id !== 'string' || !Number.isInteger(year) || year < 2020 || year > 2100) {
    return NextResponse.json({ error: 'Person and year are required' }, { status: 400 })
  }
  const annual = num(b.annual_days), sick = num(b.sick_days), carried = num(b.carried_over)
  if (annual === undefined || sick === undefined || carried === undefined) {
    return NextResponse.json({ error: 'Days must be between 0 and 365' }, { status: 400 })
  }
  const db = serviceRole(auth.user.id)
  const { data, error } = await db.from('leave_allowances').upsert({
    user_id: b.user_id, year, annual_days: annual, sick_days: sick, carried_over: carried ?? 0,
    updated_at: new Date().toISOString(), updated_by: auth.user.id,
  }, { onConflict: 'user_id,year' }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'leave_allowance', b.user_id, `${year}: annual ${annual ?? 'default'}, sick ${sick ?? 'default'}, carried ${carried ?? 0}`)
  return NextResponse.json(data)
}
