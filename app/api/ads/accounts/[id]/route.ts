import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireFinanceWrite, requireRoles, serviceRole } from '@/lib/apiAuth'
import { upsertAdSpendExpenses, type AdAccountRow } from '@/lib/adsHub'

/** Expense settings for one ad account (finance.write):
 *  { auto_expense?: boolean, expense_from?: 'YYYY-MM' | 'YYYY-MM-DD' }
 *  `expense_from` = first month whose spend is recorded automatically —
 *  earlier months were (or will be) entered by hand, so they're left alone. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (typeof b.auto_expense === 'boolean') patch.auto_expense = b.auto_expense
  if (typeof b.expense_from === 'string' && /^\d{4}-\d{2}(-\d{2})?$/.test(b.expense_from)) patch.expense_from = `${b.expense_from.slice(0, 7)}-01`
  if (Object.keys(patch).length === 1) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })

  const db = serviceRole()
  const { data, error } = await db.from('ad_accounts').update(patch).eq('id', params.id).select('*').single()
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Ad account not found' }, { status: 400 })

  // Turning it on (or moving the start month) records the months now covered.
  let expenses: unknown = []
  if (data.auto_expense) {
    const months: string[] = []
    const d = new Date(`${String(data.expense_from).slice(0, 7)}-01T12:00:00Z`)
    while (d <= new Date() && months.length < 24) { months.push(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() + 1) }
    expenses = await upsertAdSpendExpenses(db, data as AdAccountRow, months, auth.user.id).catch((e) => ({ error: e instanceof Error ? e.message : 'failed' }))
  }
  const { access_token_encrypted: _secret, ...safe } = data
  return NextResponse.json({ account: safe, expenses })
}

/** Disconnect (managers). Cached numbers go with it; expenses already
 *  recorded stay in the books. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const { error } = await serviceRole().from('ad_accounts').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ success: true })
}
