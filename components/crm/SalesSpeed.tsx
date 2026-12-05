'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Phone, Mail, MessageCircle, Timer, ThumbsUp, ThumbsDown, Ban, FileText, Loader2, ChevronDown, Check, Gauge } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { formatCurrency, cn } from '@/lib/utils'
import {
  fillTemplate, normalizePhone, pickTemplate, preferredLanguage, telHref, waLink,
  FALLBACK_TEMPLATE, QUALITY_LABEL, QUALITY_REASONS, type LeadQuality, type WaTemplate,
} from '@/lib/salesContact'

/* ───────────── shared data (fetched once per page) ───────────── */

let templatesCache: Promise<WaTemplate[]> | null = null
export function loadTemplates(force = false) {
  if (!templatesCache || force) {
    templatesCache = fetch('/api/sales/whatsapp-templates').then((r) => (r.ok ? r.json() : [])).then((d) => (Array.isArray(d) ? d : [])).catch(() => [])
  }
  return templatesCache
}

/** Ticks every second while mounted — for "⏱ 07:32 since lead arrived". */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

/** An inbound (ad / form) lead nobody has contacted yet, from the last day.
 *  (`=== null`: before the sales-speed migration the column is missing → no timer.) */
export const isWaiting = (l: any) =>
  l && l.status === 'open' && !l.created_by && l.first_contacted_at === null && Date.now() - Date.parse(l.created_at) < 86400_000

