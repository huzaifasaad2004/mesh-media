import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceRead, requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { loadBills } from '@/lib/bills'
import { parseBill, parseDue } from '@/lib/billsInput'

/** GET /api/bills — every bill with its dues, payments and paid / pending
 *  totals (lib/bills.ts). Same gate as GET /api/expenses. */
export async function GET() {
  const auth = await requireFinanceRead()
  if ('res' in auth) return auth.res
  try {
    const bills = await loadBills(serviceRole())
    return NextResponse.json({ bills })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 400 })
  }
}

/** POST /api/bills — a new bill. Instalments send `dues: [{ due_date,
 *  amount, label?, cheque_number?, cheque_date?, cheque_bank? }]`;
 *  subscriptions / documents send `next_due_date` (+ `amount`, `frequency`). */
export async function POST(req: NextRequest) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => null)
  const bill = parseBill(body)
  if (!bill.ok) return NextResponse.json({ error: bill.error }, { status: 400 })

  const dues: Record<string, unknown>[] = []
  if (Array.isArray(body?.dues)) {
    if (body.dues.length > 60) return NextResponse.json({ error: 'Too many due dates' }, { status: 400 })
    for (const d of body.dues) {
      const due = parseDue(d)
      if (!due.ok) return NextResponse.json({ error: due.error }, { status: 400 })
      dues.push(due.value)
    }
  } else if (body?.next_due_date) {
    const due = parseDue({ due_date: body.next_due_date, amount: body.amount })
    if (!due.ok) return NextResponse.json({ error: due.error }, { status: 400 })
    dues.push(due.value)
  }

  const db = serviceRole(auth.user.id)
  const { data, error } = await db.from('bills').insert({ ...bill.value, created_by: auth.user.id }).select('id, name').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (dues.length) {
    const { error: dErr } = await db.from('bill_dues').insert(dues.map((d) => ({ ...d, bill_id: data.id })))
    if (dErr) {
      await db.from('bills').delete().eq('id', data.id)
      return NextResponse.json({ error: dErr.message }, { status: 400 })
    }
  }
  await logActivity(auth.user, 'create', 'bill', data.id, data.name)
  const [full] = await loadBills(db, { id: data.id })
  return NextResponse.json(full)
}
