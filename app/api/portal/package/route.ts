import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { monthParam, requirePortalClient } from '@/lib/portalAuth'
import { getPackageTracker } from '@/lib/clientPackages'

// The signed-in client's own package tracker for ?month=YYYY-MM (default:
// this month). Service-role read is scoped to the caller's own company,
// prices and internal notes are stripped, and internal task titles are
// never returned (see lib/clientPackages.ts).
export async function GET(req: NextRequest) {
  const auth = await requirePortalClient()
  if ('res' in auth) return auth.res
  const month = monthParam(req.nextUrl.searchParams.get('month'))
  try {
    const tracker = await getPackageTracker(serviceRole(), auth.client.id, month, { audience: 'client' })
    return NextResponse.json(tracker, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load your package' }, { status: 500 })
  }
}
