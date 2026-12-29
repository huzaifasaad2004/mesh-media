import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { getStripe } from '@/lib/stripe'
import { canOpenDoc, docLink } from '@/lib/docAccess'
import { createZiinaIntent, ziinaCharge, ziinaConfigured, ziinaMessage } from '@/lib/ziina'

const round2 = (n: number) => Math.round(n * 100) / 100
/** Smallest part payment accepted online (whole balance is always allowed). */
const MIN_PART_PAYMENT = 10

// Clients pay from the emailed link (body.token = the invoice's secret link code)
// or while signed in to the portal / app. A bare id is not enough.
// Body (all optional):
//   amount     — pay part of the balance (≥ AED 10, ≤ balance). Default: the whole balance.
//   return_to  — 'app'    → Stripe returns to the phone app (meshmedia://) via
//                             /api/invoices/[id]/checkout/return
//                'portal' → back to the web client portal's Billing page
//                (default)→ the public invoice page, as before.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  // Ziina (UAE) when it's set up, otherwise Stripe.
  const useZiina = ziinaConfigured()
  let stripe: ReturnType<typeof getStripe> | null = null
  if (!useZiina) {
    try {
      stripe = getStripe()
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 503 })
    }
  }

  const input = await req.json().catch(() => ({})) as { amount?: unknown; return_to?: unknown; token?: unknown }

  const db = serviceRole()
  const { data: invoice, error } = await db
    .from('invoices')
    .select('id, invoice_number, total, amount_paid, status, public_token, client:clients(company_name, email)')
    .eq('id', params.id)
    .single()
  if (error || !invoice) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
  const access = await canOpenDoc('invoice', invoice, typeof input.token === 'string' ? input.token : null)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  if (invoice.status === 'paid') return NextResponse.json({ error: 'This invoice is already paid' }, { status: 400 })
  if (invoice.status === 'cancelled') return NextResponse.json({ error: 'This invoice was cancelled' }, { status: 400 })

  const remaining = round2(Number(invoice.total) - Number(invoice.amount_paid ?? 0))
  if (remaining <= 0) return NextResponse.json({ error: 'Nothing is left to pay on this invoice' }, { status: 400 })

  let amount = remaining
  if (input.amount !== undefined && input.amount !== null && input.amount !== '') {
    const asked = round2(Number(input.amount))
    const min = Math.min(MIN_PART_PAYMENT, remaining)
    if (!Number.isFinite(asked) || asked < min || asked > remaining) {
      return NextResponse.json({ error: `Enter an amount between AED ${min.toFixed(2)} and AED ${remaining.toFixed(2)}` }, { status: 400 })
    }
    amount = asked
  }
  const partial = amount < remaining

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin
  const client = invoice.client as any
  const back = input.return_to === 'app'
    ? { success: `${baseUrl}/api/invoices/${invoice.id}/checkout/return?status=paid`, cancel: `${baseUrl}/api/invoices/${invoice.id}/checkout/return?status=cancelled` }
    : input.return_to === 'portal'
      ? { success: `${baseUrl}/portal/billing?paid=${invoice.id}`, cancel: `${baseUrl}/portal/billing?cancelled=${invoice.id}` }
      : { success: docLink(baseUrl, 'invoice', invoice.id, invoice.public_token, 'paid=1'), cancel: docLink(baseUrl, 'invoice', invoice.id, invoice.public_token, 'paid=0') }

  if (useZiina) {
    // Every outcome comes back through /ziina/return, which checks the payment
    // with Ziina, records it, then sends the client on to `to`.
    const to = input.return_to === 'app' ? 'app' : input.return_to === 'portal' ? 'portal' : 'public'
    const back = (status: string) => `${baseUrl}/api/invoices/${invoice.id}/ziina/return?status=${status}&to=${to}&pi={PAYMENT_INTENT_ID}`
    // The client covers Ziina's card fee, so Mesh receives `amount`.
    const { charge, fee } = ziinaCharge(amount)
    try {
      const intent = await createZiinaIntent({
        amountAed: charge,
        message: ziinaMessage(invoice.invoice_number, partial, amount, fee),
        successUrl: back('paid'),
        cancelUrl: back('cancelled'),
        failureUrl: back('failed'),
      })
      if (!intent.redirect_url) throw new Error('Ziina did not return a payment page')
      return NextResponse.json({ url: intent.redirect_url, embedded_url: intent.embedded_url ?? null, amount, fee, charge, partial, provider: 'ziina', payment_id: intent.id })
    } catch (e: any) {
      console.error('Ziina checkout failed:', e?.message)
      return NextResponse.json({ error: 'Couldn\'t start the payment — please try again in a moment.' }, { status: 502 })
    }
  }

  const session = await stripe!.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    customer_email: client?.email ?? undefined,
    line_items: [{
      price_data: {
        currency: 'aed',
        unit_amount: Math.round(amount * 100),
        product_data: {
          name: partial ? `Part payment · Invoice ${invoice.invoice_number}` : `Invoice ${invoice.invoice_number}`,
          description: client?.company_name ? `${client.company_name} · MeshMedia` : 'MeshMedia',
        },
      },
      quantity: 1,
    }],
    // The webhook records exactly what Stripe collected (amount_total), and
    // the session id makes recording it idempotent.
    metadata: { invoice_id: invoice.id, invoice_number: invoice.invoice_number, amount: amount.toFixed(2), partial: partial ? '1' : '0' },
    success_url: back.success,
    cancel_url: back.cancel,
  })

  return NextResponse.json({ url: session.url, amount, partial, provider: 'stripe' })
}
