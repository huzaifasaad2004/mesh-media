import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { runLeadAlerts } from '@/lib/leadSpeed'

export const runtime = 'nodejs'
export const maxDuration = 60

/** Speed-to-lead tick: re-ping waiting ad leads every 5 min (3 pings) and tell
 *  owner/admins/managers about any lead still uncontacted after 15 min.
 *  Called every minute by Supabase pg_cron — but only while a lead is waiting
 *  (see supabase/migrations/20261206140000_sales_speed.sql). CRON_SECRET bearer,
 *  or a signed-in manager for a manual run. */
async function handle(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  try {
    return NextResponse.json({ success: true, ...(await runLeadAlerts(serviceRole())) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Lead alerts failed' }, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
