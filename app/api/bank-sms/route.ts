import { NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'

/** GET /api/bank-sms — my detected bank purchases (waiting first, then the
 *  last 30 answered) and whether my phone is connected. */
export async function GET() {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const cols = 'id, amount, currency, merchant, card_last4, occurred_on, description, category, status, expense_id, created_at, raw_text'
  const [pending, recent, key] = await Promise.all([
    db.from('bank_sms_items').select(cols).eq('user_id', auth.user.id).eq('status', 'pending').order('created_at', { ascending: false }).limit(100),
    db.from('bank_sms_items').select(cols).eq('user_id', auth.user.id).neq('status', 'pending').order('decided_at', { ascending: false }).limit(30),
    db.from('bank_sms_keys').select('created_at, last_used_at').eq('user_id', auth.user.id).maybeSingle(),
  ])
  if (pending.error) return NextResponse.json({ error: pending.error.message }, { status: 400 })
  return NextResponse.json({
    pending: pending.data ?? [], recent: recent.data ?? [],
    connected: !!key.data, key_created_at: key.data?.created_at ?? null, last_used_at: key.data?.last_used_at ?? null,
  })
}
