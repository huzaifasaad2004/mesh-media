import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrFinanceWrite } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { sendBillReminders } from '@/lib/bills'
import { sendSmartReminders } from '@/lib/smartReminders'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * Daily bill & renewal reminders (09:00 Dubai / 05:00 UTC). Tells the owner
 * — in-app + phone, nobody else — before each unpaid due and while it's
 * overdue (lib/bills.ts). Each step is sent once. A signed-in finance person
 * gets a dry run: what would be sent today, nothing is sent.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrFinanceWrite(req)
  if ('res' in auth) return auth.res
  try {
    const sent = await sendBillReminders(serviceRole(), { dryRun: !!auth.user })
    // Payday + repeat card charges (lib/smartReminders.ts).
    const smart = await sendSmartReminders(serviceRole(), { dryRun: !!auth.user }).catch(() => [])
    return NextResponse.json({ success: true, dryRun: !!auth.user, reminders: sent, smart })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
