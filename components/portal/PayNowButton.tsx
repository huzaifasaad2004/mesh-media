'use client'

import { useState } from 'react'
import { CreditCard, Loader2 } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'

/** One tap to Stripe Checkout for the whole balance; back to /portal/billing after. */
export default function PayNowButton({ invoiceId, label = 'Pay now' }: { invoiceId: string; label?: string }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/checkout`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ return_to: 'portal' }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.url) throw new Error(body.error ?? 'Online payment isn’t available right now')
      window.location.href = body.url
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t start the payment')
      setBusy(false)
    }
  }
  return (
    <button type="button" onClick={go} disabled={busy} className="btn-primary btn-sm">
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CreditCard className="w-3.5 h-3.5" />} {label}
    </button>
  )
}
