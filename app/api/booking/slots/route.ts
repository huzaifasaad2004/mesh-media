import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { bookingCaller, typesFor } from '@/lib/booking'
import { freeSlots } from '@/lib/availability'

export const dynamic = 'force-dynamic'

// Free start times for one booking type: ?type=<id>&from=YYYY-MM-DD&days=14
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const caller = await bookingCaller()
  const db = serviceRole()
  const type = (await typesFor(db, caller)).find((t) => t.id === sp.get('type'))
  if (!type) return NextResponse.json({ error: 'That booking type isn’t available.' }, { status: 404 })
  const from = sp.get('from')
  const days = Math.max(1, Math.min(31, Number(sp.get('days')) || 14))
  const r = await freeSlots(db, { people: type.people, minutes: type.duration_minutes, fromDate: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : undefined, days })
  return NextResponse.json({ days: r.days, ...(caller.kind === 'staff' ? { linked: r.linked } : {}) })
}
