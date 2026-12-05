import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { footageCounts, searchFootage } from '@/lib/contentEngine/footage'

// GET ?q=the Moise store at night, drone shot&client_id=&kind=image|video
// Runs on the caller's RLS client: only media they can already open.
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('client_id')
  const kind = sp.get('kind')
  try {
    const [result, counts] = await Promise.all([
      searchFootage(auth.db, sp.get('q') ?? '', {
        clientId: clientId && /^[0-9a-f-]{36}$/i.test(clientId) ? clientId : null,
        kind: kind === 'image' || kind === 'video' ? kind : null,
        limit: Number(sp.get('limit')) || 30,
      }),
      sp.get('counts') === '0' ? Promise.resolve(null) : footageCounts(auth.db),
    ])
    return NextResponse.json({ ...result, counts }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Search failed' }, { status: 500 })
  }
}
