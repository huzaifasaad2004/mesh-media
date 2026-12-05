'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Gift, Copy, Loader2, RefreshCw, Link2 } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'

type Ref = {
  id: string; code: string; status: 'new' | 'won' | 'lost' | 'void'; status_label: string
  referred_name: string | null; referred_company: string | null
  referrer: { id: string; company_name: string } | null; converted: { id: string; company_name: string } | null
  lead_id: string | null; lead_status: string | null
  credit_amount: number | null; credit_used: number | null; credit_status: string; credit_label: string
  earned_at: string | null; settled_note: string | null; created_at: string
}
type Data = {
  reward: string; can: { finance: boolean; write: boolean }
  totals: { referrals: number; open: number; won: number; credits_earned: number | null; credits_outstanding: number | null }
  top_referrers: { id: string; name: string; count: number; won: number }[]
  referrals: Ref[]
}

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
const aed = (n: number) => `AED ${n.toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const STATUS_CLS: Record<string, string> = { new: 'bg-paper-100 text-taupe-600', won: 'bg-emerald-50 text-emerald-700', lost: 'bg-gray-100 text-gray-500', void: 'bg-gray-100 text-gray-400' }

/** Staff referral dashboard: who referred whom, conversions, credits. */
export default function ReferralsPage() {
  const toast = useToast()
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [clients, setClients] = useState<{ id: string; company_name: string; status: string }[]>([])
  const [pick, setPick] = useState('')
  const [link, setLink] = useState<string | null>(null)
  const [applyFor, setApplyFor] = useState<{ ref: Ref; invoices: { id: string; invoice_number: string | null; status: string; total: number }[] } | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/referrals', { cache: 'no-store' })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) setError(d.error ?? 'Could not load referrals'); else { setError(null); setData(d) }
  }, [])
  useEffect(() => {
    load()
    fetch('/api/clients').then((r) => (r.ok ? r.json() : [])).then((d) => setClients(Array.isArray(d) ? d.filter((c: any) => ['active', 'onboarding', 'paused'].includes(c.status)) : [])).catch(() => {})
  }, [load])

  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast.success('Copied') } catch { toast.error('Copy failed') } }
  const getLink = async (clientId: string) => {
    setPick(clientId); setLink(null)
    if (!clientId) return
    const res = await fetch(`/api/referrals?client_id=${clientId}`)
    const d = await res.json().catch(() => ({}))
    if (res.ok) setLink(d.link); else toast.error(d.error ?? 'Could not get the link')
  }
  const post = async (url: string, body: Record<string, unknown>, ok: string) => {
    setBusy(url + String(body.action))
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(d.error ?? 'Something went wrong'); return false }
    toast.success(ok); load(); return true
  }
  const openApply = async (r: Ref) => {
    const res = await fetch(`/api/referrals/${r.id}`)
    const d = await res.json().catch(() => [])
    if (!res.ok) { toast.error(d.error ?? 'Could not load invoices'); return }
    setApplyFor({ ref: r, invoices: d })
  }

  return (
    <div className="max-w-5xl">
      <div className="page-header">
        <div>
          <h1>Referrals</h1>
          <p className="text-taupe-600 text-sm mt-0.5">Clients who send you new clients. Reward: {data?.reward ?? '…'}</p>
        </div>
        {data?.can.write && (
          <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => post('/api/referrals', { action: 'check' }, 'Checked for new conversions')}>
            {busy === '/api/referralscheck' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Check conversions
          </button>
        )}
      </div>

      {error && <div className="card p-4 text-sm text-red-600 mb-4">{error}</div>}
      {!data && !error && <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">{[0, 1, 2, 3].map((i) => <div key={i} className="card h-24 animate-pulse" />)}</div>}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
            {[
              ['Referrals', String(data.totals.referrals)],
              ['Still open', String(data.totals.open)],
              ['Became clients', String(data.totals.won)],
              ...(data.totals.credits_outstanding !== null ? [['Credit owed', aed(data.totals.credits_outstanding)]] : []),
            ].map(([label, value]) => (
              <div key={label} className="card p-4">
                <p className="text-xs text-taupe-500 uppercase tracking-wide">{label}</p>
                <p className="text-3xl text-umber-800 tabular-nums mt-1" style={DISPLAY}>{value}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
            <div className="card p-5 lg:col-span-2">
              <h3 className="flex items-center gap-2 mb-3"><Link2 className="w-4 h-4 text-gray-400" /> A client&apos;s referral link</h3>
              <select className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" value={pick} onChange={(e) => getLink(e.target.value)}>
                <option value="">Pick a client…</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.company_name}</option>)}
              </select>
              {link && (
                <div className="mt-3 flex items-center gap-2">
                  <code className="flex-1 min-w-0 truncate text-sm bg-paper-50 border border-paper-200 rounded-lg px-3 py-2">{link}</code>
                  <button className="btn-secondary btn-sm" onClick={() => copy(link)}><Copy className="w-3.5 h-3.5" /> Copy</button>
                </div>
              )}
              <p className="text-xs text-gray-500 mt-2">Clients also see their link in the portal and the app (Refer a friend).</p>
            </div>
            <div className="card p-5">
              <h3 className="mb-3">Top referrers</h3>
              {data.top_referrers.length === 0 ? <p className="text-sm text-gray-400">No referrals yet.</p> : (
                <ul className="space-y-2">
                  {data.top_referrers.map((t) => (
                    <li key={t.id} className="flex items-center justify-between text-sm">
                      <Link href={`/clients/${t.id}`} className="text-gray-800 hover:text-brand-700 truncate">{t.name}</Link>
                      <span className="text-xs text-gray-500 tabular-nums shrink-0">{t.won}/{t.count} won</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="card overflow-hidden">
            {data.referrals.length === 0 ? (
              <div className="p-10 text-center">
                <Gift className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                <p className="text-sm text-gray-500">No referrals yet. Share a client&apos;s link to get started.</p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {data.referrals.map((r) => (
                  <div key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-gray-800 truncate">
                        {r.lead_id ? <Link href={`/crm?lead=${r.lead_id}`} className="hover:text-brand-700">{r.referred_name ?? 'Referral'}</Link> : (r.referred_name ?? 'Referral')}
                        {r.referred_company && <span className="text-gray-400"> · {r.referred_company}</span>}
                      </p>
                      <p className="text-xs text-gray-500">Referred by {r.referrer ? <Link href={`/clients/${r.referrer.id}`} className="hover:text-brand-700">{r.referrer.company_name}</Link> : '—'} · {new Date(r.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                    </div>
                    <span className={`badge text-[10px] self-start sm:self-auto ${STATUS_CLS[r.status] ?? ''}`}>{r.status_label}</span>
                    <div className="text-right sm:w-44">
                      {r.credit_amount !== null ? (
                        <>
                          <p className="text-sm tabular-nums text-gray-800">{aed(r.credit_amount)}</p>
                          <p className="text-xs text-gray-500">{r.credit_label}{r.credit_used ? ` · ${aed(r.credit_used)} used` : ''}</p>
                        </>
                      ) : <p className="text-xs text-gray-500">{r.credit_label}</p>}
                    </div>
                    {data.can.write && (r.credit_status === 'earned' || r.credit_status === 'pending') && (
                      <div className="flex gap-1.5 sm:w-auto">
                        {r.credit_status === 'earned' && <button className="btn-ghost btn-sm" onClick={() => openApply(r)}>Apply</button>}
                        {r.credit_status === 'earned' && !r.credit_used && (
                          <button className="btn-ghost btn-sm" onClick={() => { const note = prompt('Credit note reference (optional)') ?? undefined; post(`/api/referrals/${r.id}`, { action: 'credit_note', note }, 'Marked as settled by credit note') }}>Credit note</button>
                        )}
                        {!r.credit_used && <button className="btn-ghost btn-sm text-red-600" onClick={() => { if (confirm('Void this referral credit?')) post(`/api/referrals/${r.id}`, { action: 'void' }, 'Voided') }}>Void</button>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {applyFor && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true">
          <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5">
            <h3 className="mb-1">Apply credit to an invoice</h3>
            <p className="text-xs text-gray-500 mb-3">{applyFor.ref.referrer?.company_name}&apos;s unpaid invoices. A “Referral credit” line is added and VAT recalculated.</p>
            {applyFor.invoices.length === 0 ? <p className="text-sm text-gray-500 mb-3">No unpaid draft or sent invoices. It will go on their next invoice automatically.</p> : (
              <div className="space-y-2 mb-3">
                {applyFor.invoices.map((inv) => (
                  <button key={inv.id} disabled={!!busy} className="w-full flex items-center justify-between border border-gray-200 rounded-lg px-3 py-2 text-sm hover:border-brand-300"
                    onClick={async () => { if (await post(`/api/referrals/${applyFor.ref.id}`, { action: 'apply', invoice_id: inv.id }, 'Credit applied')) setApplyFor(null) }}>
                    <span>{inv.invoice_number ?? 'Invoice'} <span className="text-gray-400">· {inv.status}</span></span>
                    <span className="tabular-nums">{aed(Number(inv.total))}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="flex justify-end"><button className="btn-ghost" onClick={() => setApplyFor(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  )
}
