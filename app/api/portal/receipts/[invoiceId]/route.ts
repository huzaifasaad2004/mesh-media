import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requirePortalClient } from '@/lib/portalAuth'
import { receiptPdfForInvoice } from '@/lib/paymentReceipt'

export const runtime = 'nodejs'

// Branded receipt PDF for one of the client's own invoices (paid in full,
// or the payments received so far on a part-paid one).
export async function GET(_req: NextRequest, { params }: { params: { invoiceId: string } }) {
  const auth = await requirePortalClient()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: invoice } = await db.from('invoices').select('id, client_id').eq('id', params.invoiceId).maybeSingle()
  if (!invoice || invoice.client_id !== auth.client.id) return NextResponse.json({ error: 'Receipt not found' }, { status: 404 })
  const result = await receiptPdfForInvoice(db, params.invoiceId)
  if (!result) return NextResponse.json({ error: 'No payment has been received on this invoice yet' }, { status: 404 })
  const safe = result.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '-')
  return new NextResponse(new Uint8Array(result.pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="Payment-Receipt-${safe}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
