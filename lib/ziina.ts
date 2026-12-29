import type { SupabaseClient, User } from '@supabase/supabase-js'
import { logActivity } from '@/lib/activityLog'
import { sendPartPaymentReceiptBestEffort, sendPaymentReceiptBestEffort } from '@/lib/paymentReceipt'
import { emitAutomationEvent } from '@/lib/automations/engine'

// Ziina (UAE) online payments — https://docs.ziina.com
// ZIINA_API_KEY lives only in the server environment (Vercel), never in the
// phone app. A payment counts only once we've asked Ziina ourselves and it
// says `completed`; return URLs are just a nudge to go and check.

const BASE = 'https://api-v2.ziina.com/api'

export type ZiinaIntent = {
  id: string
  amount: number // fils (AED × 100)
  currency_code: string
  status: 'requires_payment_instrument' | 'requires_user_action' | 'pending' | 'completed' | 'failed' | 'canceled'
  message?: string | null
  redirect_url?: string | null
  /** For Ziina's embedded (on-our-page) checkout, once Ziina has approved our domain. */
  embedded_url?: string | null
}

export const ziinaConfigured = () => !!process.env.ZIINA_API_KEY

async function ziina<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = process.env.ZIINA_API_KEY
  if (!key) throw new Error('Ziina payments aren\'t configured yet.')
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    cache: 'no-store',
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((body as any)?.message || `Ziina error ${res.status}`)
  return body as T
}

/** Hosted Ziina checkout for `amountAed`. `{PAYMENT_INTENT_ID}` in the URLs is filled in by Ziina. */
export function createZiinaIntent(opts: { amountAed: number; message: string; successUrl: string; cancelUrl: string; failureUrl: string }) {
  return ziina<ZiinaIntent>('/payment_intent', {
    method: 'POST',
    body: JSON.stringify({
      amount: Math.round(opts.amountAed * 100),
      currency_code: 'AED',
      message: opts.message,
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      failure_url: opts.failureUrl,
      ...(process.env.ZIINA_TEST === '1' ? { test: true } : {}),
    }),
  })
}

export function getZiinaIntent(id: string) {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) throw new Error('Invalid payment')
  return ziina<ZiinaIntent>(`/payment_intent/${encodeURIComponent(id)}`)
}

const round2 = (n: number) => Math.round(n * 100) / 100
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Ziina's business fee (ziina.com/fees, Jan 2026): 2.6% + AED 1 a payment,
// plus 5% VAT on the fee. The client covers it, so after Ziina's cut Mesh
// receives the invoice amount. (International cards cost Ziina an extra 1.5%,
// which isn't known until they pay; we absorb that.) Keep the phone app's
// copy in src/features/client/payments.ts in step.
const FEE_PCT = 0.026
const FEE_FIXED = 1
const FEE_VAT = 0.05

/** What to charge so that `amount` is left after Ziina's fee. */
export function ziinaCharge(amount: number): { charge: number; fee: number } {
  const pct = FEE_PCT * (1 + FEE_VAT)
  const fixed = FEE_FIXED * (1 + FEE_VAT)
  const charge = Math.ceil(((amount + fixed) / (1 - pct)) * 100) / 100
  return { charge, fee: round2(charge - amount) }
}

/** What we put on the Ziina page. It also ties a payment back to its invoice
 *  and carries the invoice amount (before the fee) we book. */
export const ziinaMessage = (invoiceNumber: string, partial: boolean, base: number, fee: number) =>
  `${partial ? 'Part payment · ' : ''}Invoice ${invoiceNumber} · AED ${money(base)} + card fee AED ${money(fee)}`

/** The invoice amount (before the fee) from our own message, if present. */
const baseFromMessage = (message?: string | null) => {
  const m = /AED ([\d,]+\.\d{2}) \+ card fee/.exec(message ?? '')
  return m ? Number(m[1].replace(/,/g, '')) : null
}

/**
 * Check a Ziina payment with Ziina and, if it's completed and belongs to this
 * invoice, record it (same rules as the Stripe webhook). Idempotent: each
 * Ziina payment is recorded at most once (unique invoice_payments.stripe_session_id,
 * stored as `ziina:<id>`). Returns the payment's status.
 */
export async function settleZiinaPayment(db: SupabaseClient, invoiceId: string, intentId: string): Promise<{ status: ZiinaIntent['status']; recorded: boolean }> {
  const intent = await getZiinaIntent(intentId)
  if (intent.status !== 'completed') return { status: intent.status, recorded: false }

  const { data: invoice } = await db
    .from('invoices')
    .select('id, status, invoice_number, total, amount_paid, client_id, project_id, client:clients(company_name)')
    .eq('id', invoiceId)
    .single()
  if (!invoice) return { status: intent.status, recorded: false }
  // A payment made for another invoice can't be booked against this one.
  if (intent.currency_code !== 'AED' || !(intent.message ?? '').includes(`Invoice ${invoice.invoice_number} `)) {
    console.error('Ziina payment does not match invoice', { invoiceId, intentId })
    return { status: intent.status, recorded: false }
  }
  if (invoice.status === 'paid') return { status: intent.status, recorded: false }

  const ref = `ziina:${intent.id}`
  const paymentDate = new Date().toISOString().split('T')[0]
  const remaining = round2(Number(invoice.total) - Number(invoice.amount_paid ?? 0))
  // Book the invoice amount, not the card fee the client added on top.
  const charged = round2(intent.amount / 100)
  const collected = Math.min(remaining, baseFromMessage(intent.message) ?? charged)
  const feePaid = round2(charged - collected)
  const partial = collected < remaining - 0.009
  const { error: insertError } = await db.from('invoice_payments').insert({
    invoice_id: invoiceId,
    amount: collected,
    payment_date: paymentDate,
    notes: `${partial ? 'Part payment online via Ziina' : 'Paid online via Ziina'}${feePaid > 0 ? ` (client also paid AED ${money(feePaid)} card fee)` : ''}`,
    stripe_session_id: ref,
  })
  if (insertError?.code === '23505') return { status: intent.status, recorded: false } // already recorded
  if (insertError) console.error('Ziina payment row insert failed:', insertError.message)

  const newPaid = round2(Number(invoice.amount_paid ?? 0) + collected)
  const full = !partial || newPaid >= Number(invoice.total) - 0.009
  await db.from('invoices').update(full
    ? { status: 'paid', amount_paid: invoice.total, paid_date: paymentDate, dunning_stage: 0, last_reminder_sent_at: null }
    : { status: 'partially_paid', amount_paid: newPaid, paid_date: null },
  ).eq('id', invoiceId)

  const systemActor = { id: null, email: 'ziina' } as unknown as User
  await logActivity(systemActor, 'pay', 'invoice', invoiceId, full
    ? `${invoice.invoice_number} · paid online via Ziina`
    : `${invoice.invoice_number} · part payment AED ${collected.toFixed(2)} online via Ziina`)
  if (full) {
    await emitAutomationEvent('invoice_paid', {
      eventKey: invoice.id, entityId: invoice.id, entityType: 'invoice', clientId: invoice.client_id, projectId: invoice.project_id,
      values: { invoice_number: invoice.invoice_number, client_name: (invoice.client as any)?.company_name, company_name: (invoice.client as any)?.company_name, total: invoice.total, status: 'paid' },
    })
    await sendPaymentReceiptBestEffort(db, invoiceId)
  } else {
    await sendPartPaymentReceiptBestEffort(db, invoiceId, collected, ref)
  }
  return { status: intent.status, recorded: true }
}
