import { NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { gatherBriefing, shapeBriefing } from '@/lib/cockpit/briefing'
import { openAlertsFor } from '@/lib/cockpit/alerts'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** The morning briefing for owner / admins / managers — cut down to what
 *  this person may see (no money without finance access, no salary figures
 *  without payroll access, no leads without leads access). */
export async function GET() {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  try {
    const viewer = await viewerFor(db, auth.user.id, auth.role)
    const [raw, alerts] = await Promise.all([gatherBriefing(db), openAlertsFor(db, viewer).catch(() => [])])
    return NextResponse.json({ ...shapeBriefing(raw, viewer), alerts: alerts.slice(0, 50), alerts_total: alerts.length })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not build the briefing' }, { status: 500 })
  }
}
