import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { detectAlerts, notifyAlerts, storeAlerts } from '@/lib/cockpit/alerts'
import { dubaiToday } from '@/lib/cockpit/dates'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * Daily proactive alerts (14:00 Dubai / 10:00 UTC, weekdays — after Dhuhr).
 * Finds what's slipping, saves it (deduped), then pushes serious findings
 * once and a digest of what's new. A signed-in manager can run it to refresh
 * the list straight away — that never sends pushes.  Response: counts only.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const day = dubaiToday()
  try {
    const found = await detectAlerts(db)
    const { alerts, resolved } = await storeAlerts(db, found)
    let notified = { pushes: 0, digests: 0 }
    if (!auth.user) {
      const { data: claimed } = await db.from('cockpit_runs')
        .upsert({ job: 'owner-alerts', run_key: day }, { onConflict: 'job,run_key', ignoreDuplicates: true })
        .select('job')
      if (claimed?.length) {
        notified = await notifyAlerts(db, alerts, { digest: true })
        await db.from('cockpit_runs').update({ result: { open: alerts.length, ...notified } }).eq('job', 'owner-alerts').eq('run_key', day)
      }
    }
    return NextResponse.json({ success: true, open: alerts.length, new: alerts.filter((a) => a.is_new).length, resolved, ...notified })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
