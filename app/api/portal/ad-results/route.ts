import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { monthParam, requirePortalClient } from '@/lib/portalAuth'
import { getClientAdResults } from '@/lib/clientAdResults'

// The signed-in client's own paid-ads results for ?month=YYYY-MM. Hidden
// (403 + hidden:true) when staff switched Ad results off for this client.
export async function GET(req: NextRequest) {
  const auth = await requirePortalClient()
  if ('res' in auth) return auth.res
  if (!auth.client.portal_show_ad_results) {
    return NextResponse.json({ error: 'Ad results aren’t switched on for your account', hidden: true }, { status: 403 })
  }
  const month = monthParam(req.nextUrl.searchParams.get('month'))
  try {
    const results = await getClientAdResults(serviceRole(), auth.client.id, month)
    return NextResponse.json(results, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load your results' }, { status: 500 })
  }
}
