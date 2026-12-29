import { NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { bookingCaller, publicType, typesFor } from '@/lib/booking'

export const dynamic = 'force-dynamic'

// What can be booked: staff see every active type (with people), clients the
// client-bookable ones, the public /book page only public ones.
export async function GET() {
  const caller = await bookingCaller()
  const types = await typesFor(serviceRole(), caller)
  return NextResponse.json({ types: caller.kind === 'staff' ? types : types.map(publicType) })
}
