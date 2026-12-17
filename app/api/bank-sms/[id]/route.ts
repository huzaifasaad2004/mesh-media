import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { rateToAED, round2 } from '@/lib/fx'
import { BANK_CATEGORIES } from '@/lib/bankSms'

/**
 * POST /api/bank-sms/:id  { action: 'add' | 'dismiss', category?, description?, client_id? }
 * Used by the app's "Bank texts" screen and the notification buttons.
 * 'add' saves a company expense (in AED — a USD card charge is converted at
 * today's rate and the original kept), 'dismiss' marks it "not company".
 * Only the person the text belongs to can answer it, once.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const action = body.action
  if (action !== 'add' && action !== 'dismiss') return NextResponse.json({ error: 'Invalid action' }, { status: 400 })

  const db = serviceRole(auth.user.id)
  const { data: item } = await db.from('bank_sms_items').select('*').eq('id', params.id).eq('user_id', auth.user.id).maybeSingle()
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (item.status !== 'pending') {
    return NextResponse.json({ error: item.status === 'added' ? 'Already added as an expense' : 'Already marked as not company', expense_id: item.expense_id }, { status: 409 })
  }

  if (action === 'dismiss') {
    const { data } = await db.from('bank_sms_items').update({ status: 'dismissed', decided_at: new Date().toISOString() })
      .eq('id', item.id).eq('status', 'pending').select('id').maybeSingle()
    if (!data) return NextResponse.json({ error: 'Already answered' }, { status: 409 })
    return NextResponse.json({ success: true, message: 'Marked as not company' })
  }

  // Claim it first so two presses can't make two expenses.
  const { data: claimed } = await db.from('bank_sms_items').update({ status: 'added', decided_at: new Date().toISOString() })
    .eq('id', item.id).eq('status', 'pending').select('id').maybeSingle()
  if (!claimed) return NextResponse.json({ error: 'Already answered' }, { status: 409 })

  const category = (BANK_CATEGORIES as readonly string[]).includes(body.category) ? body.category : (item.category ?? 'other')
  const description = String(body.description ?? '').trim().slice(0, 200) || item.description || item.merchant || 'Card purchase'
  const currency = String(item.currency || 'AED').toUpperCase()
  let amount = Number(item.amount)
  let fx: { original_amount: number; original_currency: string; fx_rate: number; fx_source: string; fx_date: string } | null = null
  if (currency !== 'AED') {
    try {
      const r = await rateToAED(db, currency)
      fx = { original_amount: amount, original_currency: currency, fx_rate: r.rate, fx_source: r.source, fx_date: r.date }
      amount = round2(amount * r.rate)
    } catch {
      await db.from('bank_sms_items').update({ status: 'pending', decided_at: null }).eq('id', item.id)
      return NextResponse.json({ error: `Couldn’t get today’s ${currency} rate — open the app and add it by hand` }, { status: 502 })
    }
  }

  const card = item.card_last4 ? ` · card ••${item.card_last4}` : ''
  const row: Record<string, unknown> = {
    description, category, amount, date: item.occurred_on, vendor: item.merchant,
    client_id: typeof body.client_id === 'string' && body.client_id ? body.client_id : null,
    receipt_notes: `From a bank text${card}`, created_by: auth.user.id, ...(fx ?? {}),
  }
  const { data: expense, error } = await db.from('expenses').insert(row).select('id').single()
  if (error || !expense) {
    await db.from('bank_sms_items').update({ status: 'pending', decided_at: null }).eq('id', item.id)
    return NextResponse.json({ error: error?.message ?? 'Couldn’t save the expense' }, { status: 400 })
  }
  await db.from('bank_sms_items').update({ expense_id: expense.id }).eq('id', item.id)
  await logActivity(auth.user, 'create', 'expense', expense.id, description)
  return NextResponse.json({
    success: true, expense_id: expense.id,
    message: `${description} · AED ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} added to expenses`,
  })
}
