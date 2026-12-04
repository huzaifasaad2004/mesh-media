'use client'

import { useCallback, useEffect, useState } from 'react'
import { Copy, Facebook, RefreshCw, Trash2, Pause, Play, Plus, CheckCircle2, AlertTriangle } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { formatDate } from '@/lib/utils'

type Source = {
  id: string; provider: 'meta' | 'google'; name: string; webhook_key: string | null; assign_to: string | null
  status: 'active' | 'error' | 'paused'; last_lead_at: string | null; last_synced_at: string | null; last_error: string | null; leads_30d: number
}
type Info = { metaReady: boolean; googleWebhookUrl: string; sources: Source[] }
type Page = { id: string; name: string; picture: string | null; connected: boolean }

/**
 * "Lead sources" — connect Mesh Media's own Facebook/Instagram pages (Lead
 * Ads) and Google Ads lead forms so every form submission lands in the CRM.
 * `pick` = just came back from Facebook's login: show the page picker.
 */
export default function LeadSources({ profiles, pick, onImported }: { profiles: any[]; pick: boolean; onImported: () => void }) {
  const toast = useToast()
  const [info, setInfo] = useState<Info | null>(null)
  const [pages, setPages] = useState<Page[] | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/lead-sources')
    const data = await res.json()
    if (res.ok) setInfo(data)
    else toast.error(data.error ?? 'Could not load lead sources')
  }, [toast])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!pick) return
    fetch('/api/lead-sources/meta/pages').then(async (r) => {
      const d = await r.json()
      if (!r.ok) { toast.error(d.error ?? 'Could not load your pages'); return }
      setPages(d)
      setChosen(d.filter((p: Page) => !p.connected).length === 1 ? d.filter((p: Page) => !p.connected).map((p: Page) => p.id) : [])
    })
  }, [pick, toast])

  const connectPages = async () => {
    setBusy('pages')
    const res = await fetch('/api/lead-sources/meta/pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pageIds: chosen }) })
    const d = await res.json()
    setBusy(null)
    if (!res.ok) { toast.error(d.error ?? 'Could not connect'); return }
    const imported = (d.results ?? []).reduce((s: number, r: any) => s + (r.imported ?? 0), 0)
    const failed = (d.results ?? []).filter((r: any) => r.error)
    if (failed.length) toast.error(`${failed[0].page}: ${failed[0].error}`)
    else toast.success(`Connected — ${imported} lead${imported === 1 ? '' : 's'} imported from the last 30 days`)
    setPages(null)
    window.history.replaceState(null, '', '/crm')
    load(); onImported()
  }

  const addGoogle = async () => {
    const name = prompt('Name this Google Ads source (e.g. “Mesh Media Google Ads”)', 'Mesh Media Google Ads')
    if (name === null) return
    const res = await fetch('/api/lead-sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'google', name }) })
    const d = await res.json()
    if (!res.ok) { toast.error(d.error ?? 'Could not add'); return }
    toast.success('Added — copy the URL and key into your Google Ads lead form')
    load()
  }

  const patch = async (s: Source, body: Record<string, unknown>) => {
    const res = await fetch(`/api/lead-sources/${s.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) toast.error((await res.json()).error ?? 'Could not save')
    load()
  }
  const remove = async (s: Source) => {
    if (!confirm(`Disconnect ${s.name}? Leads already in the CRM stay.`)) return
    await fetch(`/api/lead-sources/${s.id}`, { method: 'DELETE' })
    load()
  }
  const sync = async (s: Source) => {
    setBusy(s.id)
    const res = await fetch(`/api/lead-sources/${s.id}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days: 30 }) })
    const d = await res.json()
    setBusy(null)
    if (!res.ok) { toast.error(d.error ?? 'Import failed'); load(); return }
    toast.success(d.created ? `${d.created} new lead${d.created === 1 ? '' : 's'} imported` : 'Up to date — no new leads')
    load(); onImported()
  }
  const copy = (text: string) => { navigator.clipboard.writeText(text); toast.success('Copied') }

  if (!info) return <p className="text-sm text-taupe-500 py-6 text-center">Loading…</p>

  const box = 'rounded-lg border border-sand-300 bg-white p-4'
  return (
    <div className="space-y-5">
      <p className="text-sm text-taupe-600">
        Connect Mesh Media&apos;s own ad accounts. Every Facebook, Instagram and Google Ads form submission drops straight into the
        first pipeline stage — with the campaign, ad and answers — and the team gets a phone alert.
      </p>

      {pages && (
        <div className={box}>
          <p className="font-semibold text-ink mb-1">Which pages should send leads here?</p>
          <p className="text-xs text-taupe-500 mb-3">Pick only Mesh Media&apos;s own pages — not client pages.</p>
          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {pages.map((p) => (
              <label key={p.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-paper-100 cursor-pointer">
                <input type="checkbox" checked={chosen.includes(p.id)} disabled={p.connected}
                  onChange={(e) => setChosen((c) => e.target.checked ? [...c, p.id] : c.filter((x) => x !== p.id))} />
                {p.picture ? <img src={p.picture} alt="" className="w-7 h-7 rounded-full" /> : <Facebook className="w-5 h-5 text-[#1877F2]" />}
                <span className="text-sm flex-1">{p.name}</span>
                {p.connected && <span className="text-xs text-taupe-500">Connected</span>}
              </label>
            ))}
            {!pages.length && <p className="text-sm text-taupe-500">No pages found on this Facebook account.</p>}
          </div>
          <button className="btn-primary mt-3" disabled={!chosen.length || busy === 'pages'} onClick={connectPages}>
            {busy === 'pages' ? 'Connecting & importing…' : `Connect ${chosen.length || ''} page${chosen.length === 1 ? '' : 's'}`}
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {info.metaReady ? (
          <a className="btn-primary" href="/api/lead-sources/meta/connect"><Facebook className="w-4 h-4" /> Connect Facebook &amp; Instagram</a>
        ) : (
          <span className="text-xs px-3 py-2 rounded-lg" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>
            Facebook connection isn&apos;t switched on yet (Meta app keys missing).
          </span>
        )}
        <button className="btn-secondary" onClick={addGoogle}><Plus className="w-4 h-4" /> Add Google Ads lead form</button>
      </div>

      {info.sources.length === 0 && !pages && (
        <p className="text-sm text-taupe-500 text-center py-4">Nothing connected yet.</p>
      )}

      {info.sources.map((s) => (
        <div key={s.id} className={box}>
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
              style={{ background: s.provider === 'meta' ? '#1877F2' : '#EA4335' }}>
              {s.provider === 'meta' ? <Facebook className="w-4 h-4" /> : 'G'}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="font-semibold text-ink">{s.name}</p>
                {s.status === 'active' && <span className="badge" style={{ color: 'var(--success)', background: 'var(--success-bg)' }}><CheckCircle2 className="w-3 h-3" /> Live</span>}
                {s.status === 'paused' && <span className="badge bg-paper-200 text-umber-700">Paused</span>}
                {s.status === 'error' && <span className="badge" style={{ color: 'var(--danger)', background: 'var(--danger-bg)' }}><AlertTriangle className="w-3 h-3" /> Needs attention</span>}
              </div>
              <p className="text-xs text-taupe-500 mt-0.5">
                {s.provider === 'meta' ? 'Facebook & Instagram Lead Ads' : 'Google Ads lead form'} · {s.leads_30d} lead{s.leads_30d === 1 ? '' : 's'} in 30 days
                {s.last_lead_at ? ` · last ${formatDate(s.last_lead_at)}` : ''}
              </p>
              {s.last_error && <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>{s.last_error}</p>}
            </div>
            <div className="flex items-center gap-1">
              {s.provider === 'meta' && (
                <button className="btn-secondary !px-2.5" title="Import the last 30 days" disabled={busy === s.id} onClick={() => sync(s)}>
                  <RefreshCw className={`w-4 h-4 ${busy === s.id ? 'animate-spin' : ''}`} />
                </button>
              )}
              <button className="btn-secondary !px-2.5" title={s.status === 'paused' ? 'Resume' : 'Pause'} onClick={() => patch(s, { status: s.status === 'paused' ? 'active' : 'paused' })}>
                {s.status === 'paused' ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              </button>
              <button className="btn-secondary !px-2.5" title="Disconnect" onClick={() => remove(s)}><Trash2 className="w-4 h-4" /></button>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-2">
            <span className="text-xs text-taupe-600">New leads go to</span>
            <select className="border border-sand-300 rounded-lg px-2 py-1 text-xs bg-white" value={s.assign_to ?? ''} onChange={(e) => patch(s, { assign_to: e.target.value })}>
              <option value="">Nobody (owners &amp; managers are alerted)</option>
              {profiles.map((p: any) => <option key={p.id} value={p.id}>{p.full_name ?? p.email}</option>)}
            </select>
          </div>

          {s.provider === 'google' && s.webhook_key && (
            <div className="mt-3 rounded-lg bg-paper-100 p-3 space-y-2 text-xs">
              <p className="text-taupe-600">In Google Ads → your lead form → <b>Export leads from Google Ads → Other data integration options → Webhook</b>, paste:</p>
              {[['Webhook URL', info.googleWebhookUrl], ['Key', s.webhook_key]].map(([k, v]) => (
                <div key={k} className="flex items-center gap-2">
                  <span className="w-20 text-taupe-500">{k}</span>
                  <code className="flex-1 truncate bg-white border border-sand-300 rounded px-2 py-1">{v}</code>
                  <button className="text-taupe-500 hover:text-ink" onClick={() => copy(v)}><Copy className="w-3.5 h-3.5" /></button>
                </div>
              ))}
              <p className="text-taupe-500">Then press <b>Send test data</b> — a “[Test]” lead should appear in the CRM.</p>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
