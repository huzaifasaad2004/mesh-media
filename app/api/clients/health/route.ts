import { NextRequest, NextResponse } from 'next/server'
import { requireRoles, MANAGERS, serviceRole } from '@/lib/apiAuth'
import { latestHealth } from '@/lib/clientHealth'
import { getGrowthSettings } from '@/lib/growthSettings'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET → latest health score per client (+ 30-day trend and top reasons).
 * ?client_id= → just that client, with every reason.
 * Managers, or anyone with finance.read (payment delays feed the score).
 */
export async function GET(req: NextRequest) {
  const auth = await requireRoles(MANAGERS, 'finance.read')
  if ('res' in auth) return auth.res
  const clientId = req.nextUrl.searchParams.get('client_id')
  if (clientId && !/^[0-9a-f-]{36}$/i.test(clientId)) return NextResponse.json({ error: 'Bad client id' }, { status: 400 })
  const db = serviceRole()
  try {
    const [map, settings] = await Promise.all([latestHealth(db, clientId ? [clientId] : undefined), getGrowthSettings(db)])
    const rows = Array.from(map.values()).map((h) => (clientId ? h : { ...h, reasons: h.reasons.filter((r) => r.impact < 0).slice(0, 3) }))
    if (clientId) return NextResponse.json({ health: rows[0] ?? null, threshold: settings.health_alert_threshold })
    return NextResponse.json({ clients: rows, threshold: settings.health_alert_threshold })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load health scores' }, { status: 500 })
  }
}