export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return h ? `${h} h ${String(m).padStart(2, '0')} m` : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}
export const minutesLabel = (m: number | null) =>
  m === null ? '—' : m < 1 ? '< 1 min' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`

/** "⏱ 07:32 since lead arrived" — turns red after 5 min. Ticks by itself, so
 *  the page around it doesn't re-render every second. */
export function SpeedTimer({ lead, compact }: { lead: any; compact?: boolean }) {
  if (!isWaiting(lead)) return null
  return <LiveTimer since={lead.created_at} compact={compact} />
}

function LiveTimer({ since, compact }: { since: string; compact?: boolean }) {
  const now = useNow()
  const ms = now - Date.parse(since)
  const late = ms >= 5 * 60000
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums', !late && 'bg-paper-200 text-umber-700')}
      style={late ? { color: 'var(--danger)', background: 'var(--danger-bg)' } : undefined}
      title="Time since the lead arrived — call or WhatsApp to stop the clock">
      <Timer className="w-3 h-3" /> {elapsed(ms)}{compact ? '' : ' since lead arrived'}
    </span>
  )
}

const QUALITY_STYLE: Record<LeadQuality, { color: string; background: string }> = {
  good: { color: 'var(--success)', background: 'var(--success-bg)' },
  bad: { color: 'var(--warning)', background: 'var(--warning-bg)' },
  spam: { color: 'var(--danger)', background: 'var(--danger-bg)' },
}
export function QualityBadge({ quality, reason }: { quality?: string | null; reason?: string | null }) {
  if (quality !== 'good' && quality !== 'bad' && quality !== 'spam') return null
  return <span className="badge" style={QUALITY_STYLE[quality]} title={reason ?? undefined}>{QUALITY_LABEL[quality]}</span>
}

/* ───────────── one-tap contact ───────────── */

async function logContact(leadId: string, channel: 'call' | 'whatsapp' | 'email', template?: string) {
  const res = await fetch(`/api/leads/${leadId}/contact`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, via: 'web', ...(template ? { template } : {}) }),
  })
  return res.ok ? res.json() : null
}

/** Call / WhatsApp / Email. Each tap opens the app AND logs the contact on the
 *  lead (stops the speed-to-lead clock). WhatsApp offers the saved templates. */
export function ContactButtons({ lead, myName, onLogged, size = 'md' }: { lead: any; myName?: string | null; onLogged?: (r: any) => void; size?: 'sm' | 'md' }) {
  const [templates, setTemplates] = useState<WaTemplate[] | null>(null)
  const [menu, setMenu] = useState(false)
  const phone = normalizePhone(lead.phone)
  const vars = { contact_name: lead.contact_name, company_name: lead.company_name, campaign: lead.ad_details?.campaign_name, ad: lead.ad_details?.ad_name, my_name: myName }
  useEffect(() => { loadTemplates().then(setTemplates) }, [])
  const list = templates?.length ? templates : [FALLBACK_TEMPLATE]
  const lang = preferredLanguage(vars)
  const ordered = [...list].sort((a, b) => Number(b.language === lang) - Number(a.language === lang) || a.position - b.position)

  const after = (r: any) => { if (r) onLogged?.(r) }
  const openWa = (t: WaTemplate | null) => {
    setMenu(false)
    const url = waLink(lead.phone, t ? fillTemplate(t.body, vars) : null)
    if (!url) return
    window.open(url, '_blank', 'noopener') // open first — popup blockers allow it only inside the click
    logContact(lead.id, 'whatsapp', t?.name).then(after)
  }
  const call = () => { logContact(lead.id, 'call').then(after) }
  const mail = () => { logContact(lead.id, 'email').then(after) }

  const btn = size === 'sm'
    ? 'inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium'
    : 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium'
  const icon = size === 'sm' ? 'w-3 h-3' : 'w-4 h-4'
  return (
    <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
      {lead.phone ? (
        <a href={telHref(lead.phone)} onClick={call} className={cn(btn, 'border border-sand-300 text-umber-800 bg-white hover:bg-paper-100')}>
          <Phone className={icon} /> Call
        </a>
      ) : null}
      {phone ? (
        <div className="relative inline-flex">
          <button onClick={() => openWa(pickTemplate(list, vars))}
            className={cn(btn, 'rounded-r-none text-white')} style={{ background: '#1F8F4E' }} title="Opens WhatsApp with your greeting ready">
            <MessageCircle className={icon} /> WhatsApp
          </button>
          <button onClick={() => setMenu((m) => !m)} aria-label="Choose a WhatsApp template"
            className={cn(size === 'sm' ? 'px-1' : 'px-1.5', 'rounded-r-md text-white border-l border-white/30')} style={{ background: '#1F8F4E' }}>
            <ChevronDown className={icon} />
          </button>
          {menu && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenu(false)} />
              <div className="absolute left-0 top-full mt-1 z-40 w-72 max-w-[85vw] bg-white border border-sand-300 rounded-xl shadow-lg py-1">
                {ordered.map((t) => (
                  <button key={t.id} onClick={() => openWa(t)} className="w-full text-left px-3 py-2 hover:bg-paper-100">
                    <p className="text-sm font-medium text-ink flex items-center gap-2">
                      {t.name} <span className="badge bg-paper-200 text-umber-700 uppercase">{t.language}</span>
                    </p>
                    <p className="text-xs text-taupe-500 line-clamp-2" dir={t.language === 'ar' ? 'rtl' : undefined}>{fillTemplate(t.body, vars)}</p>
                  </button>
                ))}
                <button onClick={() => openWa(null)} className="w-full text-left px-3 py-2 text-sm text-taupe-600 hover:bg-paper-100">Open chat without a message</button>
              </div>
            </>
          )}
        </div>
      ) : null}
      {lead.email ? (
        <a href={`mailto:${lead.email}`} onClick={mail} className={cn(btn, 'border border-sand-300 text-umber-800 bg-white hover:bg-paper-100')}>
          <Mail className={icon} /> Email
        </a>
      ) : null}
    </div>
  )
}

/* ───────────── lead quality ───────────── */

export function QualityPicker({ lead, onSaved }: { lead: any; onSaved: (lead: any) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<LeadQuality | null>(lead.quality ?? null)
  const [reason, setReason] = useState<string>(lead.quality_reason ?? '')

  const save = async (q: LeadQuality | null, r: string) => {
    setBusy(true)
    const res = await fetch(`/api/leads/${lead.id}/quality`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quality: q, reason: r }) })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(data.error ?? 'Could not save'); return }
    toast.success(q ? `Marked ${QUALITY_LABEL[q]}${q === 'spam' && lead.status === 'open' ? ' — closed as lost' : ''}` : 'Quality cleared')
    onSaved(data)
  }
  const choose = (q: LeadQuality) => {
    if (pick === q) { setPick(null); setReason(''); save(null, ''); return }
    setPick(q); setReason('')
    save(q, '')
  }
  const icons = { good: ThumbsUp, bad: ThumbsDown, spam: Ban }
  return (
    <div className="rounded-lg border border-sand-300 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-taupe-600 mr-1">Lead quality</span>
        {(['good', 'bad', 'spam'] as LeadQuality[]).map((q) => {
          const Icon = icons[q]
          const on = pick === q
          return (
            <button key={q} disabled={busy} onClick={() => choose(q)}
              className={cn('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors', !on && 'border-sand-300 text-umber-700 bg-white hover:bg-paper-100')}
              style={on ? { ...QUALITY_STYLE[q], borderColor: 'transparent' } : undefined}>
              <Icon className="w-3.5 h-3.5" /> {QUALITY_LABEL[q]}
            </button>
          )
        })}
        {busy && <Loader2 className="w-4 h-4 animate-spin text-taupe-500" />}
      </div>
      {pick && (
        <div className="flex flex-wrap gap-1.5 mt-2.5">
          {QUALITY_REASONS[pick].map((r) => (
            <button key={r} disabled={busy} onClick={() => { const next = reason === r ? '' : r; setReason(next); save(pick, next) }}
              className={cn('px-2.5 py-1 rounded-full text-xs border', reason === r ? 'bg-brand-600 text-paper-100 border-transparent' : 'border-sand-300 text-umber-700 bg-white hover:bg-paper-100')}>
              {r}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/* ───────────── proposal from a lead ───────────── */

type Preset = { id: string; name: string; description: string | null; unit_price: number; quantity: number; unit: string }

export function ProposalModal({ lead, open, onClose, onCreated }: { lead: any; open: boolean; onClose: () => void; onCreated?: () => void }) {
  const toast = useToast()
  const router = useRouter()
  const [presets, setPresets] = useState<Preset[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [qty, setQty] = useState<Record<string, string>>({})
  const [custom, setCustom] = useState({ description: '', unit_price: '' })
  const [vat, setVat] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    try { setVat(Number(JSON.parse(localStorage.getItem('mesh_company_settings') ?? '{}').vat_rate) > 0) } catch { /* default off */ }
    fetch('/api/sales/presets').then(async (r) => {
      const d = await r.json().catch(() => [])
      if (!r.ok) { setError(d.error ?? 'Could not load the price list'); setPresets([]); return }
      setPresets(d)
    })
  }, [open])

  const lines = useMemo(() => {
    const out = chosen.map((id) => presets?.find((p) => p.id === id)).filter(Boolean).map((p) => {
      const q = Number(qty[p!.id]) > 0 ? Number(qty[p!.id]) : Number(p!.quantity) || 1
      return { label: p!.description || p!.name, amount: q * Number(p!.unit_price) }
    })
    if (custom.description.trim()) out.push({ label: custom.description.trim(), amount: Number(custom.unit_price) || 0 })
    return out
  }, [chosen, presets, qty, custom])
  const subtotal = lines.reduce((s, l) => s + l.amount, 0)
  const total = subtotal * (vat ? 1.05 : 1)

  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
  const create = async () => {
    setSaving(true)
    const quantities = Object.fromEntries(Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]))
    const res = await fetch(`/api/leads/${lead.id}/proposal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preset_ids: chosen, quantities, tax_rate: vat ? 5 : 0,
        items: custom.description.trim() ? [{ description: custom.description, quantity: 1, unit_price: Number(custom.unit_price) || 0 }] : [],
      }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(data.error ?? 'Could not create the proposal'); return }
    toast.success(`Draft ${data.quoteNumber} created${data.stage ? ` · moved to ${data.stage}` : ''}`)
    onCreated?.()
    router.push(`/finance/quotations?edit=${data.quotationId}`)
  }

  return (
    <Modal isOpen={open} onClose={onClose} title={`Proposal for ${lead.company_name}`} size="lg">
      <div className="space-y-4">
        <p className="text-sm text-taupe-600">Pick packages from the price list. A draft quotation opens for you to adjust before sending.</p>
        {error && <p className="text-sm" style={{ color: 'var(--danger)' }}>{error}</p>}
        {!presets ? (
          <div className="space-y-2 animate-pulse">{[1, 2, 3].map((i) => <div key={i} className="h-14 rounded-lg bg-paper-100" />)}</div>
        ) : presets.length === 0 ? (
          <div className="rounded-lg border border-dashed border-sand-300 p-5 text-center text-sm text-taupe-600">
            No packages in the price list yet. Add them in <a href="/settings/sales" className="text-brand-600 underline">Settings → Sales</a>, or type a line below.
          </div>
        ) : (
          <div className="divide-y divide-paper-200 border border-sand-300 rounded-xl overflow-hidden">
            {presets.map((p) => {
              const on = chosen.includes(p.id)
              return (
                <div key={p.id} className={cn('flex items-center gap-3 px-4 py-3', on ? 'bg-paper-50' : 'bg-white')}>
                  <button onClick={() => toggle(p.id)} aria-pressed={on}
                    className={cn('w-5 h-5 rounded border flex items-center justify-center flex-shrink-0', on ? 'bg-brand-600 border-transparent text-paper-100' : 'border-sand-300 bg-white')}>
                    {on && <Check className="w-3.5 h-3.5" />}
                  </button>
                  <button onClick={() => toggle(p.id)} className="flex-1 min-w-0 text-left">
                    <p className="text-sm font-medium text-ink truncate">{p.name}</p>
                    {p.description && <p className="text-xs text-taupe-500 truncate">{p.description}</p>}
                  </button>
                  {on && (
                    <input className="input !w-16 !py-1 text-right" inputMode="decimal" aria-label="Quantity"
                      value={qty[p.id] ?? String(p.quantity ?? 1)} onChange={(e) => setQty((q) => ({ ...q, [p.id]: e.target.value }))} />
                  )}
                  <span className="text-sm font-semibold tabular-nums text-umber-800 w-32 text-right">{formatCurrency(Number(p.unit_price))}<span className="text-xs font-normal text-taupe-500">/{p.unit}</span></span>
                </div>
              )
            })}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px] gap-2">
          <input className="input" placeholder="Custom line (optional) — e.g. Launch shoot, 1 day" value={custom.description} onChange={(e) => setCustom((c) => ({ ...c, description: e.target.value }))} />
          <input className="input text-right" inputMode="decimal" placeholder="AED" value={custom.unit_price} onChange={(e) => setCustom((c) => ({ ...c, unit_price: e.target.value }))} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-sand-300">
          <label className="flex items-center gap-2 text-sm text-umber-700">
            <input type="checkbox" checked={vat} onChange={(e) => setVat(e.target.checked)} className="accent-[#6E1318]" /> Add 5% VAT
          </label>
          <p className="text-sm text-taupe-600">Total <span className="text-2xl text-ink tabular-nums ml-1" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>{formatCurrency(total)}</span></p>
        </div>
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={saving || !lines.length} onClick={create}>
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />} Create draft & open
          </button>
        </div>
      </div>
    </Modal>
  )
}

