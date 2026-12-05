'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, CreditCard, Download, FileText, Loader2, Receipt, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useToast } from '@/components/ui/Toast'
import { DISPLAY, ErrorCard, Eyebrow, HERO_BG, Shimmer, aed, dubaiDate } from '@/components/portal/ui'

type Invoice = {
  id: string
  invoice_number: string
  subject: string | null
  status: string
  total: number
  amount_paid: number | null
  issue_date: string | null
  due_date: string | null
  paid_date: string | null
}
type Payment = {
  id: string
  amount: number
  payment_date: string
  recorded_at: string
  method: string
  invoice_id: string
  invoice_number: string
  subject: string | null
  invoice_status: string
}

const OPEN = ['sent', 'overdue', 'partially_paid']
const round2 = (n: number) => Math.round(n * 100) / 100
const remainingOf = (i: Invoice) => round2(Number(i.total) - Number(i.amount_paid ?? 0))
const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })

/**
 * Client billing: what's open (with Pay now — whole balance or part of it,
 * through Stripe Checkout), and every payment received with its receipt.
 * Stripe sends people back with ?paid=<invoice id>; the webhook records the
 * payment, so we poll quietly until it lands rather than trusting the URL.
 */
export default function PortalBilling() {
  const supabase = useMemo(() => createClient(), [])
  const toast = useToast()
  const [invoices, setInvoices] = useState<Invoice[] | null>(null)
  const [payments, setPayments] = useState<Payment[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [paying, setPaying] = useState<string | null>(null)
  const [partFor, setPartFor] = useState<string | null>(null)
  const [partAmount, setPartAmount] = useState('')
  const [returned, setReturned] = useState<{ kind: 'paid' | 'cancelled'; id: string; confirmed: boolean } | null>(null)

  const load = useCallback(async () => {
    const [inv, pay] = await Promise.all([
      supabase.from('invoices').select('id, invoice_number, subject, status, total, amount_paid, issue_date, due_date, paid_date')
        .not('status', 'in', '("draft","cancelled")').order('issue_date', { ascending: false }).limit(100),
      fetch('/api/portal/receipts', { cache: 'no-store' }).then(async (r) => (r.ok ? (await r.json()) as Payment[] : null)).catch(() => null),
    ])
    if (inv.error) { setError(inv.error.message); return null }
    setInvoices(inv.data as Invoice[]); setPayments(pay ?? []); setError(null)
    return { invoices: inv.data as Invoice[], payments: pay ?? [] }
  }, [supabase])

  // Coming back from Stripe.
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search)
    const paid = qs.get('paid'); const cancelled = qs.get('cancelled')
    if (paid || cancelled) {
      setReturned({ kind: paid ? 'paid' : 'cancelled', id: (paid ?? cancelled) as string, confirmed: false })
      window.history.replaceState(null, '', window.location.pathname)
    }
    load()
  }, [load])

  // Poll (every 3s, up to ~1 min) until the webhook has recorded the payment.
  useEffect(() => {
    if (!returned || returned.kind !== 'paid' || returned.confirmed) return
    let tries = 0
    const since = Date.now() - 30 * 60_000
    const tick = setInterval(async () => {
      tries += 1
      const fresh = await load()
      // Recorded = a payment row for this invoice from the last half hour.
      const landed = fresh?.payments.some((p) => p.invoice_id === returned.id && new Date(p.recorded_at).getTime() > since)
      if (landed) { setReturned({ ...returned, confirmed: true }); clearInterval(tick) } else if (tries >= 20) clearInterval(tick)
    }, 3000)
    return () => clearInterval(tick)
  }, [returned, load])

  async function pay(inv: Invoice, amount?: number) {
    setPaying(inv.id)
    try {
      const res = await fetch(`/api/invoices/${inv.id}/checkout`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ return_to: 'portal', ...(amount ? { amount } : {}) }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.url) throw new Error(body.error ?? 'Online payment isn’t available right now')
      window.location.href = body.url
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t start the payment')
      setPaying(null)
    }
  }

  if (error && !invoices) return <ErrorCard message={error} onRetry={load} />
  if (!invoices) {
    return (
      <div className="space-y-4">
        <Shimmer className="h-40 rounded-2xl" />
        <Shimmer className="h-28" /><Shimmer className="h-28" />
      </div>
    )
  }

  const open = invoices.filter((i) => OPEN.includes(i.status) && remainingOf(i) > 0)
  const outstanding = round2(open.reduce((s, i) => s + remainingOf(i), 0))
  const today = todayKey()
  const overdue = open.filter((i) => i.status === 'overdue' || (i.due_date && i.due_date < today))
  const nextDue = open.filter((i) => i.due_date).sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1))[0]
  const settled = invoices.filter((i) => i.status === 'paid')
  const returnedInvoice = returned ? invoices.find((i) => i.id === returned.id) : null

  return (
    <div className="space-y-5">
      {returned && (
        <div className="card p-4 flex items-start gap-3" style={{ borderColor: returned.kind === 'paid' ? 'var(--success)' : 'var(--border)' }}>
          {returned.kind === 'paid'
            ? returned.confirmed ? <CheckCircle2 className="w-5 h-5 flex-shrink-0" style={{ color: 'var(--success)' }} /> : <Loader2 className="w-5 h-5 flex-shrink-0 animate-spin text-taupe-500" />
            : <X className="w-5 h-5 flex-shrink-0 text-taupe-500" />}
          <div className="flex-1 min-w-0">
            <p className="text-sm text-ink font-medium">
              {returned.kind === 'cancelled' ? 'Payment cancelled — no money was taken.'
                : returned.confirmed ? `Payment received${returnedInvoice ? ` for ${returnedInvoice.invoice_number}` : ''} — thank you.`
                  : 'Thank you — confirming your payment…'}
            </p>
            {returned.kind === 'paid' && (
              <p className="text-xs text-taupe-500 mt-0.5">
                {returned.confirmed ? 'Your receipt is on its way by email and is listed below.' : 'This usually takes a few seconds. You can leave this page — we’ll email your receipt.'}
              </p>
            )}
          </div>
          <button type="button" onClick={() => setReturned(null)} className="text-taupe-500 hover:text-ink" aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Hero */}
      <div className="rounded-2xl p-5 sm:p-6 text-white" style={{ background: HERO_BG }}>
        <Eyebrow light>Billing</Eyebrow>
        <p className="text-4xl sm:text-5xl leading-tight mt-1 tabular-nums" style={DISPLAY}>{outstanding > 0 ? aed(outstanding, 2) : 'All settled'}</p>
        <p className="text-sm text-white/75 mt-1">
          {outstanding > 0
            ? `${open.length} open ${open.length === 1 ? 'invoice' : 'invoices'}${overdue.length ? ` · ${overdue.length} overdue` : nextDue ? ` · next due ${dubaiDate(nextDue.due_date)}` : ''}`
            : 'Nothing to pay right now. Thank you.'}
        </p>
      </div>

      {/* Open invoices */}
      {open.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xl text-ink px-1" style={DISPLAY}>To pay</h2>
          {open.map((inv) => {
            const remaining = remainingOf(inv)
            const late = inv.status === 'overdue' || (!!inv.due_date && inv.due_date < today)
            const partOpen = partFor === inv.id
            const min = Math.min(10, remaining)
            const asked = Number(partAmount)
            const partValid = Number.isFinite(asked) && asked >= min && asked <= remaining
            return (
              <div key={inv.id} className="card p-4 sm:p-5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium text-ink">{inv.invoice_number}</p>
                      {late && <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: 'var(--danger-bg)', color: 'var(--danger)' }}>Overdue</span>}
                      {inv.status === 'partially_paid' && <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: 'var(--info-bg)', color: 'var(--info)' }}>Part paid</span>}
                    </div>
                    {inv.subject && <p className="text-xs text-taupe-600 truncate mt-0.5">{inv.subject}</p>}
                    <p className="text-2xl text-ink tabular-nums mt-1" style={DISPLAY}>{aed(remaining, 2)}</p>
                    <p className="text-xs text-taupe-500">
                      {Number(inv.amount_paid ?? 0) > 0 ? `of ${aed(inv.total, 2)} · ${aed(inv.amount_paid, 2)} paid` : `Issued ${dubaiDate(inv.issue_date)}`}
                      {inv.due_date ? ` · due ${dubaiDate(inv.due_date, { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 sm:justify-end">
                    <a href={`/invoice/${inv.id}`} target="_blank" rel="noopener noreferrer" className="btn-ghost btn-sm"><FileText className="w-3.5 h-3.5" /> View</a>
                    <button type="button" className="btn-secondary btn-sm" disabled={paying !== null}
                      onClick={() => { setPartFor(partOpen ? null : inv.id); setPartAmount('') }}>
                      Pay part
                    </button>
                    <button type="button" className="btn-primary btn-sm" disabled={paying !== null} onClick={() => pay(inv)}>
                      {paying === inv.id && !partOpen ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CreditCard className="w-3.5 h-3.5" />} Pay {aed(remaining, 2)}
                    </button>
                  </div>
                </div>
                {partOpen && (
                  <div className="mt-3 rounded-xl bg-paper-50 border border-paper-200 p-3 flex flex-col sm:flex-row sm:items-end gap-2">
                    <label className="flex-1">
                      <span className="text-xs text-taupe-600">Amount to pay now (AED {min.toFixed(2)} – {remaining.toFixed(2)})</span>
                      <input className="input mt-1" inputMode="decimal" type="number" min={min} max={remaining} step="0.01" autoFocus
                        value={partAmount} onChange={(e) => setPartAmount(e.target.value)} placeholder={String(Math.round(remaining / 2))} />
                    </label>
                    <button type="button" className="btn-primary btn-sm" disabled={!partValid || paying !== null} onClick={() => pay(inv, round2(asked))}>
                      {paying === inv.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CreditCard className="w-3.5 h-3.5" />} Pay {partValid ? aed(asked, 2) : 'part'}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          <p className="text-[11px] text-taupe-500 px-1">Card payments are processed securely by Stripe. Your receipt is emailed as soon as the payment clears.</p>
        </section>
      )}

      {/* Receipts */}
      <section className="card overflow-hidden">
        <div className="px-5 pt-4 pb-2 flex items-center gap-2">
          <Receipt className="w-4 h-4 text-brand-600" />
          <h2 className="text-xl text-ink" style={DISPLAY}>Receipts</h2>
        </div>
        {payments === null ? <div className="p-5"><Shimmer className="h-16" /></div> : payments.length === 0 ? (
          <p className="px-5 pb-6 pt-2 text-sm text-taupe-500">Payments you make will appear here, each with a downloadable receipt.</p>
        ) : (
          <ul className="divide-y divide-paper-200">
            {payments.map((p) => (
              <li key={p.id} className="px-5 py-3 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink tabular-nums">{aed(p.amount, 2)} <span className="text-taupe-500">· {p.invoice_number}</span></p>
                  <p className="text-xs text-taupe-500 truncate">{dubaiDate(p.payment_date, { day: 'numeric', month: 'short', year: 'numeric' })} · {p.method}{p.subject ? ` · ${p.subject}` : ''}</p>
                </div>
                {['paid', 'partially_paid'].includes(p.invoice_status) && (
                  <a href={`/api/portal/receipts/${p.invoice_id}`} target="_blank" rel="noopener noreferrer" className="btn-ghost btn-sm flex-shrink-0" title="Download receipt (PDF)">
                    <Download className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Receipt</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Settled invoices without a recorded payment row (older ones) still get their receipt. */}
      {settled.length > 0 && (
        <section className="card overflow-hidden">
          <div className="px-5 pt-4 pb-2"><h2 className="text-xl text-ink" style={DISPLAY}>Paid invoices</h2></div>
          <ul className="divide-y divide-paper-200">
            {settled.slice(0, 24).map((inv) => (
              <li key={inv.id} className="px-5 py-3 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink">{inv.invoice_number} <span className="text-taupe-500 tabular-nums">· {aed(inv.total, 2)}</span></p>
                  <p className="text-xs text-taupe-500 truncate">Paid {dubaiDate(inv.paid_date, { day: 'numeric', month: 'short', year: 'numeric' })}{inv.subject ? ` · ${inv.subject}` : ''}</p>
                </div>
                <a href={`/invoice/${inv.id}`} target="_blank" rel="noopener noreferrer" className="btn-ghost btn-sm"><FileText className="w-3.5 h-3.5" /></a>
                <a href={`/api/portal/receipts/${inv.id}`} target="_blank" rel="noopener noreferrer" className="btn-ghost btn-sm" title="Download receipt (PDF)"><Download className="w-3.5 h-3.5" /></a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
