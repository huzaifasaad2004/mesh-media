import { NextResponse } from 'next/server'
import { requirePayrollRead, serviceRole } from '@/lib/apiAuth'
import { hireBaseline, withRate } from '@/lib/hireSim'
import { simulateHire, cleanHireInputs } from '@/lib/hireSimMath'

export const dynamic = 'force-dynamic'

/** POST { name, inputs } → save a scenario (with the summary at save time). */
export async function POST(req: Request) {
  const auth = await requirePayrollRead()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const name = String(body?.name ?? '').trim().slice(0, 120)
  if (!name) return NextResponse.json({ error: 'Give the scenario a name.' }, { status: 400 })
  const clean = cleanHireInputs(body?.inputs)
  if ('error' in clean) return NextResponse.json({ error: clean.error }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const baseline = await withRate(db, await hireBaseline(db), clean.inputs.currency)
  const r = simulateHire(baseline, clean.inputs)
  const summary = {
    salary_aed: r.salary_aed, burn_after: r.burn_after, runway_after: r.runway_after,
    break_even_extra_revenue: r.break_even_extra_revenue, verdict: r.verdict, summary: r.summary,
  }
  const { data, error } = await db.from('hire_scenarios')
    .insert({ name, inputs: clean.inputs, summary, created_by: auth.user.id })
    .select('id, name, inputs, summary, created_at, updated_at').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ scenario: data })
}
