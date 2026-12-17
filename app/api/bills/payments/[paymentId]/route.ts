import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { deletePayment } from '@/lib/bills'
import { isUuid } from '@/lib/billsInput'

/** DELETE /api/bills/payments/[paymentId] — undo a payment. The expense it
 *  created is removed with it; a linked, separately typed expense stays. */
export async function DELETE(_req: NextRequest, { params }: { params: { paymentId: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.paymentId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const res = await deletePayment(serviceRole(auth.user.id), params.paymentId)
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: res.status })
  await logActivity(auth.user, 'delete', 'bill_payment', params.paymentId)
  return NextResponse.json({ success: true })
}
