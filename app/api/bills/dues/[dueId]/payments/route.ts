import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { recordPayment } from '@/lib/bills'
import { isUuid, parsePayment } from '@/lib/billsInput'

/** POST /api/bills/dues/[dueId]/payments — record money paid against a due:
 *  `{ amount, paid_on, method, reference?, notes? }` creates the company
 *  expense for it; add `expense_id` to link an expense that already exists
 *  instead (nothing is added twice). */
export async function POST(req: NextRequest, { params }: { params: { dueId: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.dueId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = parsePayment(await req.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const res = await recordPayment(serviceRole(auth.user.id), { dueId: params.dueId, ...parsed.value, userId: auth.user.id })
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: res.status })
  await logActivity(auth.user, 'create', 'bill_payment', res.payment.id, `AED ${res.payment.amount}`)
  return NextResponse.json(res)
}
