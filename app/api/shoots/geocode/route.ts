import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { coordsFromText, resolveMapsLink, searchPlaces } from '@/lib/shoots'

/** Find a shoot location: GET ?q=<Google/Apple Maps link, "lat, lng" or an
 *  address>. Returns up to 5 places [{ label, lat, lng }]. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim()
  if (q.length < 3) return NextResponse.json({ error: 'Type an address or paste a Maps link' }, { status: 400 })
  if (/^https?:\/\//i.test(q)) {
    const c = await resolveMapsLink(q)
    if (!c) return NextResponse.json({ error: 'Couldn’t read a location from that link — try the address instead' }, { status: 422 })
    return NextResponse.json([{ label: 'Pinned from the map link', ...c }])
  }
  const direct = coordsFromText(q)
  if (direct) return NextResponse.json([{ label: `${direct.lat.toFixed(5)}, ${direct.lng.toFixed(5)}`, ...direct }])
  try {
    return NextResponse.json(await searchPlaces(q))
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'Address search failed' }, { status: 502 })
  }
}
