import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { runHealthJob } from '@/lib/clientHealth'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * Daily client health (07:45 Dubai / 03:45 UTC): score every client, store
 * today's row, and alert the owner/admins + account manager when a client
 * drops below the threshold (Settings → Growth). Tone uses one batched
 * Gemini call per 20 clients, and only for clients whose messages changed.
 * A manager can run it by hand to refresh. Response: counts only.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  try {
    return NextResponse.json({ ok: true, ...(await runHealthJob(serviceRole())) })
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
