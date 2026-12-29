import { brandedEmail, bankBox } from '@/lib/emailLayout'
import { ziinaCharge, ziinaConfigured } from '@/lib/ziina'
import { NextRequest, NextResponse } from 'next/server'
import { docLink } from '@/lib/docAccess'
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { requireInvoicesSend } from '@/lib/apiAuth'
import { escapeHtml } from '@/lib/utils'
import { notifyUsers } from '@/lib/notify'
import { renderDocumentPdf } from '@/lib/pdf/DocumentPdf'
import { archivePdfBestEffort } from '@/lib/documentArchive'

export const runtime = 'nodejs'

const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const authz = await requireInvoicesSend()
  if ('res' in authz) return authz.res

  const resend = new Resend(process.env.RESEND_API_KEY)

  const { data: inv, error } = await admin()
    .from('invoices')
    .select('*, client:clients(company_name, email, contact_person, phone, address), items:invoice_items(*)')
    .eq('id', params.id)
    .single()

  if (error || !inv) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
  if (!inv.client?.email) return NextResponse.json({ error: 'Client has no email address' }, { status: 400 })

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://mesh-media.vercel.app'
  const invoiceUrl = docLink(baseUrl, 'invoice', params.id, inv.public_token)
  const clientName = escapeHtml(inv.client.contact_person ?? inv.client.company_name)

  const items = (inv.items ?? []).map((i: any) => ({
    description: i.description, quantity: Number(i.quantity),
    unit_price: Number(i.unit_price), amount: Number(i.amount),
  }))
  const subtotal = items.reduce((s: number, i: any) => s + i.amount, 0)
  const discountAmount = inv.discount_type === 'percent' ? subtotal * (Number(inv.discount_value ?? 0) / 100)
    : inv.discount_type === 'flat' ? Number(inv.discount_value ?? 0) : 0
  const isPaid = inv.status === 'paid'
  const balanceDue = isPaid ? 0 : Math.max(0, Number(inv.total ?? 0) - Number(inv.amount_paid ?? 0))
  const card = !isPaid && balanceDue > 0 && ziinaConfigured() ? ziinaCharge(balanceDue) : null
  const payUrl = `${baseUrl}/api/invoices/${params.id}/pay?token=${encodeURIComponent(inv.public_token ?? '')}`

  const pdfBuffer = await renderDocumentPdf({
    type: 'invoice',
    number: inv.invoice_number,
    issueDate: inv.issue_date,
    dueOrExpiryDate: inv.due_date,
    dueOrExpiryLabel: 'Due Date',
    subject: inv.subject,
    client: inv.client ?? { company_name: 'Unknown' },
    items,
    subtotal,
    discountAmount,
    taxRate: Number(inv.tax_rate ?? 0),
    taxAmount: Number(inv.tax_amount ?? 0),
    total: Number(inv.total ?? 0),
    status: inv.status,
    amountPaid: Number(inv.amount_paid ?? 0),
    paidDate: inv.paid_date,
    notes: inv.notes,
    terms: inv.terms,
    baseUrl,
  })

  await archivePdfBestEffort(admin(), {
    entityType: 'invoice',
    entityId: inv.id,
    documentNumber: inv.invoice_number,
    clientName: inv.client?.company_name,
    pdf: Buffer.from(pdfBuffer),
    generatedBy: authz.user.id,
  })

  const { error: sendError } = await resend.emails.send({
    from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'invoices@m3m.ae'}>`,
    to: inv.client.email,
    subject: `Invoice ${inv.invoice_number} from MeshMedia`,
    html: brandedEmail({
      preview: isPaid ? `Invoice ${inv.invoice_number} — paid in full. Thank you!` : `Invoice ${inv.invoice_number} · AED ${balanceDue.toLocaleString('en-AE', { minimumFractionDigits: 2 })} due`,
      eyebrow: `Invoice ${inv.invoice_number}`,
      title: isPaid ? 'Paid in full' : `AED ${balanceDue.toLocaleString('en-AE', { minimumFractionDigits: 2 })}`,
      subtitle: isPaid
        ? (inv.paid_date ? `Settled on ${new Date(inv.paid_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}` : undefined)
        : inv.due_date ? `Due by ${new Date(inv.due_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}` : undefined,
      badge: isPaid ? { label: 'PAID IN FULL', tone: 'green' } : undefined,
      bodyHtml: `<p style="margin:0 0 10px">Dear ${clientName},</p><p style="margin:0">${isPaid ? 'Thank you — this invoice is settled in full. A copy is attached for your records.' : `Here’s your invoice${inv.subject ? ` for <strong>${escapeHtml(inv.subject)}</strong>` : ''}. You can pay securely in a tap with Apple Pay or card, or by bank transfer.`}</p>`,
      cta: isPaid
        ? { label: 'View invoice', url: invoiceUrl }
        : card ? { label: `Pay AED ${card.charge.toLocaleString('en-AE', { minimumFractionDigits: 2 })} with Apple Pay or card`, url: payUrl, note: `Includes AED ${card.fee.toLocaleString('en-AE', { minimumFractionDigits: 2 })} card fee · bank transfer has no fee` }
        : { label: 'View & pay invoice', url: invoiceUrl },
      secondary: isPaid ? undefined : { label: 'View & download the invoice', url: invoiceUrl },
      rowsTitle: 'Summary',
      rows: [
        ...(inv.items ?? []).slice(0, 6).map((item: any) => [String(item.description).slice(0, 70), `AED ${Number(item.amount).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`] as [string, string]),
        ...(Number(inv.tax_amount ?? 0) > 0 ? [[`VAT ${Number(inv.tax_rate)}%`, `AED ${Number(inv.tax_amount).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`] as [string, string]] : []),
        ['Total', `AED ${Number(inv.total).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`],
      ],
      afterHtml: isPaid ? '' : bankBox(`AED ${balanceDue.toLocaleString('en-AE', { minimumFractionDigits: 2 })}`, inv.invoice_number),
    }),
    attachments: [{
      filename: `${inv.invoice_number}.pdf`,
      content: Buffer.from(pdfBuffer),
    }],
  })

  if (sendError) return NextResponse.json({ error: sendError.message }, { status: 500 })

  // Sending is a delivery action, not a payment-state change. Only move a
  // draft into sent; never downgrade paid, partially-paid, or overdue invoices.
  const db = admin()
  await db.from('invoices').update({ status: 'sent' }).eq('id', params.id).eq('status', 'draft')

  // Notify admins
  const { data: admins } = await db.from('profiles').select('id').in('role', ['owner', 'admin'])
  if (admins?.length) {
    await notifyUsers(db, {
      userIds: admins.map(a => a.id),
      title: `Invoice ${inv.invoice_number} emailed`,
      body: `Sent to ${inv.client.email} · AED ${Number(inv.total).toLocaleString()}`,
      href: '/finance/invoices',
      category: 'critical_alert',
    })
  }

  return NextResponse.json({ success: true, to: inv.client.email })
}
