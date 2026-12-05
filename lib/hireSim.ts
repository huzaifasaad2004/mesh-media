import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll, num, receiptsBetween, salaryCosts } from '@/lib/cockpit/data'
import { dubaiToday, monthRange, shiftMonth } from '@/lib/cockpit/dates'
import { rateToAED, round2 } from '@/lib/fx'
import type { HireBaseline } from '@/lib/hireSimMath'

export const HIRE_CURRENCIES = ['AED', 'PKR', 'USD', 'EUR', 'GBP', 'INR', 'PHP'] as const

/**
 * The agency's numbers the hire simulator starts from (last 6 full months).
 * PAYROLL DATA — callers must have checked owner/admin or payroll.read.
 * `db` is a service-role client.
 */
export async function hireBaseline(db: SupabaseClient): Promise<HireBaseline> {
  const today = dubaiToday()
  const thisMonth = today.slice(0, 7)
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(thisMonth, i - 6))
  const start = `${months[0]}-01`
  const end = monthRange(months[5]).end

  const [receipts, expenses, contractors, payroll, archived, retainers, cash, stages, leads] = await Promise.all([
    receiptsBetween(db, start, end),
    fetchAll<any>((a, b) => db.from('expenses').select('amount, date, source').gte('date', start).lte('date', end).range(a, b)),
    fetchAll<any>((a, b) => db.from('contractor_payments').select('amount, currency, payment_date').gte('payment_date', start).lte('payment_date', end).range(a, b)).catch(() => [] as any[]),
    salaryCosts(db, today, today),
    db.from('profiles').select('id').not('archived_at', 'is', null).then((r) => new Set((r.data ?? []).map((p: any) => p.id as string))),
    db.from('clients').select('monthly_retainer').eq('status', 'active').eq('auto_invoice_retainer', true),
    db.from('cash_snapshots').select('as_of, amount, currency, note').order('as_of', { ascending: false }).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('pipeline_stages').select('id, position').order('position'),
    fetchAll<any>((a, b) => db.from('leads').select('estimated_value, currency, stage_id').eq('status', 'open').not('estimated_value', 'is', null).range(a, b)).catch(() => [] as any[]),
  ])

  const rates: Record<string, number> = { AED: 1 }
  const rate = async (cur: string | null | undefined) => {
    const c = String(cur || 'AED').toUpperCase()
    if (rates[c] === undefined) rates[c] = await rateToAED(db, c).then((r) => r.rate).catch(() => NaN)
    return rates[c]
  }

  const revenueByMonth = months.map((m) => round2(receipts.filter((r) => r.date.startsWith(m)).reduce((s, r) => s + r.net, 0)))
  const expenseTotal = expenses.filter((e) => e.source !== 'salary').reduce((s, e) => s + num(e.amount), 0)
  let freelancerTotal = 0
  for (const c of contractors) {
    const r = await rate(c.currency)
    if (r > 0) freelancerTotal += num(c.amount) * r
  }
  const people = Array.from(payroll.values()).filter((p) => !archived.has(p.userId))

  // Weighted pipeline: later stages are likelier to close (10% → 70%).
  const stageList = stages.data ?? []
  const prob = new Map<string, number>(stageList.map((s: any, i: number) => [s.id, 0.1 + 0.6 * (stageList.length > 1 ? i / (stageList.length - 1) : 0.5)]))
  let open = 0
  let weighted = 0
  for (const l of leads) {
    const r = await rate(l.currency)
    if (!(r > 0)) continue
    const v = num(l.estimated_value) * r
    open += v
    weighted += v * (prob.get(l.stage_id) ?? 0.1)
  }

  let cashOut: HireBaseline['cash'] = null
  if (cash.data) {
    const r = await rate(cash.data.currency)
    if (r > 0) cashOut = { amount: round2(num(cash.data.amount) * r), as_of: cash.data.as_of, note: cash.data.note ?? null }
  }
  for (const c of ['PKR', 'USD']) await rate(c)

  return {
    months,
    revenue_avg: round2(revenueByMonth.reduce((s, v) => s + v, 0) / 6),
    revenue_by_month: revenueByMonth,
    retainers_mrr: round2((retainers.data ?? []).reduce((s: number, c: any) => s + num(c.monthly_retainer), 0)),
    expenses_avg: round2(expenseTotal / 6),
    freelancers_avg: round2(freelancerTotal / 6),
    payroll_monthly: round2(people.reduce((s, p) => s + p.monthlyAED, 0)),
    headcount: people.length,
    cash: cashOut,
    pipeline: { open: round2(open), weighted: round2(weighted), count: leads.length },
    fx: Object.fromEntries(Object.entries(rates).filter(([, v]) => v > 0)),
    start_month: thisMonth,
  }
}

/** Add a currency's rate to the baseline on demand (e.g. a EUR salary). */
export async function withRate(db: SupabaseClient, b: HireBaseline, currency: string) {
  const c = currency.toUpperCase()
  if (b.fx[c]) return b
  const r = await rateToAED(db, c).then((x) => x.rate).catch(() => NaN)
  return r > 0 ? { ...b, fx: { ...b.fx, [c]: r } } : b
}