/* ───────────── speed & quality panel (CRM header) ───────────── */

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }

/** Average first-response time per person + lead quality per campaign, from
 *  the leads already loaded on the CRM page (last 30 days, ad / form leads). */
export function SpeedAndQualityPanel({ leads }: { leads: any[] }) {
  const since = useRef(new Date(Date.now() - 30 * 86400_000).toISOString()).current
  const inbound = useMemo(() => leads.filter((l) => !l.created_by && l.created_at >= since), [leads, since])
  const waiting = leads.filter(isWaiting)

  const people = useMemo(() => {
    const g = new Map<string, { name: string; mins: number[]; total: number }>()
    for (const l of inbound) {
      const k = l.assigned_to ?? 'none'
      if (!g.has(k)) g.set(k, { name: l.assignee?.full_name ?? 'Unassigned', mins: [], total: 0 })
      const x = g.get(k)!
      x.total++
      if (l.first_contacted_at) x.mins.push(Math.max(0, (Date.parse(l.first_contacted_at) - Date.parse(l.created_at)) / 60000))
    }
    return Array.from(g.values()).map((x) => ({
      name: x.name, total: x.total, contacted: x.mins.length,
      avg: x.mins.length ? x.mins.reduce((s, m) => s + m, 0) / x.mins.length : null,
      fast: x.mins.filter((m) => m <= 5).length,
    })).sort((a, b) => (a.avg ?? 1e9) - (b.avg ?? 1e9))
  }, [inbound])
  const allMins = inbound.filter((l) => l.first_contacted_at).map((l) => (Date.parse(l.first_contacted_at) - Date.parse(l.created_at)) / 60000)
  const avgAll = allMins.length ? allMins.reduce((s, m) => s + Math.max(0, m), 0) / allMins.length : null

  const campaigns = useMemo(() => {
    const g = new Map<string, { n: number; good: number; bad: number; spam: number }>()
    for (const l of inbound) {
      const k = l.ad_details?.campaign_name || (l.source === 'google_ads' ? 'Google Ads' : l.ad_details ? 'Unknown campaign' : null)
      if (!k) continue
      const x = g.get(k) ?? { n: 0, good: 0, bad: 0, spam: 0 }
      x.n++
      if (l.quality === 'good' || l.quality === 'bad' || l.quality === 'spam') x[l.quality as LeadQuality]++
      g.set(k, x)
    }
    return Array.from(g.entries()).map(([name, x]) => ({ name, ...x, rated: x.good + x.bad + x.spam }))
      .sort((a, b) => b.n - a.n).slice(0, 6)
  }, [inbound])

  return (
    <div className="grid gap-4 lg:grid-cols-2 mb-4">
      <section className="card p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="section-title !mb-1 flex items-center gap-1.5"><Gauge className="w-3.5 h-3.5" /> Speed to lead · 30 days</p>
            <p className="text-4xl text-ink tabular-nums leading-none" style={DISPLAY}>{minutesLabel(avgAll)}</p>
            <p className="text-xs text-taupe-500 mt-1">average first response to ad leads · {allMins.filter((m) => m <= 5).length} of {inbound.length} within 5 min</p>
          </div>
          {waiting.length > 0 && (
            <span className="badge normal-case" style={{ color: 'var(--danger)', background: 'var(--danger-bg)' }}>{waiting.length} waiting now</span>
          )}
        </div>
        {waiting.length > 0 && (
          <div className="mt-3 space-y-1.5">
            {waiting.slice(0, 3).map((l) => (
              <a key={l.id} href={`/crm?lead=${l.id}`} className="flex items-center justify-between gap-2 text-sm rounded-lg px-2 py-1.5 hover:bg-paper-100">
                <span className="truncate text-ink">{l.contact_name || l.company_name}</span>
                <SpeedTimer lead={l} compact />
              </a>
            ))}
          </div>
        )}
        <div className="mt-4 divide-y divide-paper-200">
          {people.length === 0 ? (
            <p className="text-sm text-taupe-500 py-2">No ad leads in the last 30 days yet.</p>
          ) : people.map((p) => (
            <div key={p.name} className="flex items-center gap-3 py-2 text-sm">
              <span className="flex-1 truncate text-umber-800">{p.name}</span>
              <span className="text-xs text-taupe-500 tabular-nums">{p.contacted}/{p.total} reached · {p.fast} in 5 min</span>
              <span className="w-16 text-right font-semibold tabular-nums" style={p.avg !== null && p.avg > 15 ? { color: 'var(--danger)' } : undefined}>{minutesLabel(p.avg)}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="card p-5">
        <p className="section-title !mb-1">Lead quality by campaign · 30 days</p>
        <p className="text-xs text-taupe-500">Tag leads Good / Bad / Spam — the Ads page turns this into cost per good lead.</p>
        <div className="mt-3 space-y-3">
          {campaigns.length === 0 ? (
            <p className="text-sm text-taupe-500">No ad leads in the last 30 days yet.</p>
          ) : campaigns.map((c) => (
            <div key={c.name}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate text-umber-800">{c.name}</span>
                <span className="text-xs text-taupe-500 tabular-nums whitespace-nowrap">
                  {c.rated ? `${Math.round((c.good / c.rated) * 100)}% good` : 'not tagged'} · {c.n} lead{c.n === 1 ? '' : 's'}
                </span>
              </div>
              <div className="mt-1 flex h-2 rounded-full overflow-hidden bg-paper-100">
                <div style={{ width: `${(c.good / c.n) * 100}%`, background: 'var(--success)' }} />
                <div style={{ width: `${(c.bad / c.n) * 100}%`, background: 'var(--warning)' }} />
                <div style={{ width: `${(c.spam / c.n) * 100}%`, background: 'var(--danger)' }} />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
