import type { SupabaseClient } from '@supabase/supabase-js'
import { money, monthLabel, rateToAED, round2 } from '@/lib/fx'

/**
 * Salaries → expenses. Whenever a salary is paid (single "Record payment",
 * the monthly "Run payroll", or an edit to a payment) we upsert ONE expense
 * per salary per month (`salary:<salary id>:<YYYY-MM>`), converted to AED.
 * The original amount, currency and the rate used are stored on the expense.
 *
 * Re-running never duplicates. Once a month's expense exists its exchange
 * rate is kept, so the books don't drift each time the job runs — only a
 * changed payment amount updates it (still at the original rate).
 *
 * Finance reports already subtract salary payments separately; they now skip
 * these rows to avoid counting pay twice (see app/api/finance/reports).
 * Visibility: payroll people only (RLS policy + /api/expenses filter).
 */

export const SALARY_SOURCE = 'salary'
export const SALARY_CATEGORY = 'freelancer' // shown as "Salaries & Freelancers"

type Result = { key: string; status: 'created' | 'updated' | 'unchanged' | 'skipped'; error?: string }

export async function recordSalaryExpense(db: SupabaseClient, paymentId: string, userId: string | null = null): Promise<Result> {
  const { data: payment, error } = await db.from('salary_payments')
    .select('id, salary_id, profile_id, amount, payment_date, period, salary:salaries(id, currency, profile:profiles(full_name))')
    .eq('id', paymentId).single()
  if (error || !payment) return { key: paymentId, status: 'skipped', error: error?.message ?? 'Payment not found' }
  const salary: any = Array.isArray(payment.salary) ? payment.salary[0] : payment.salary
  if (!payment.salary_id || !salary) return { key: paymentId, status: 'skipped', error: 'Payment has no salary' }

  const period: string = payment.period || String(payment.payment_date).slice(0, 7)
  const key = `${SALARY_SOURCE}:${payment.salary_id}:${period}`
  const currency = String(salary.currency || 'AED').toUpperCase()

  // Everything paid against this salary for the month (normally one payment).
  const { data: monthPayments } = await db.from('salary_payments')
    .select('id, amount, payment_date').eq('salary_id', payment.salary_id).eq('period', period)
  const rows = monthPayments?.length ? monthPayments : [payment]
  const original = round2(rows.reduce((s, p: any) => s + Number(p.amount ?? 0), 0))
  const lastDate = rows.map((p: any) => String(p.payment_date)).sort().pop() ?? String(payment.payment_date)

  const { data: existing } = await db.from('expenses')
    .select('id, original_amount, original_currency, fx_rate, fx_source, fx_date, date').eq('source_key', key).maybeSingle()
  if (existing && Number(existing.original_amount) === original && existing.original_currency === currency && existing.date === lastDate) {
    return { key, status: 'unchanged' }
  }

  const fx = existing && existing.original_currency === currency && Number(existing.fx_rate) > 0
    ? { rate: Number(existing.fx_rate), source: existing.fx_source ?? 'stored', date: existing.fx_date ?? lastDate }
    : await rateToAED(db, currency)
  const amount = round2(original * fx.rate)
  const name = salary.profile?.full_name ?? 'Team member'
  const converted = currency === 'AED' ? '' : ` · ${money(original, currency)} @ ${fx.rate.toFixed(6)}`

  const row = {
    source: SALARY_SOURCE, source_key: key, category: SALARY_CATEGORY,
    description: `Salary — ${name} · ${monthLabel(period)}${converted}`,
    amount, date: lastDate,
    original_amount: original, original_currency: currency,
    fx_rate: fx.rate, fx_source: fx.source, fx_date: fx.date,
    salary_id: payment.salary_id, salary_payment_id: payment.id,
    ...(existing ? {} : { created_by: userId }),
  }
  const { error: upsertError } = await db.from('expenses').upsert(row, { onConflict: 'source_key' })
  if (upsertError) return { key, status: 'skipped', error: upsertError.message }
  return { key, status: existing ? 'updated' : 'created' }
}

/** Safety net (daily cron): any recent salary payment without its expense. */
export async function syncRecentSalaryExpenses(db: SupabaseClient, sinceDays = 45) {
  const since = new Date(Date.now() - sinceDays * 86400_000).toISOString().slice(0, 10)
  const { data: payments, error } = await db.from('salary_payments')
    .select('id').gte('payment_date', since).not('salary_id', 'is', null)
  if (error) throw new Error(error.message)
  const out = { created: 0, updated: 0, unchanged: 0, errors: 0 }
  for (const p of payments ?? []) {
    const r = await recordSalaryExpense(db, p.id).catch((e) => ({ status: 'skipped' as const, error: e instanceof Error ? e.message : 'failed' }))
    if (r.status === 'created') out.created++
    else if (r.status === 'updated') out.updated++
    else if (r.status === 'unchanged') out.unchanged++
    else out.errors++
  }
  return out
}
