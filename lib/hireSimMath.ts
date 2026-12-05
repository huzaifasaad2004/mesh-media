/**
 * "Can I afford a hire?" — the pure maths, shared by the web page (instant
 * updates while typing) and the API (the phone app). No database access here.
 * All money is AED per month, ex-VAT, 2 decimals.
 */

export type HireBaseline = {
  months: string[]                 // the 6 full months averaged, oldest first
  revenue_avg: number              // net receipts (ex-VAT) per month
  revenue_by_month: number[]
  retainers_mrr: number            // active clients billed automatically each month
  expenses_avg: number             // non-salary expenses per month
  freelancers_avg: number          // contractor payments per month
  payroll_monthly: number          // salaries in force today, in AED
  headcount: number
  cash: { amount: number; as_of: string; note: string | null } | null
  pipeline: { open: number; weighted: number; count: number }
  fx: Record<string, number>       // currency → AED rate
  start_month: string              // first projected month (this month)
}

export type HireInputs = {
  role: string
  salary: number
  currency: string
  start_month: string              // 'YYYY-MM'
  one_off_cost?: number            // visa, laptop, recruiter… (AED, in the start month)
  extra_revenue?: number           // new monthly revenue the hire brings (AED)
  extra_revenue_delay?: number     // months after start before it arrives
  include_pipeline?: boolean       // weighted pipeline, spread over months 2–4
  revenue_basis?: 'average' | 'retainers'
}

export type HireMonth = { month: string; in_before: number; out_before: number; cash_before: number | null; in_after: number; out_after: number; cash_after: number | null }

export type HireResult = {
  salary_aed: number
  monthly_in: number
  burn_before: number              // out − in per month (negative = surplus)
  burn_after: number
  runway_before: number | null     // months of cash; null = cash grows (or unknown)
  runway_after: number | null
  break_even_extra_revenue: number // extra monthly revenue so the hire pays for itself
  lowest_cash_after: { month: string; amount: number } | null
  months: HireMonth[]
  verdict: 'comfortable' | 'tight' | 'risky' | 'unknown'
  summary: string
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
export const shiftYm = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}
const aed = (n: number) => `AED ${Math.round(n).toLocaleString('en-AE')}`
const monthName = (ym: string) => new Date(`${ym}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })

export function simulateHire(b: HireBaseline, i: HireInputs): HireResult {
  const rate = b.fx[(i.currency || 'AED').toUpperCase()] ?? (i.currency?.toUpperCase() === 'AED' ? 1 : NaN)
  const salaryAED = r2((Number(i.salary) || 0) * (Number.isFinite(rate) ? rate : 0))
  const baseIn = i.revenue_basis === 'retainers' ? b.retainers_mrr : b.revenue_avg
  const baseOut = b.payroll_monthly + b.expenses_avg + b.freelancers_avg
  const extra = Math.max(0, Number(i.extra_revenue) || 0)
  const delay = Math.max(0, Math.min(11, Math.round(Number(i.extra_revenue_delay) || 0)))
  const pipelinePerMonth = i.include_pipeline ? b.pipeline.weighted / 3 : 0

  let cashB = b.cash ? b.cash.amount : null
  let cashA = cashB
  const months: HireMonth[] = []
  for (let k = 0; k < 12; k++) {
    const month = shiftYm(b.start_month, k)
    const pipe = k >= 1 && k <= 3 ? pipelinePerMonth : 0
    const hired = month >= i.start_month
    const inB = baseIn + pipe
    const outB = baseOut
    const inA = inB + (hired && month >= shiftYm(i.start_month, delay) ? extra : 0)
    const outA = outB + (hired ? salaryAED : 0) + (month === i.start_month ? Math.max(0, Number(i.one_off_cost) || 0) : 0)
    if (cashB !== null) cashB += inB - outB
    if (cashA !== null) cashA += inA - outA
    months.push({ month, in_before: r2(inB), out_before: r2(outB), cash_before: cashB === null ? null : r2(cashB), in_after: r2(inA), out_after: r2(outA), cash_after: cashA === null ? null : r2(cashA) })
  }

  const burnBefore = r2(baseOut - baseIn)
  const burnAfter = r2(baseOut + salaryAED - baseIn - extra)
  const runway = (burn: number) => (b.cash && burn > 0 ? Math.round((b.cash.amount / burn) * 10) / 10 : null)
  const lowest = months.reduce<HireMonth | null>((lo, m) => (m.cash_after !== null && (!lo || m.cash_after < (lo.cash_after ?? Infinity)) ? m : lo), null)
  const breakEven = r2(Math.max(0, salaryAED - Math.max(0, baseIn - baseOut)))

  let verdict: HireResult['verdict'] = 'unknown'
  let summary: string
  const role = i.role?.trim() || 'this hire'
  if (!salaryAED) {
    summary = 'Enter a salary to see the effect.'
  } else if (burnAfter <= 0) {
    const cushion = -burnAfter
    verdict = cushion >= 0.15 * (baseOut + salaryAED) ? 'comfortable' : 'tight'
    summary = `At today's numbers you can cover ${role} (${aed(salaryAED)} a month) and still keep ${aed(cushion)} a month${verdict === 'tight' ? ' — a thin cushion' : ''}.`
  } else if (b.cash) {
    const ra = runway(burnAfter)!
    verdict = ra >= 12 ? 'tight' : 'risky'
    summary = `${role} would put you ${aed(burnAfter)} a month in the red — about ${ra} months of runway on ${aed(b.cash.amount)} cash. You'd need ${aed(breakEven)} more revenue a month to break even.`
  } else {
    verdict = 'risky'
    summary = `${role} would cost ${aed(burnAfter)} a month more than you bring in. Add your bank balance to see how long the cash lasts; ${aed(breakEven)} more revenue a month would cover it.`
  }
  if (lowest && lowest.cash_after !== null && lowest.cash_after < 0) {
    verdict = 'risky'
    summary += ` Cash would run out around ${monthName(lowest.month)}.`
  }

  return {
    salary_aed: salaryAED, monthly_in: r2(baseIn), burn_before: burnBefore, burn_after: burnAfter,
    runway_before: runway(burnBefore), runway_after: runway(burnAfter), break_even_extra_revenue: breakEven,
    lowest_cash_after: lowest && lowest.cash_after !== null ? { month: lowest.month, amount: lowest.cash_after } : null,
    months, verdict, summary,
  }
}

/** Validate a scenario's inputs from a request body. */
export function cleanHireInputs(b: any): { inputs: HireInputs } | { error: string } {
  const salary = Number(b?.salary)
  if (!Number.isFinite(salary) || salary <= 0 || salary > 10_000_000) return { error: 'Enter the monthly salary.' }
  const currency = String(b?.currency ?? 'AED').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) return { error: 'Pick a currency.' }
  const start = String(b?.start_month ?? '')
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(start)) return { error: 'Pick a start month.' }
  const n = (v: unknown, max: number) => Math.max(0, Math.min(max, Number(v) || 0))
  return {
    inputs: {
      role: String(b?.role ?? '').trim().slice(0, 80),
      salary: r2(salary), currency, start_month: start,
      one_off_cost: r2(n(b?.one_off_cost, 10_000_000)),
      extra_revenue: r2(n(b?.extra_revenue, 10_000_000)),
      extra_revenue_delay: Math.round(n(b?.extra_revenue_delay, 11)),
      include_pipeline: b?.include_pipeline === true,
      revenue_basis: b?.revenue_basis === 'retainers' ? 'retainers' : 'average',
    },
  }
}
