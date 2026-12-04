import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrFinanceWrite } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { syncRecentSalaryExpenses } from '@/lib/salaryExpenses'

export const runtime = 'nodejs'
export const maxDuration = 120

/** Daily safety net: every salary payment from the last 45 days has its
 *  monthly expense (PKR etc. converted to AED). Paying a salary already
 *  records it straight away — this only catches anything missed.
 *  Returns counts only (no names or amounts). */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrFinanceWrite(req)
  if ('res' in auth) return auth.res
  try {
    const result = await syncRecentSalaryExpenses(serviceRole(), 45)
    return NextResponse.json({ success: true, ...result })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
