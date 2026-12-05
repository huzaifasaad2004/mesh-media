import { NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requirePortalClient } from '@/lib/portalAuth'

// The signed-in client's payment history — one row per payment received,
// newest first. Internal payment notes are never returned; only how it was
// paid ("Card · online" for Stripe, otherwise "Bank / recorded by Mesh Media").
export async function GET() {
  const auth = await requirePortalClient()
  if ('res' in auth) return auth.res
  const { data, error } = await serviceRole()
    .from('invoice_payments')
    .select('id, amount, payment_date, notes, created_at, invoice:invoices!inner(id, invoice_number, subject, total, amount_paid, status, client_id)')
    .eq('invoice.client_id', auth.client.id)
    .order('payment_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const rows = (data ?? []).map((p: any) => ({
    id: p.id,
    amount: Number(p.amount),
    payment_date: p.payment_date,
    recorded_at: p.created_at,
    method: /stripe/i.test(p.notes ?? '') ? 'Card · online' : 'Recorded by Mesh Media',
    invoice_id: p.invoice.id,
    invoice_number: p.invoice.invoice_number,
    subject: p.invoice.subject ?? null,
    invoice_total: Number(p.invoice.total),
    invoice_paid: Number(p.invoice.amount_paid ?? 0),
    invoice_status: p.invoice.status,
  }))
  return NextResponse.json(rows, { headers: { 'Cache-Control': 'no-store' } })
}
