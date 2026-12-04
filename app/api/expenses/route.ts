import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceRead, requireFinanceWrite, serviceRole, stripProtected } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { canSeePayroll } from '@/lib/payrollAccess'

export async function GET() {
  const auth = await requireFinanceRead()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const all = () => db.from('expenses').select('*, client:clients(company_name)').order('date', { ascending: false })
  // Automatic salary expenses name the person and their pay — payroll people only.
  let { data, error } = await (await canSeePayroll(db, auth.user.id, auth.role) ? all() : all().or('source.is.null,source.neq.salary'))
  // Before the ads/finance migration there is no `source` column (and no salary rows).
  if (error?.code === '42703') ({ data, error } = await all())
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

export async function POST(req: NextRequest) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const { source: _s, source_key: _k, salary_id: _sid, salary_payment_id: _pid, ...body } = stripProtected(await req.json())
  // Record who added it (stripProtected removes any client-supplied value).
  // Automatic-expense columns are only ever set by the server jobs.
  const { data, error } = await serviceRole().from('expenses').insert({ ...body, created_by: auth.user.id }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'create', 'expense', data.id, data.description)
  return NextResponse.json(data)
}
