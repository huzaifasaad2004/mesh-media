import { NextResponse } from 'next/server'
import { requirePayrollRead, serviceRole } from '@/lib/apiAuth'
import { hireBaseline, withRate, HIRE_CURRENCIES } from '@/lib/hireSim'
import { simulateHire, cleanHireInputs } from '@/lib/hireSimMath'

export const dynamic = 'force-dynamic'

/** GET → the agency's baseline numbers + saved scenarios (owner/admin or
 *  payroll.read — it exposes the payroll total). */
export async function GET() {
  const auth = await requirePayrollRead()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  try {
    const [baseline, scenarios] = await Promise.all([
      hireBaseline(db),
      db.from('hire_scenarios').select('id, name, inputs, summary, created_at, updated_at').order('updated_at', { ascending: false }).limit(50)
        .then((r) => r.data ?? []),
    ])
    return NextResponse.json({ baseline, scenarios, currencies: HIRE_CURRENCIES })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load the numbers' }, { status: 500 })
  }
}

/** POST { inputs } → { baseline, result } — the phone app's calculator. */
export async function POST(req: Request) {
  const auth = await requirePayrollRead()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const clean = cleanHireInputs(body?.inputs ?? body)
  if ('error' in clean) return NextResponse.json({ error: clean.error }, { status: 400 })
  const db = serviceRole()
  try {
    const baseline = await withRate(db, await hireBaseline(db), clean.inputs.currency)
    if (!baseline.fx[clean.inputs.currency]) return NextResponse.json({ error: `No exchange rate for ${clean.inputs.currency}` }, { status: 400 })
    return NextResponse.json({ baseline, result: simulateHire(baseline, clean.inputs) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not run the numbers' }, { status: 500 })
  }
}
