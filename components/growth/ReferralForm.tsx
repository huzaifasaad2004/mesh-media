'use client'

import { useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
const input = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent'

/** The public referral form (m3m.ae/r/<code>). */
export default function ReferralForm({ code, referrer }: { code: string; referrer: string }) {
  const [form, setForm] = useState({ name: '', company: '', email: '', phone: '', message: '', website: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/referrals/public/${encodeURIComponent(code)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Something went wrong — please try again.')
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong — please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <div className="py-8 text-center">
        <CheckCircle2 className="mx-auto h-10 w-10 text-green-700" />
        <h2 className="mt-3 text-3xl text-ink" style={DISPLAY}>Thank you, {form.name.split(' ')[0]}.</h2>
        <p className="mt-2 text-sm text-taupe-600">We’ve got your details and will reach out within one working day. Say hi to {referrer} for us.</p>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <h2 className="text-2xl text-ink" style={DISPLAY}>Let’s talk</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm"><span className="mb-1 block font-medium text-umber-700">Your name *</span>
          <input className={input} value={form.name} onChange={set('name')} autoComplete="name" required maxLength={120} /></label>
        <label className="block text-sm"><span className="mb-1 block font-medium text-umber-700">Company</span>
          <input className={input} value={form.company} onChange={set('company')} autoComplete="organization" maxLength={160} /></label>
        <label className="block text-sm"><span className="mb-1 block font-medium text-umber-700">Email</span>
          <input className={input} type="email" value={form.email} onChange={set('email')} autoComplete="email" maxLength={200} /></label>
        <label className="block text-sm"><span className="mb-1 block font-medium text-umber-700">Phone / WhatsApp</span>
          <input className={input} type="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" maxLength={40} placeholder="+971" /></label>
      </div>
      <label className="block text-sm"><span className="mb-1 block font-medium text-umber-700">What are you looking for?</span>
        <textarea className={input} rows={3} value={form.message} onChange={set('message')} maxLength={1500} placeholder="e.g. monthly reels for our restaurant, a launch campaign…" /></label>
      {/* Honeypot — hidden from people, bots fill it in. */}
      <input type="text" name="website" value={form.website} onChange={set('website')} tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute left-[-9999px] h-0 w-0 opacity-0" />
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {busy ? 'Sending…' : 'Send my details'}
      </button>
      <p className="text-xs text-taupe-500">We only use your details to contact you about this enquiry.</p>
    </form>
  )
}
