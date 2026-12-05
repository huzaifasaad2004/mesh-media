import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceRead, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { resolveProfitPeriod } from '@/lib/cockpit/dates'
import { profitReport } from '@/lib/cockpit/profit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Profit per client (?period=this_month|last_month|this_quarter|last_quarter|YYYY-MM|YYYY-Qn).
 *  Finance access required; salary-derived team cost only for owner/admin/payroll. */
export async function GET(req: NextRequest) {
  const auth = await requireFinanceRead()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  try {
    const viewer = await viewerFor(db, auth.user.id, auth.role)
    const period = resolveProfitPeriod(req.nextUrl.searchParams.get('period'))
    return NextResponse.json(await profitReport(db, period, viewer))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not work out profit' }, { status: 500 })
  }
}
