import { NextRequest, NextResponse } from 'next/server'
import { requireLeadsWrite, serviceRole } from '@/lib/apiAuth'
import { snoozeLead, SNOOZE_MIN } from '@/lib/leadSpeed'

/** "Snooze 5m" on a new-lead alert: no more pings for 5 minutes. The
 *  15-minute "uncontacted" escalation to the owner still happens. */
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireLeadsWrite()
  if ('res' in auth) return auth.res
  const row = await snoozeLead(serviceRole(), params.id)
  if (!row) return NextResponse.json({ error: 'Lead not found' }, { status: 404 })
  return NextResponse.json({ ok: true, snoozed_until: row.snoozed_until, message: `Snoozed for ${SNOOZE_MIN} minutes` })
}
