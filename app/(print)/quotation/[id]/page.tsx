'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import DocumentTemplate from '@/components/DocumentTemplate'
import { Printer, Download, Mail, MessageCircle, ArrowLeft, Loader2, Check } from 'lucide-react'
import { COMPANY } from '@/lib/company'
import { waitForImages } from '@/lib/waitForImages'

const BRAND = '#6E1318'

export default function QuotationPrintPage() {
  const { id } = useParams<{ id: string }>()
  const [quote, setQuote] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [preparingPrint, setPreparingPrint] = useState(false)
  const [emailState, setEmailState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [emailMsg, setEmailMsg] = useState('')

  // See invoice print page for why: window.print() snapshots the DOM
  // immediately, so we wait for the logo/signature images to finish
  // decoding first, and never mutate styles right around the print() call.
  const printNow = async () => {
    setPreparingPrint(true)
    await waitForImages()
    setPreparingPrint(false)
    window.print()
  }

  const sendEmail = async () => {
    setEmailState('sending')
    try {
      const res = await fetch(`/api/quotations/${id}/send`, { method: 'POST' })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Send failed')
      setEmailState('sent'); setEmailMsg(`Sent to ${d.to}`)
      setTimeout(() => setEmailState('idle'), 5000)
    } catch (e: any) {
      setEmailState('error'); setEmailMsg(e.message)
      setTimeout(() => setEmailState('idle'), 5000)
    }
  }

  useEffect(() => {
    const linkToken = new URLSearchParams(window.location.search).get('token')
    fetch(`/api/quotations/${id}${linkToken ? `?token=${encodeURIComponent(linkToken)}` : ''}`)
      .then(r => r.json())
      .then(d => { setQuote(d); setLoading(false) })
  }, [id])

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: '#888', fontFamily: 'Inter, sans-serif' }}>
      Loading quotation…
    </div>
  )
  if (!quote || quote.error) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: '#888', fontFamily: 'Inter, sans-serif' }}>
      {quote?.error && quote.error !== 'Not found' ? quote.error : 'Quotation not found'}
    </div>
  )

  const items = (quote.items ?? []).map((i: any) => ({
    description: i.description,
    quantity: Number(i.quantity),
    unit_price: Number(i.unit_price),
    amount: Number(i.amount),
  }))
  const subtotal = items.reduce((s: number, i: any) => s + i.amount, 0)
  const discountAmount = quote.discount_type === 'percent' ? subtotal * (Number(quote.discount_value ?? 0) / 100)
    : quote.discount_type === 'flat' ? Number(quote.discount_value ?? 0) : 0
  const total = Number(quote.total ?? 0)
  const client = quote.client ?? { company_name: 'Unknown' }

  const pageUrl = typeof window !== 'undefined' ? `${window.location.origin}/quotation/${id}${quote.public_token ? `?token=${quote.public_token}` : ''}` : ''
  const waText = encodeURIComponent(
    `Hello ${client.company_name}, please find your quotation *${quote.quote_number}* for *AED ${total.toLocaleString()}*.\n\nView & download here: ${pageUrl}`
  )

  const btnStyle = (bg: string, color: string): React.CSSProperties => ({
    background: bg, border: 'none', color,
    padding: '7px 14px', borderRadius: 6, cursor: 'pointer',
    display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600,
    textDecoration: 'none', whiteSpace: 'nowrap',
  })

  return (
    <>
      <div className="no-print" style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 100,
        background: BRAND, padding: '10px 20px',
        display: 'flex', alignItems: 'center', gap: 10,
      }}>
        <button onClick={() => window.history.back()} style={btnStyle('rgba(255,255,255,0.15)', 'white')}>
          <ArrowLeft size={13} /> Back
        </button>

        <span style={{ color: 'rgba(255,255,255,0.5)', margin: '0 4px' }}>|</span>

        <span style={{ color: 'white', fontWeight: 600, fontSize: 13, flex: 1 }}>
          Quote #{quote.quote_number} · {client.company_name}
        </span>

        {/* Email — sends directly through the software via Resend */}
        {client.email && (
          <button onClick={sendEmail} disabled={emailState === 'sending'}
            style={btnStyle(
              emailState === 'sent' ? '#25a05a' : emailState === 'error' ? '#c0392b' : 'rgba(255,255,255,0.15)',
              'white'
            )}
            title={emailState === 'error' ? emailMsg : `Email this quotation to ${client.email}`}>
            {emailState === 'sending' ? <Loader2 size={13} className="animate-spin" />
              : emailState === 'sent' ? <Check size={13} />
              : <Mail size={13} />}
            {emailState === 'sending' ? 'Sending…'
              : emailState === 'sent' ? emailMsg
              : emailState === 'error' ? 'Failed — retry'
              : 'Send Email'}
          </button>
        )}

        {/* WhatsApp — always available; without a phone on file it opens
            WhatsApp's contact picker with the message prefilled */}
        <a href={client.phone
            ? `https://wa.me/${(client.phone as string).replace(/\D/g, '')}?text=${waText}`
            : `https://wa.me/?text=${waText}`}
          target="_blank" rel="noopener noreferrer"
          style={btnStyle('#25D366', 'white')}
          title={client.phone ? `WhatsApp ${client.phone}` : 'No phone on file — choose the contact in WhatsApp'}>
          <MessageCircle size={13} /> WhatsApp
        </a>

        <button onClick={printNow} disabled={preparingPrint} style={btnStyle('rgba(255,255,255,0.2)', 'white')}>
          {preparingPrint ? <Loader2 size={13} className="animate-spin" /> : <Printer size={13} />} Print
        </button>

        {/* Download PDF — a real server-generated .pdf file, no print dialog */}
        <a href={`/api/quotations/${id}/pdf`} style={btnStyle('white', BRAND)}>
          <Download size={13} /> Download PDF
        </a>
      </div>

      {emailState === 'error' && (
        <div className="no-print" style={{
          position: 'fixed', top: 48, left: 0, right: 0, zIndex: 99,
          background: '#c0392b', color: 'white', padding: '8px 20px',
          fontSize: 12, fontFamily: 'Inter, sans-serif',
        }}>
          Email failed: {emailMsg}
        </div>
      )}

      <div className="print-page-wrap" style={{ paddingTop: 60, background: '#f0ede8', minHeight: '100vh' }}>
        <div style={{ paddingBottom: 40 }}>
          <DocumentTemplate
            type="quotation"
            number={quote.quote_number}
            issueDate={quote.issue_date}
            dueOrExpiryDate={quote.expiry_date}
            dueOrExpiryLabel="Expiry Date"
            subject={quote.subject}
            client={client}
            items={items}
            subtotal={subtotal}
            discountAmount={discountAmount}
            taxRate={Number(quote.tax_rate ?? 0)}
            taxAmount={Number(quote.tax_amount ?? 0)}
            total={total}
            notes={quote.notes}
            terms={quote.terms}
          />
          {quote.status === 'accepted' && quote.signature_name && (
            <div style={{ maxWidth: 700, margin: '0 auto', padding: '0 20px' }}>
              <div style={{
                background: 'white', border: '1px solid #ece7e0', borderLeft: `4px solid ${BRAND}`,
                borderRadius: 6, padding: '16px 20px', marginTop: 12,
              }}>
                <div style={{ fontSize: 11, color: '#999', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>Signed &amp; Accepted</div>
                {quote.signature_data && <img src={quote.signature_data} alt="Signature" style={{ height: 48, marginBottom: 6 }} />}
                <div style={{ fontSize: 14, fontWeight: 600, color: '#1a1a1a' }}>{quote.signature_name}</div>
                <div style={{ fontSize: 12, color: '#888' }}>{quote.decided_at ? new Date(quote.decided_at).toLocaleString('en-GB') : ''}</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
