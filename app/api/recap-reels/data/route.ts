import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { isMonth } from '@/lib/cockpit/dates'
import { gatherRecapData } from '@/lib/recapReels'

export const dynamic = 'force-dynamic'

/** What the browser needs to compose a client's reel: name, month, numbers
 *  and the best approved media (own-storage links signed for 2 hours). */
export async function GET(req: NextRequest) {
  const clientId = req.nextUrl.searchParams.get('client_id') ?? ''
  const month = req.nextUrl.searchParams.get('month')
  const auth = await requireStaffForClient(clientId)
  if ('res' in auth) return auth.res
  if (!isMonth(month)) return NextResponse.json({ error: 'Pick a month' }, { status: 400 })
  try {
    return NextResponse.json(await gatherRecapData(serviceRole(), clientId, month), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t gather the recap' }, { status: 500 })
  }
}
