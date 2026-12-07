import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { requireFinanceWrite } from '@/lib/apiAuth'
import { canOpenDoc } from '@/lib/docAccess'
import { logActivity } from '@/lib/activityLog'
import { emitCelineEvent } from '@/lib/celine/events'
import { computeTotals } from '@/lib/documentTotals'
import { sendPaymentReceiptBestEffort } from '@/lib/paymentReceipt'
import { emitAutomationEvent } from '@/lib/automations/engine'

const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

// Opened by the secret link (?token=) or by a signed-in user who can see it
// (finance staff, or the client it belongs to). A bare id is not enough.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const { data, error } = await admin()
    .from('invoices')
    .select('*, client:clients(company_name, email, contact_person, phone, address), items:invoice_items(*)')
    .eq('id', params.id)
    .maybeSingle()
  if (error || !data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const access = await canOpenDoc('invoice', data, req.nextUrl.searchParams.get('token'))
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

  // Tell Celine when an actual client (not staff) opens their invoice —
  // she uses repeat views of overdue invoices as a payment-psychology signal.
  notifyCelineIfClientView(params.id, data).catch(() => {})

  return NextResponse.json(data)
}

async function notifyCelineIfClientView(invoiceId: string, invoice: any) {
  const supabase = createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (profile?.role !== 'client') return
  await emitCelineEvent('invoice_viewed', 'client', {
    invoice_id: invoiceId,
    invoice_number: invoice.invoice_number,
    client_name: invoice.client?.company_name,
    status: invoice.status,
    amount: invoice.total,
  })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res

  const body = await req.json()
  const { items, ...invoiceData } = body
  const { data: before } = await admin().from('invoices').select('status, paid_date').eq('id', params.id).single()

  // Revenue reporting is keyed off paid_date, not status — stamp it the
  // moment an invoice is marked paid (unless already set / explicitly
  // provided), and clear it if the status is reverted away from paid.
  if (invoiceData.status === 'paid') {
    if (!invoiceData.paid_date) {
      if (!before?.paid_date) invoiceData.paid_date = new Date().toISOString().split('T')[0]
    }
    // Manually marking paid (without going through the payments flow) should
    // still leave the running total consistent for outstanding-balance math.
    const { data: existingTotal } = await admin().from('invoices').select('total').eq('id', params.id).single()
    if (existingTotal) invoiceData.amount_paid = existingTotal.total
  } else if (invoiceData.status && invoiceData.status !== 'paid') {
    invoiceData.paid_date = null
  }

  // Paid (or cancelled) invoices exit the dunning sequence entirely.
  if (invoiceData.status === 'paid' || invoiceData.status === 'cancelled') {
    invoiceData.dunning_stage = 0
    invoiceData.last_reminder_sent_at = null
  }

  if (items) {
    const { subtotal, taxAmount, total } = computeTotals(items, invoiceData.discount_type, invoiceData.discount_value, invoiceData.tax_rate)
    await admin().from('invoice_items').delete().eq('invoice_id', params.id)
    await admin().from('invoice_items').insert(
      items.map((item: { description: string; quantity: number; unit_price: number }, idx: number) => ({
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        amount: item.quantity * item.unit_price,
        invoice_id: params.id,
        sort_order: idx,
      }))
    )
    invoiceData.subtotal = subtotal
    invoiceData.tax_amount = taxAmount
    invoiceData.total = total
  }

  const { data, error } = await admin().from('invoices').update(invoiceData).eq('id', params.id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'invoice', params.id, data.invoice_number)
  if (data.status === 'paid') await sendPaymentReceiptBestEffort(admin(), params.id)
  if (data.status === 'paid' && before?.status !== 'paid') {
    const { data: client } = await admin().from('clients').select('company_name').eq('id', data.client_id).single()
    await emitAutomationEvent('invoice_paid', {
      eventKey: data.id, actorId: auth.user.id, entityId: data.id, entityType: 'invoice', clientId: data.client_id, projectId: data.project_id,
      values: { invoice_number: data.invoice_number, client_name: client?.company_name, company_name: client?.company_name, total: data.total, status: data.status },
    })
  }
  return NextResponse.json(data)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res

  const { data: existing } = await admin().from('invoices').select('invoice_number').eq('id', params.id).single()
  const { error } = await admin().from('invoices').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'invoice', params.id, existing?.invoice_number)
  return NextResponse.json({ success: true })
}
