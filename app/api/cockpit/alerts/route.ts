import { NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { openAlertsFor } from '@/lib/cockpit/alerts'

export const dynamic = 'force-dynamic'

/** Open proactive alerts this person may see (managers; finance people see
 *  the money ones). Everyone else gets an empty list, not an error. */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const viewer = await viewerFor(db, auth.user.id, auth.role)
  if (!viewer.manager && !viewer.finance) return NextResponse.json({ alerts: [] })
  try {
    return NextResponse.json({ alerts: await openAlertsFor(db, viewer) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load alerts' }, { status: 500 })
  }
}
