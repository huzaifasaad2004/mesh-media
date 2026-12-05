import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { screenForKey, tvPayload } from '@/lib/tv'
import { getCultureSettings } from '@/lib/culture/settings'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Office TV data. No staff session: the screen sends its secret key in the
 * `x-tv-key` header and it is checked against the stored hash on every call
 * (middleware lists /api/tv as public for exactly this reason). A revoked or
 * unknown key gets a 401 and the screen shows "This TV link was turned off".
 * The service-role reads below happen only after the key check.
 */
export async function GET(req: NextRequest) {
  const key = req.headers.get('x-tv-key')
  const db = serviceRole()
  const screen = await screenForKey(db, key)
  if (!screen) return NextResponse.json({ error: 'This TV link isn’t active' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  try {
    const settings = await getCultureSettings(db)
    const payload = await tvPayload(db, settings)
    return NextResponse.json({ screen: screen.name, ...payload }, { headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
