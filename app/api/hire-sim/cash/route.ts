import { NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { dubaiToday } from '@/lib/cockpit/dates'

export const dynamic = 'force-dynamic'

/** POST { amount, currency?, as_of?, note? } → record today's bank balance
 *  (used for runway). finance.write (owner/admin always). */
export async function POST(req: Request) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const amount = Number(b?.amount)
  if (!Number.isFinite(amount) || amount < -100_000_000 || amount > 1_000_000_000) return NextResponse.json({ error: 'Enter the cash balance.' }, { status: 400 })
  const currency = String(b?.currency ?? 'AED').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) return NextResponse.json({ error: 'Pick a currency.' }, { status: 400 })
  const asOf = typeof b?.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.as_of) && b.as_of <= dubaiToday() ? b.as_of : dubaiToday()
  const { data, error } = await serviceRole(auth.user.id).from('cash_snapshots')
    .insert({ amount: Math.round(amount * 100) / 100, currency, as_of: asOf, note: typeof b?.note === 'string' ? b.note.slice(0, 200) || null : null, created_by: auth.user.id })
    .select('as_of, amount, currency, note').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ snapshot: data })
}
