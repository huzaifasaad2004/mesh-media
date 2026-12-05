import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceRead, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { resolveProfitPeriod } from '@/lib/cockpit/dates'
import { clientProfitDetail } from '@/lib/cockpit/profit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One client's profit for the period: by month, by person, payments, expenses. */
export async function GET(req: NextRequest, { params }: { params: { clientId: string } }) {
  const auth = await requireFinanceRead()
  if ('res' in auth) return auth.res
  if (!UUID.test(params.clientId)) return NextResponse.json({ error: 'Client not found' }, { status: 404 })
  const db = serviceRole()
  try {
    const viewer = await viewerFor(db, auth.user.id, auth.role)
    const period = resolveProfitPeriod(req.nextUrl.searchParams.get('period'))
    const detail = await clientProfitDetail(db, period, viewer, params.clientId)
    if (!detail) return NextResponse.json({ error: 'Client not found' }, { status: 404 })
    return NextResponse.json(detail)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not work out profit' }, { status: 500 })
  }
}
