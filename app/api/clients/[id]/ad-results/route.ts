import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { monthParam, requireStaffForClient } from '@/lib/portalAuth'
import { getClientAdResults } from '@/lib/clientAdResults'

// Staff preview of exactly what the client sees under Ad results.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaffForClient(params.id)
  if ('res' in auth) return auth.res
  const month = monthParam(req.nextUrl.searchParams.get('month'))
  try {
    return NextResponse.json(await getClientAdResults(serviceRole(), params.id, month), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load results' }, { status: 500 })
  }
}
