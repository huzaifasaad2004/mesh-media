import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { settleZiinaPayment } from '@/lib/ziina'

export const runtime = 'nodejs'

// The app calls this after the payment sheet closes, in case the client shut
// it before Ziina sent them back. Safe to call any number of times: it only
// records a payment Ziina itself reports as completed for this invoice.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Invalid invoice' }, { status: 400 })
  const body = (await req.json().catch(() => ({}))) as { payment_id?: unknown }
  if (typeof body.payment_id !== 'string') return NextResponse.json({ error: 'Missing payment' }, { status: 400 })
  try {
    const { status } = await settleZiinaPayment(serviceRole(), params.id, body.payment_id)
    return NextResponse.json({ status, paid: status === 'completed' })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'Couldn\'t check the payment' }, { status: 502 })
  }
}
