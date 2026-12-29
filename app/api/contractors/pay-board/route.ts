import { NextResponse } from 'next/server'
import { requireContractorsRead, serviceRole } from '@/lib/apiAuth'

export const dynamic = 'force-dynamic'

// Who to pay for what: each active contractor, the shoots they crewed that
// have happened and aren't paid yet, their per-shoot fee, and recent payments.
export async function GET() {
  const auth = await requireContractorsRead()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: contractors } = await db.from('contractors')
    .select('id, name, email, phone, status, user_id, shoot_rate')
    .neq('status', 'inactive').order('name')
  const list = (contractors ?? []) as { id: string; name: string; email: string | null; phone: string | null; status: string; user_id: string | null; shoot_rate: number | null }[]
  const ids = list.map((c) => c.id)
  const users = list.map((c) => c.user_id).filter((x): x is string => !!x)
  const monthStart = new Date().toISOString().slice(0, 8) + '01'

  const [crew, payments] = await Promise.all([
    users.length
      ? db.from('shoot_crew').select('user_id, shoot:shoots!inner(id, title, call_at, wrap_at, status, client:clients(company_name))')
          .in('user_id', users).neq('shoot.status', 'cancelled').lt('shoot.call_at', new Date().toISOString())
      : Promise.resolve({ data: [] as any[] }),
    ids.length
      ? db.from('contractor_payments').select('id, contractor_id, shoot_id, amount, currency, description, payment_date')
          .in('contractor_id', ids).order('payment_date', { ascending: false }).limit(300)
      : Promise.resolve({ data: [] as any[] }),
  ])
  const paid = (payments.data ?? []) as any[]
  const paidShoots = new Set(paid.filter((p) => p.shoot_id).map((p) => `${p.contractor_id}:${p.shoot_id}`))

  return NextResponse.json(list.map((c) => {
    const mine = paid.filter((p) => p.contractor_id === c.id)
    const unpaid = ((crew.data ?? []) as any[])
      .filter((r) => r.user_id && r.user_id === c.user_id && !paidShoots.has(`${c.id}:${r.shoot.id}`))
      .map((r) => ({ shoot_id: r.shoot.id, title: r.shoot.title, call_at: r.shoot.call_at, wrapped: r.shoot.status === 'wrapped', client: r.shoot.client?.company_name ?? null }))
      .sort((a, b) => b.call_at.localeCompare(a.call_at))
    return {
      ...c,
      unpaid,
      owed: unpaid.length * Number(c.shoot_rate ?? 0),
      paid_this_month: mine.filter((p) => p.payment_date >= monthStart).reduce((s, p) => s + Number(p.amount), 0),
      recent: mine.slice(0, 8),
    }
  }))
}
