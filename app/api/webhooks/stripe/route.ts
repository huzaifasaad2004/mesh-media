import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { getStripe } from '@/lib/stripe'
import { logActivity } from '@/lib/activityLog'
import type { User } from '@supabase/supabase-js'
import { sendPartPaymentReceiptBestEffort, sendPaymentReceiptBestEffort } from '@/lib/paymentReceipt'
import { emitAutomationEvent } from '@/lib/automations/engine'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) return NextResponse.json({ error: 'Webhook not configured' }, { status: 503 })

  let stripe
  try {
    stripe = getStripe()
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 503 })
  }

  const sig = req.headers.get('stripe-signature')
  if (!sig) return NextResponse.json({ error: 'Missing signature' }, { status: 400 })

  const body = await req.text()
  let event
  try {
    event = stripe.webhooks.constructEvent(body, sig, webhookSecret)
  } catch (e: any) {
    return NextResponse.json({ error: `Invalid signature: ${e.message}` }, { status: 400 })
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as {
      id: string
      metadata?: Record<string, string> | null
      payment_intent?: string | null
      amount_total?: number | null
      payment_status?: string | null
    }
    const invoiceId = session.metadata?.invoice_id
    // Card-only checkouts are always 'paid' on completion; anything else
    // (delayed methods) is left for a later event rather than recorded early.
    if (invoiceId && (!session.payment_status || session.payment_status === 'paid')) {
      const db = serviceRole()
      const { data: invoice } = await db.from('invoices').select('id, status, invoice_number, total, amount_paid, client_id, project_id, client:clients(company_name)').eq('id', invoiceId).single()
      // Idempotent — Stripe can send this event more than once. A paid
      // invoice is never touched again, and each checkout session is
      // recorded at most once (unique invoice_payments.stripe_session_id).
      if (invoice && invoice.status !== 'paid') {
        const round2 = (n: number) => Math.round(n * 100) / 100
        const paymentDate = new Date().toISOString().split('T')[0]
        const remaining = round2(Number(invoice.total) - Number(invoice.amount_paid ?? 0))
        // What Stripe actually collected — the whole balance, or a part payment.
        const collected = typeof session.amount_total === 'number' ? round2(session.amount_total / 100) : remaining
        const partial = collected < remaining - 0.009
        const payment = {
          invoice_id: invoiceId,
          amount: collected,
          payment_date: paymentDate,
          notes: partial ? 'Part payment online via Stripe' : 'Paid online via Stripe',
        }
        let recorded = true
        const { error: insertError } = await db.from('invoice_payments').insert({ ...payment, stripe_session_id: session.id })
        if (insertError?.code === '23505') {
          recorded = false // this session was already recorded
        } else if (insertError && /stripe_session_id/.test(insertError.message ?? '')) {
          // Column not migrated yet — record the payment the old way.
          await db.from('invoice_payments').insert(payment)
        } else if (insertError) {
          // As before: never leave a paid invoice unmarked because the
          // payment row couldn't be written — log it for finance to fix.
          console.error('Stripe payment row insert failed:', insertError.message)
        }

        if (recorded) {
          const newPaid = round2(Number(invoice.amount_paid ?? 0) + collected)
          const full = !partial || newPaid >= Number(invoice.total) - 0.009
          await db.from('invoices').update(full ? {
            status: 'paid',
            amount_paid: invoice.total,
            paid_date: paymentDate,
            dunning_stage: 0,
            last_reminder_sent_at: null,
          } : {
            status: 'partially_paid',
            amount_paid: newPaid,
            paid_date: null,
          }).eq('id', invoiceId)

          // Attribute the log entry to the system, not a signed-in user — this
          // is a webhook, there's no authenticated actor.
          const systemActor = { id: null, email: 'stripe-webhook' } as unknown as User
          await logActivity(systemActor, 'pay', 'invoice', invoiceId, full
            ? `${invoice.invoice_number} · paid online via Stripe`
            : `${invoice.invoice_number} · part payment AED ${collected.toFixed(2)} online via Stripe`)
          if (full) {
            await emitAutomationEvent('invoice_paid', {
              eventKey: invoice.id, entityId: invoice.id, entityType: 'invoice', clientId: invoice.client_id, projectId: invoice.project_id,
              values: { invoice_number: invoice.invoice_number, client_name: (invoice.client as any)?.company_name, company_name: (invoice.client as any)?.company_name, total: invoice.total, status: 'paid' },
            })
          } else {
            await sendPartPaymentReceiptBestEffort(db, invoiceId, collected, session.id)
          }
        }
      }
      if (invoice) await sendPaymentReceiptBestEffort(db, invoiceId)
    }
  }

  return NextResponse.json({ received: true })
}
