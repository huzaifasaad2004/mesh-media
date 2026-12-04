import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole, stripProtected } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { canEditPayroll } from '@/lib/payrollAccess'

/** Salary expenses (added automatically when pay is recorded) can only be
 *  changed by payroll people. Before the ads/finance migration there's no
 *  `source` column — every expense is a normal one. */
async function salaryGuard(id: string, userId: string, role: string) {
  const db = serviceRole()
  const { data, error } = await db.from('expenses').select('source').eq('id', id).maybeSingle()
  if (error || data?.source !== 'salary') return null
  return await canEditPayroll(db, userId, role) ? null : NextResponse.json({ error: 'Not allowed' }, { status: 403 })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const denied = await salaryGuard(params.id, auth.user.id, auth.role)
  if (denied) return denied
  const { source: _s, source_key: _k, salary_id: _sid, salary_payment_id: _pid, ...body } = stripProtected(await req.json())
  const { data, error } = await serviceRole().from('expenses').update(body).eq('id', params.id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'expense', params.id, data.description)
  return NextResponse.json(data)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const denied = await salaryGuard(params.id, auth.user.id, auth.role)
  if (denied) return denied
  const { data: existing } = await serviceRole().from('expenses').select('description').eq('id', params.id).single()
  const { error } = await serviceRole().from('expenses').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'expense', params.id, existing?.description)
  return NextResponse.json({ success: true })
}
