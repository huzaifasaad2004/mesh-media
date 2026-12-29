'use client'

import { useEffect, useState } from 'react'

/** The pay button. With Ziina's embedded checkout switched on it opens the
 *  card / Apple Pay form right on this page; otherwise it hands over to
 *  Ziina's secure page and comes back here when done. */
export default function PayPanel({ invoiceId, token, label, embedded }: { invoiceId: string; token: string; label: string; embedded: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [frame, setFrame] = useState<{ src: string; pi: string } | null>(null)

  useEffect(() => {
    if (!frame) return
    const onMessage = (e: MessageEvent) => {
      let d: any = e.data
      if (typeof d === 'string') { try { d = JSON.parse(d) } catch { return } }
      if (!d || !/ZIINA/i.test(String(d.type ?? ''))) return
      const status = String(d.status ?? d.payload?.status ?? d.data?.status ?? '')
      if (status === 'completed') window.location.href = `/api/invoices/${invoiceId}/ziina/return?status=paid&to=public&pi=${encodeURIComponent(frame.pi)}`
      if (status === 'failed') setError('The payment didn’t go through — please try again or use another card.')
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frame, invoiceId])

  const pay = async () => {
    setBusy(true); setError('')
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, return_to: 'public' }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || !d.url) throw new Error(d.error ?? 'Couldn’t start the payment')
      if (embedded && d.embedded_url && d.payment_id) {
        const u = new URL(d.embedded_url)
        u.searchParams.set('version', 'latest')
        setFrame({ src: u.toString(), pi: d.payment_id })
        setBusy(false)
        return
      }
      window.location.href = d.url
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t start the payment')
      setBusy(false)
    }
  }

  if (frame) {
    return (
      <div style={{ marginTop: 18 }}>
        <iframe title="Payment" src={frame.src} allow="payment" style={{ width: '100%', height: 820, border: 0, borderRadius: 14 }} />
      </div>
    )
  }

  return (
    <div style={{ marginTop: 20 }}>
      <button
        type="button"
        onClick={pay}
        disabled={busy}
        style={{ width: '100%', padding: '16px 18px', borderRadius: 14, border: 0, cursor: busy ? 'wait' : 'pointer', color: '#fff', fontSize: 17, fontWeight: 700, background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: busy ? 0.7 : 1 }}
      >
        {busy ? 'Opening secure payment…' : (<><svg width="18" height="18" viewBox="0 0 814 1000" fill="#fff" aria-hidden><path d="M788 341c-6 4-108 62-108 190 0 148 130 200 134 201-1 3-21 71-68 141-42 61-87 122-153 122s-84-39-161-39c-75 0-102 40-163 40s-103-57-152-126C61 789 14 659 14 535 14 336 143 231 270 231c67 0 123 44 165 44 40 0 103-47 179-47 29 0 133 3 174 113zM543 154c31-37 53-88 53-139 0-7-1-14-2-20-50 2-110 33-146 75-28 32-54 83-54 135 0 8 1 15 2 18 3 1 8 1 13 1 45 0 102-30 134-70z"/></svg>{label}</>)}
      </button>
      <p style={{ margin: '8px 0 0', textAlign: 'center', fontSize: 12, color: '#7A6F66' }}>Apple Pay, Google Pay or any card · encrypted and secure</p>
      {error ? <p style={{ margin: '10px 0 0', textAlign: 'center', fontSize: 13, color: '#9B1C1C' }}>{error}</p> : null}
    </div>
  )
}
