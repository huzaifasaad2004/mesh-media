import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { addDays } from '@/lib/cockpit/dates'
import { isUuid } from '@/lib/billsInput'

/** GET /api/bills/dues/[dueId]/candidates — expenses already typed in that
 *  could be this due's payment (within 60 days, not more than what's left,
 *  not linked to any bill yet), for "Link an existing expense". */
export async function GET(_req: NextRequest, { params }: { params: { dueId: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.dueId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const db = serviceRole()
  const { data: due } = await db.from('bill_dues').select('id, due_date, amount').eq('id', params.dueId).maybeSingle()
  if (!due) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: pays } = await db.from('bill_payments').select('amount').eq('due_id', due.id)
  const left = Number(due.amount) - (pays ?? []).reduce((s, p) => s + Number(p.amount), 0)
  const { data: expenses, error } = await db.from('expenses')
    .select('id, description, amount, date, category, vendor')
    .gte('date', addDays(due.due_date, -60)).lte('date', addDays(due.due_date, 60))
    .lte('amount', Math.max(0, left) + 0.01)
    .or('source.is.null,source.neq.salary')
    .order('date', { ascending: false }).limit(100)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const ids = (expenses ?? []).map((e) => e.id)
  const { data: linked } = ids.length ? await db.from('bill_payments').select('expense_id').in('expense_id', ids) : { data: [] }
  const taken = new Set((linked ?? []).map((l) => l.expense_id))
  return NextResponse.json((expenses ?? []).filter((e) => !taken.has(e.id)))
}
