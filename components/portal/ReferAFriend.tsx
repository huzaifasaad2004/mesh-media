'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Gift, Copy, Share2, MessageCircle, ArrowRight } from 'lucide-react'

type Summary = {
  code: string; active: boolean; link: string; reward: string; share_text: string; company: string
  referrals: { id: string; name: string | null; company: string | null; status: string; status_label: string; credit_amount: number | null; credit_label: string; created_at: string }[]
  totals: { count: number; won: number; earned: number; used: number; available: number }
}

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
const aed = (n: number) => `AED ${n.toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** Client portal "Refer a friend": personal link, share buttons, their referrals and credit. */
export default function ReferAFriend({ variant = 'full' }: { variant?: 'card' | 'full' }) {
  const [s, setS] = useState<Summary | null | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    fetch('/api/portal/referrals', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then(setS).catch(() => setS(null))
  }, [])

  if (s === undefined) return <div className={`card p-5 ${variant === 'card' ? 'md:col-span-2' : ''}`}><div className="h-5 w-40 bg-paper-100 rounded animate-pulse mb-3" /><div className="h-10 bg-paper-100 rounded animate-pulse" /></div>
  if (s === null || !s.active) return variant === 'full' ? <div className="card p-6 text-sm text-taupe-600">Referrals aren&apos;t available on your account right now.</div> : null

  const copy = async () => { try { await navigator.clipboard.writeText(s.link); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { /* ignore */ } }
  const share = async () => {
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try { await navigator.share({ title: 'Mesh Media', text: s.share_text, url: s.link }); return } catch { /* cancelled */ }
    }
    copy()
  }
  const wa = `https://wa.me/?text=${encodeURIComponent(s.share_text)}`

  if (variant === 'card') {
    return (
      <div className="md:col-span-2 rounded-2xl p-5 text-[#FBF3E8]" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
          <div className="flex-1 min-w-0">
            <p className="text-[11px] uppercase tracking-[0.2em] opacity-70 flex items-center gap-1.5"><Gift className="w-3.5 h-3.5" /> Refer a friend</p>
            <p className="text-2xl mt-1" style={DISPLAY}>Know a brand that needs us? Earn {s.reward}.</p>
            {s.totals.available > 0 && <p className="text-sm opacity-80 mt-1">You have {aed(s.totals.available)} credit waiting for your next invoice.</p>}
          </div>
          <div className="flex gap-2 shrink-0">
            <button onClick={share} className="inline-flex items-center gap-1.5 rounded-lg bg-[#FBF3E8] text-[#5A0F15] px-3.5 py-2 text-sm font-medium"><Share2 className="w-4 h-4" /> Share link</button>
            <Link href="/portal/referrals" className="inline-flex items-center gap-1 rounded-lg border border-[#FBF3E8]/40 px-3 py-2 text-sm">Details <ArrowRight className="w-3.5 h-3.5" /></Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl p-6 text-[#FBF3E8]" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
        <p className="text-[11px] uppercase tracking-[0.2em] opacity-70">Refer a friend</p>
        <h1 className="text-3xl sm:text-4xl mt-1" style={DISPLAY}>Introduce a brand, earn {s.reward}</h1>
        <p className="text-sm opacity-80 mt-2 max-w-xl">Share your personal link. When they become a client and pay their first invoice, the credit comes off your next invoice automatically.</p>
        <div className="mt-4 flex flex-col sm:flex-row gap-2">
          <code className="flex-1 min-w-0 truncate rounded-lg bg-white/10 border border-white/20 px-3 py-2 text-sm">{s.link}</code>
          <div className="flex gap-2">
            <button onClick={copy} className="inline-flex items-center gap-1.5 rounded-lg bg-[#FBF3E8] text-[#5A0F15] px-3.5 py-2 text-sm font-medium"><Copy className="w-4 h-4" /> {copied ? 'Copied' : 'Copy'}</button>
            <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-white/30 px-3.5 py-2 text-sm"><MessageCircle className="w-4 h-4" /> WhatsApp</a>
            <button onClick={share} className="inline-flex items-center gap-1.5 rounded-lg border border-white/30 px-3.5 py-2 text-sm sm:hidden"><Share2 className="w-4 h-4" /> Share</button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[['Referred', String(s.totals.count)], ['Became clients', String(s.totals.won)], ['Credit available', aed(s.totals.available)]].map(([l, v]) => (
          <div key={l} className="card p-4">
            <p className="text-[11px] text-taupe-500 uppercase tracking-wide">{l}</p>
            <p className="text-2xl sm:text-3xl text-ink tabular-nums mt-1" style={DISPLAY}>{v}</p>
          </div>
        ))}
      </div>

      <div className="card overflow-hidden">
        <h2 className="text-lg font-semibold px-5 pt-5 pb-3" style={DISPLAY}>Your referrals</h2>
        {s.referrals.length === 0 ? (
          <p className="px-5 pb-6 text-sm text-taupe-600">Nobody yet — your link is ready whenever you are.</p>
        ) : (
          <ul className="divide-y divide-paper-200">
            {s.referrals.map((r) => (
              <li key={r.id} className="px-5 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-ink truncate">{r.name ?? 'Your referral'}{r.company ? <span className="text-taupe-500"> · {r.company}</span> : null}</p>
                  <p className="text-xs text-taupe-500">{r.status_label} · {new Date(r.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                </div>
                <div className="text-right shrink-0">
                  {r.credit_amount !== null && <p className="text-sm tabular-nums text-ink">{aed(r.credit_amount)}</p>}
                  <p className="text-xs text-taupe-500">{r.credit_label}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
