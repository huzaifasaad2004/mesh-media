import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { shootAccess, shootWeather } from '@/lib/shoots'

/** Weather glance for the shoot window + sunrise / sunset at the location.
 *  MET Norway forecast (free, no key; cached 30 min). */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  return NextResponse.json(await shootWeather(access.shoot))
}
