import { brandedEmail } from '@/lib/emailLayout'
import { NextRequest, NextResponse } from 'next/server'
import { docLink } from '@/lib/docAccess'
import { createClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { requireInvoicesSend } from '@/lib/apiAuth'
import { escapeHtml } from '@/lib/utils'
import { renderDocumentPdf } from '@/lib/pdf/DocumentPdf'
import { notifyUsers } from '@/lib/notify'
import { archivePdfBestEffort } from '@/lib/documentArchive'

export const runtime = 'nodejs'

const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const authz = await requireInvoicesSend()
  if ('res' in authz) return authz.res

  const resend = new Resend(process.env.RESEND_API_KEY)

  const { data: q, error } = await admin()
    .from('quotations')
    .select('*, client:clients(company_name, email, contact_person, phone, address), items:quotation_items(*)')
    .eq('id', params.id)
    .single()

  if (error || !q) return NextResponse.json({ error: 'Quotation not found' }, { status: 404 })
  if (!q.client?.email) return NextResponse.json({ error: 'Client has no email address' }, { status: 400 })

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://mesh-media.vercel.app'
  const quoteUrl = docLink(baseUrl, 'quotation', params.id, q.public_token)
  const clientName = escapeHtml(q.client.contact_person ?? q.client.company_name)

  const items = (q.items ?? []).map((i: any) => ({
    description: i.description, quantity: Number(i.quantity),
    unit_price: Number(i.unit_price), amount: Number(i.amount),
  }))
  const subtotal = items.reduce((s: number, i: any) => s + i.amount, 0)
  const discountAmount = q.discount_type === 'percent' ? subtotal * (Number(q.discount_value ?? 0) / 100)
    : q.discount_type === 'flat' ? Number(q.discount_value ?? 0) : 0

  const pdfBuffer = await renderDocumentPdf({
    type: 'quotation',
    number: q.quote_number,
    issueDate: q.issue_date,
    dueOrExpiryDate: q.expiry_date,
    dueOrExpiryLabel: 'Valid Until',
    subject: q.subject,
    client: q.client ?? { company_name: 'Unknown' },
    items,
    subtotal,
    discountAmount,
    taxRate: Number(q.tax_rate ?? 0),
    taxAmount: Number(q.tax_amount ?? 0),
    total: Number(q.total ?? 0),
    notes: q.notes,
    terms: q.terms,
    baseUrl,
  })

  await archivePdfBestEffort(admin(), {
    entityType: 'quotation',
    entityId: q.id,
    documentNumber: q.quote_number,
    clientName: q.client?.company_name,
    pdf: Buffer.from(pdfBuffer),
    generatedBy: authz.user.id,
  })

  const { error: sendError } = await resend.emails.send({
    from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'hello@m3m.ae'}>`,
    to: q.client.email,
    subject: `Quotation ${q.quote_number} from MeshMedia`,
    html: brandedEmail({
      preview: `Quotation ${q.quote_number}${q.subject ? ` · ${q.subject}` : ''}`,
      eyebrow: `Quotation ${q.quote_number}`,
      title: q.subject ? String(q.subject) : 'Your proposal',
      subtitle: `AED ${Number(q.total).toLocaleString('en-AE', { minimumFractionDigits: 2 })}${q.expiry_date ? ` · valid until ${new Date(q.expiry_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}`,
      bodyHtml: `<p style="margin:0 0 10px">Dear ${clientName},</p><p style="margin:0">Thank you for the opportunity. Here’s our proposal — you can review it and accept it online in a minute. The PDF is attached too.</p>`,
      cta: { label: 'Review & accept', url: quoteUrl },
      rowsTitle: 'What’s included',
      rows: [
        ...(q.items ?? []).slice(0, 8).map((item: any) => [String(item.description).slice(0, 70), `AED ${Number(item.amount).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`] as [string, string]),
        ...(Number(q.tax_amount ?? 0) > 0 ? [[`VAT ${Number(q.tax_rate)}%`, `AED ${Number(q.tax_amount).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`] as [string, string]] : []),
        ['Total', `AED ${Number(q.total).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`],
      ],
      afterHtml: `<p style="margin:20px 0 0;font-size:14px;color:#7A6F66">Questions? Just reply to this email or message us on WhatsApp.</p>`,
    }),
    attachments: [{
      filename: `${q.quote_number}.pdf`,
      content: Buffer.from(pdfBuffer),
    }],
  })

  if (sendError) return NextResponse.json({ error: sendError.message }, { status: 500 })

  const db = admin()
  await db.from('quotations').update({ status: 'sent' }).eq('id', params.id)

  // Notify admins in-app
  const { data: admins } = await db.from('profiles').select('id').in('role', ['owner', 'admin'])
  if (admins?.length) {
    await notifyUsers(db, {
      userIds: admins.map(a => a.id),
      title: `Quotation ${q.quote_number} emailed`,
      body: `Sent to ${q.client.email} · AED ${Number(q.total).toLocaleString()}`,
      href: '/finance/quotations',
      category: 'critical_alert',
    })
  }

  return NextResponse.json({ success: true, to: q.client.email })
}
