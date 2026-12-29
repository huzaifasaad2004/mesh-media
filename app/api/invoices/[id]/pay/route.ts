import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { docLink, tokenMatches } from '@/lib/docAccess'
import { createZiinaIntent, ziinaCharge, ziinaConfigured, ziinaMessage } from '@/lib/ziina'

const round2 = (n: number) => Math.round(n * 100) / 100

// One-tap "Pay by card" link for emails: /api/invoices/[id]/pay?token=…
// Opens Ziina's checkout for the whole balance (client covers the card fee).
// Anything unexpected falls back to the invoice page, which has its own Pay
// button. Starting a checkout records nothing; payments are only recorded
// once Ziina confirms them (see ./ziina/return).
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin
  const token = req.nextUrl.searchParams.get('token')

  const db = serviceRole()
  const { data: invoice } = await db
    .from('invoices')
    .select('id, invoice_number, total, amount_paid, status, public_token')
    .eq('id', params.id)
    .maybeSingle()
  if (!invoice || !token || !tokenMatches(token, invoice.public_token) || invoice.status === 'draft') {
    return NextResponse.redirect(`${baseUrl}/`, 302)
  }

  const page = docLink(baseUrl, 'invoice', invoice.id, invoice.public_token)
  const remaining = round2(Number(invoice.total) - Number(invoice.amount_paid ?? 0))
  if (!ziinaConfigured() || invoice.status === 'paid' || invoice.status === 'cancelled' || remaining <= 0) {
    return NextResponse.redirect(page, 302)
  }

  // Email links land on our own branded checkout page first (logo, amount,
  // one Apple Pay / card button); `go=1` is that page's button.
  if (req.nextUrl.searchParams.get('go') !== '1') {
    return NextResponse.redirect(`${baseUrl}/pay/${invoice.id}?token=${encodeURIComponent(token)}`, 302)
  }

  const back = (status: string) => `${baseUrl}/api/invoices/${invoice.id}/ziina/return?status=${status}&to=public&pi={PAYMENT_INTENT_ID}`
  const { charge, fee } = ziinaCharge(remaining)
  try {
    const intent = await createZiinaIntent({
      amountAed: charge,
      message: ziinaMessage(invoice.invoice_number, false, remaining, fee),
      successUrl: back('paid'),
      cancelUrl: back('cancelled'),
      failureUrl: back('failed'),
    })
    if (!intent.redirect_url) throw new Error('no redirect_url')
    return NextResponse.redirect(intent.redirect_url, 302)
  } catch (e: any) {
    console.error('Ziina pay link failed:', e?.message)
    return NextResponse.redirect(page, 302)
  }
}
