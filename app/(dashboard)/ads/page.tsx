'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, ChevronDown, ExternalLink, Megaphone, Play, Plug, RefreshCw, Trash2, Users2, Flame, X } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import Modal from '@/components/ui/Modal'
import { cn } from '@/lib/utils'
import { QualityBadge } from '@/components/crm/SalesSpeed'

/* ───────────── types (mirror lib/adsHub.ts buildAdsOverview) ───────────── */

type Metrics = { spend: number; leads: number; impressions: number; clicks: number; link_clicks: number; cpl: number | null; ctr: number; cpc: number | null }
type Creative = {
  ad_id: string; status: string | null; title: string | null; body: string | null; call_to_action: string | null
  image_url: string | null; thumbnail_url: string | null; video_id: string | null; video_url: string | null
  link_url: string | null; permalink_url: string | null; adset_name: string | null
}
/** Good / Bad / Spam tags from the CRM (sales-speed). Optional so an older API response still renders. */
type QualityFields = { quality?: { good: number; bad: number; spam: number; rated: number }; good_rate?: number | null; cost_per_good?: number | null }
/** "Refresh the creative" warning from the daily sync (lib/adFatigue.ts). */
type Fatigue = {
  id: string; ad_account_id: string; level: 'ad' | 'adset'; object_id: string; object_name: string | null
  campaign_name: string | null; adset_name: string | null; detected_on: string; reasons: string[]
  metrics: Record<string, number | string | null>; summary: string
}
type Ad = Metrics & QualityFields & { id: string; name: string; crm_leads: number; crm_cpl: number | null; creative: Creative | null; fatigue?: Fatigue | null }
type Campaign = Metrics & QualityFields & { id: string; name: string; crm_leads: number; crm_cpl: number | null; ads: Ad[] }
type Account = {
  id: string; external_id: string; name: string; currency: string; business_name: string | null; token_expires_at: string | null
  status: string; auto_expense: boolean; expense_from: string; last_synced_at: string | null; last_error: string | null
}
type Overview = {
  period: string; metaReady: boolean
  can: { connect: boolean; sync: boolean; expenseSettings: boolean; leads: boolean }
  range: { from: string; to: string; days: number }
  fx: { currency: string; rate: number; source: string; date: string }[]
  accounts: Account[]
  totals: Metrics & QualityFields & { crm_leads: number; crm_cpl: number | null }
  fatigue?: Fatigue[]
  changes: Record<'spend' | 'leads' | 'cpl' | 'impressions' | 'clicks' | 'ctr', number | null>
  daily: (Metrics & { date: string })[]
  campaigns: Campaign[]
  crm: {
    total: number; from_ads: number; won: number; by_campaign: { name: string; count: number; good?: number; bad?: number; spam?: number }[]
    recent: { id: string; name: string; company: string; source: string; status: string; created_at: string; campaign_name: string | null; ad_name: string | null; quality?: string | null }[]
  }
}
type PickAccount = { id: string; name: string; currency: string; business: string | null; active: boolean; connected: boolean }

/* ───────────── formatting ───────────── */

const aed = (n: number | null | undefined) => n === null || n === undefined ? '—'
  : `AED ${Number(n).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const aedShort = (n: number) => Math.abs(n) >= 100_000 ? `AED ${(n / 1000).toFixed(1)}k` : aed(n)
const count = (n: number) => Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : Math.round(n).toLocaleString('en-AE')
const pct = (n: number) => `${n.toFixed(2)}%`
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const ago = (iso: string | null) => {
  if (!iso) return 'never'
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}
const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
const goodLine = (q: QualityFields) => !q.quality?.rated ? null
  : `${q.quality.good} of ${q.quality.rated} rated good (${q.good_rate ?? 0}%)`
const WARN = { background: 'var(--warning-bg)', color: 'var(--warning)' }
const REASON_LABEL: Record<string, string> = { cpl_rising: 'Cost per lead rising', frequency_high: 'Seen too often', ctr_falling: 'CTR falling' }

const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'custom', label: 'Custom' },
]

/* ───────────── page ───────────── */

export default function AdsPage() {
  const toast = useToast()
  const [period, setPeriod] = useState('30d')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [account, setAccount] = useState('')
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [picking, setPicking] = useState(false)

  const load = useCallback(async () => {
    if (period === 'custom' && (!from || !to)) return
    setLoading(true)
    const qs = new URLSearchParams({ period })
    if (period === 'custom') { qs.set('from', from); qs.set('to', to) }
    if (account) qs.set('account', account)
    const res = await fetch(`/api/ads?${qs}`)
    const body = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok) { setError(res.status === 403 ? 'The Ads hub is for managers and people with finance access.' : body.error ?? 'Could not load ads'); return }
    setError(null)
    setData(body)
  }, [period, from, to, account])

  useEffect(() => { load() }, [load])

  // Back from Facebook's login (/ads?adsConnect=…).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('adsConnect')
    if (!q) return
    if (q === 'pick') setPicking(true)
    if (q === 'failed') toast.error('Facebook connection failed — please try again.')
    if (q === 'cancelled') toast.error('Facebook connection was cancelled.')
    if (q === 'not-configured') toast.error('The Meta app isn’t set up on the server yet.')
    window.history.replaceState(null, '', '/ads')
  }, [toast])

  const syncNow = async () => {
    setSyncing(true)
    const res = await fetch('/api/ads/sync', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })
    const body = await res.json().catch(() => ({}))
    setSyncing(false)
    if (!res.ok) { toast.error(body.error ?? 'Sync failed'); return }
    const failed = (body.results ?? []).filter((r: any) => r.error)
    if (failed.length) toast.error(`${failed[0].account}: ${failed[0].error}`)
    else toast.success('Up to date')
    load()
  }

  const hasAccounts = !!data?.accounts.length
  const t = data?.totals

  return (
    <div className="p-4 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex-1 min-w-[220px]">
          <p className="section-title !mb-1">Mesh Media · Facebook & Instagram</p>
          <h1 className="text-4xl text-ink" style={DISPLAY}>Ads</h1>
          <p className="text-sm text-taupe-500 mt-1">What we spend on our own ads, what it brings in, and the ads themselves.</p>
        </div>
        {hasAccounts && data?.can.sync && (
          <button className="btn-secondary" onClick={syncNow} disabled={syncing}>
            <RefreshCw className={cn('w-4 h-4', syncing && 'animate-spin')} /> {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        )}
      </div>

      {hasAccounts && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 bg-white border border-sand-300 rounded-xl p-1">
            {PERIODS.map((p) => (
              <button key={p.value} onClick={() => setPeriod(p.value)}
                className={cn('px-3 py-1.5 rounded-lg text-sm transition-colors', period === p.value ? 'bg-brand-600 text-paper-100' : 'text-umber-700 hover:bg-paper-100')}>
                {p.label}
              </button>
            ))}
          </div>
          {period === 'custom' && (
            <div className="flex items-center gap-1 text-sm">
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input !w-auto" aria-label="From" />
              <span className="text-taupe-500">to</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input !w-auto" aria-label="To" />
            </div>
          )}
          {data!.accounts.length > 1 && (
            <select value={account} onChange={(e) => setAccount(e.target.value)} className="input !w-auto">
              <option value="">All ad accounts</option>
              {data!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
        </div>
      )}

      {error ? (
        <div className="card p-8 text-center text-taupe-600">{error}</div>
      ) : loading && !data ? (
        <div className="space-y-4 animate-pulse">
          <div className="h-56 rounded-2xl bg-paper-200" />
          <div className="h-40 rounded-xl bg-paper-100" />
        </div>
      ) : data && !hasAccounts ? (
        <ConnectCard metaReady={data.metaReady} canConnect={data.can.connect} />
      ) : data && t ? (
        <div className={cn('space-y-6 transition-opacity', loading && 'opacity-60')}>
          {data.accounts.some((a) => a.status === 'error') && (
            <div className="card p-4 flex gap-3 items-start border-amber-300 bg-amber-50">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-sm text-umber-800">
                {data.accounts.filter((a) => a.status === 'error').map((a) => <p key={a.id}><b>{a.name}:</b> {a.last_error ?? 'Sync failed'}</p>)}
                <p className="text-taupe-600 mt-1">If the Facebook sign-in expired, use “Reconnect” at the bottom of the page.</p>
              </div>
            </div>
          )}

          <HeroCard data={data} />
          {!!data.fatigue?.length && <FatigueCard data={data} onChanged={load} />}
          <DailyChart days={data.daily} />

          {/* Campaigns → ads */}
          <section>
            <div className="flex items-baseline justify-between mb-3">
              <h2 className="text-2xl text-ink" style={DISPLAY}>Campaigns & ads</h2>
              <span className="text-xs text-taupe-500">{data.campaigns.length} campaign{data.campaigns.length === 1 ? '' : 's'} with spend</span>
            </div>
            {data.campaigns.length ? (
              <div className="space-y-4">
                {data.campaigns.map((c, i) => <CampaignCard key={c.id} c={c} defaultOpen={i < 2} />)}
              </div>
            ) : (
              <div className="card p-10 text-center">
                <Megaphone className="w-6 h-6 text-taupe-500 mx-auto mb-2" />
                <p className="text-ink" style={DISPLAY}><span className="text-xl">No ad spend in this period</span></p>
                <p className="text-sm text-taupe-500 mt-1">Pick a longer period, or press “Sync now” if ads just started.</p>
              </div>
            )}
          </section>

          <LeadsCard data={data} />
          <AccountsCard data={data} onChanged={load} />
        </div>
      ) : null}

      <Modal isOpen={picking} onClose={() => setPicking(false)} title="Choose ad accounts" size="lg">
        <AccountPicker onDone={() => { setPicking(false); load() }} />
      </Modal>
    </div>
  )
}

/* ───────────── pieces ───────────── */

function Change({ value, cost, light }: { value: number | null | undefined; cost?: boolean; light?: boolean }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const good = cost ? value <= 0 : value >= 0
  const Icon = value >= 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums',
      light ? 'bg-white/15 text-[#FBF3E8]' : good ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700')}>
      <Icon className="w-3 h-3" />{Math.abs(value).toFixed(1)}%
    </span>
  )
}

function HeroCard({ data }: { data: Overview }) {
  const t = data.totals
  const c = data.changes
  const figure = (label: string, value: string, change?: number | null, cost?: boolean, sub?: string | null) => (
    <div className="min-w-0">
      <p className="text-[11px] uppercase tracking-widest text-[#FBF3E8]/70">{label}</p>
      <p className="text-3xl leading-tight tabular-nums text-[#FBF3E8] truncate" style={DISPLAY}>{value}</p>
      {sub && <p className="text-[11px] leading-snug text-[#FBF3E8]/75 tabular-nums mb-1">{sub}</p>}
      {change !== undefined && <Change value={change} cost={cost} light />}
    </div>
  )
  const rated = t.quality?.rated ?? 0
  return (
    <div className="relative overflow-hidden rounded-2xl p-6 lg:p-8 text-[#FBF3E8] shadow-lg"
      style={{ background: 'linear-gradient(135deg, #5A0F15 0%, #7A1820 55%, #3B1C14 100%)' }}>
      <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 90% 0%, rgba(255,255,255,0.16), transparent 55%)' }} />
      <div className="relative grid gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-end">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-[#FBF3E8]/70">
            Spent · {dayLabel(data.range.from)}{data.range.from !== data.range.to ? ` – ${dayLabel(data.range.to)}` : ''}
          </p>
          <p className="mt-1 text-6xl lg:text-7xl leading-none tabular-nums" style={DISPLAY}>{aedShort(t.spend)}</p>
          <div className="mt-2 flex items-center gap-2 text-sm text-[#FBF3E8]/75">
            <Change value={c.spend} light /> <span>vs the {data.range.days} day{data.range.days === 1 ? '' : 's'} before</span>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4">
          {figure('Leads', count(t.leads), c.leads)}
          {figure('Cost / lead', aed(t.cpl), c.cpl, true, t.cost_per_good != null ? `${aed(t.cost_per_good)} per good lead` : null)}
          {figure('In CRM', count(t.crm_leads), undefined, false, rated ? `${t.good_rate ?? 0}% good · ${rated} rated` : t.crm_leads ? 'none rated yet' : null)}
        </div>
      </div>
      <div className="relative mt-6 pt-5 border-t border-white/20 grid grid-cols-3 gap-4">
        {figure('Impressions', count(t.impressions), c.impressions)}
        {figure('Clicks', count(t.clicks), c.clicks)}
        {figure('CTR', pct(t.ctr), c.ctr)}
      </div>
      {data.fx.length > 0 && (
        <p className="relative mt-4 text-[11px] text-[#FBF3E8]/60">
          {data.fx.map((f) => `1 ${f.currency} = ${f.rate.toFixed(4)} AED (${f.source}, ${f.date})`).join(' · ')}
        </p>
      )}
    </div>
  )
}

/** Ads (or ad sets) whose creative is wearing out — from the daily sync. */
function FatigueCard({ data, onChanged }: { data: Overview; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const ads = useMemo(() => new Map(data.campaigns.flatMap((c) => c.ads.map((a) => [a.id, a] as const))), [data.campaigns])
  const list = data.fatigue ?? []
  const dismiss = async (f: Fatigue) => {
    setBusy(f.id)
    const res = await fetch(`/api/ads/fatigue/${f.id}`, { method: 'DELETE' })
    setBusy(null)
    if (!res.ok) { toast.error((await res.json().catch(() => ({}))).error ?? 'Could not dismiss'); return }
    toast.success('Dismissed — it comes back only if the ad tires again')
    onChanged()
  }
  return (
    <section className="card p-5 lg:p-6" style={{ borderColor: 'var(--warning)' }}>
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={WARN}><Flame className="w-5 h-5" /></div>
        <div className="flex-1 min-w-0">
          <h2 className="text-2xl text-ink" style={DISPLAY}>Needs a fresh creative</h2>
          <p className="text-sm text-taupe-500">These ads are getting expensive or people have seen them too often. A new image, video or hook usually brings the cost per lead back down.</p>
        </div>
      </div>
      <div className="mt-4 divide-y divide-paper-200">
        {list.map((f) => {
          const ad = f.level === 'ad' ? ads.get(f.object_id) : undefined
          const pic = ad?.creative?.thumbnail_url || ad?.creative?.image_url
          return (
            <div key={f.id} className="py-3 flex gap-3 items-start">
              <div className="w-14 h-14 rounded-lg overflow-hidden bg-paper-100 shrink-0 flex items-center justify-center">
                {pic ? <img src={pic} alt="" className="w-full h-full object-cover" loading="lazy" /> : <Megaphone className="w-5 h-5 text-taupe-500" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-ink truncate">{f.level === 'adset' ? 'Ad set · ' : ''}{f.object_name ?? 'Unnamed ad'}</p>
                <p className="text-xs text-taupe-500 truncate">{[f.campaign_name, f.level === 'ad' ? f.adset_name : null].filter(Boolean).join(' · ')}</p>
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {f.reasons.map((r) => <span key={r} className="badge normal-case" style={WARN}>{REASON_LABEL[r] ?? r}</span>)}
                </div>
                <p className="text-sm text-umber-700 mt-1.5 leading-snug">{f.summary}</p>
              </div>
              {data.can.sync && (
                <button onClick={() => dismiss(f)} disabled={busy === f.id} className="btn-ghost btn-sm shrink-0" title="Dismiss (e.g. already replaced)" aria-label="Dismiss warning">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function DailyChart({ days }: { days: Overview['daily'] }) {
  const [hover, setHover] = useState<number | null>(null)
  const maxSpend = Math.max(1, ...days.map((d) => d.spend))
  const maxLeads = Math.max(1, ...days.map((d) => d.leads))
  const h = hover !== null ? days[hover] : null
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <h2 className="text-xl text-ink" style={DISPLAY}>Day by day</h2>
        <div className="flex items-center gap-4 text-xs text-taupe-600">
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-brand-600" /> Spend</span>
          <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#C79A5B]" /> Leads</span>
        </div>
      </div>
      <p className="text-sm text-taupe-600 h-5 tabular-nums">
        {h ? `${dayLabel(h.date)} · ${aed(h.spend)} · ${h.leads} lead${h.leads === 1 ? '' : 's'} · ${count(h.clicks)} clicks` : 'Hover a day for details'}
      </p>
      <div className="relative h-44 mt-3 flex items-end gap-[3px]" onMouseLeave={() => setHover(null)}>
        {days.map((d, i) => (
          <div key={d.date} className="relative flex-1 h-full flex items-end cursor-default" onMouseEnter={() => setHover(i)}>
            <div className={cn('w-full rounded-t transition-colors', hover === i ? 'bg-brand-600' : 'bg-brand-600/35')}
              style={{ height: `${Math.max(d.spend ? 3 : 1, (d.spend / maxSpend) * 100)}%` }} />
            {d.leads > 0 && (
              <div className="absolute left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-[#C79A5B] ring-2 ring-white"
                style={{ bottom: `calc(${(d.leads / maxLeads) * 92}% - 4px)` }} />
            )}
          </div>
        ))}
      </div>
      <div className="flex justify-between mt-2 text-[11px] text-taupe-500 tabular-nums">
        <span>{days[0] ? dayLabel(days[0].date) : ''}</span>
        <span>{days.length > 1 ? dayLabel(days[days.length - 1].date) : ''}</span>
      </div>
    </div>
  )
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="text-right">
      <p className="text-[10px] uppercase tracking-widest text-taupe-500">{label}</p>
      <p className="text-sm font-semibold text-ink tabular-nums">{value}</p>
      {hint && <p className="text-[10px] text-taupe-500 tabular-nums">{hint}</p>}
    </div>
  )
}

function CampaignCard({ c, defaultOpen }: { c: Campaign; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const tiring = c.ads.filter((a) => a.fatigue).length
  return (
    <div className="card overflow-hidden">
      <button onClick={() => setOpen(!open)} className="w-full text-left p-4 lg:p-5 flex flex-wrap items-center gap-x-6 gap-y-3 hover:bg-paper-50">
        <div className="flex-1 min-w-[200px]">
          <p className="text-lg text-ink leading-tight" style={DISPLAY}>{c.name}</p>
          <p className="text-xs text-taupe-500 flex flex-wrap items-center gap-x-2">
            <span>{c.ads.length} ad{c.ads.length === 1 ? '' : 's'}</span>
            {tiring > 0 && <span className="inline-flex items-center gap-1 font-semibold" style={{ color: 'var(--warning)' }}><Flame className="w-3 h-3" /> {tiring} tiring</span>}
          </p>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-x-6 gap-y-2">
          <Metric label="Spend" value={aed(c.spend)} />
          <Metric label="Leads" value={count(c.leads)} />
          <Metric label="Cost/lead" value={aed(c.cpl)} />
          <Metric label="Per good lead" value={aed(c.cost_per_good)} hint={c.quality?.rated ? `${c.good_rate ?? 0}% good` : undefined} />
          <Metric label="CTR" value={pct(c.ctr)} />
          <Metric label="In CRM" value={count(c.crm_leads)} />
        </div>
        <ChevronDown className={cn('w-4 h-4 text-taupe-500 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-sand-300 bg-paper-50 p-4 lg:p-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {c.ads.map((a) => <AdCard key={a.id} a={a} />)}
        </div>
      )}
    </div>
  )
}

function AdCard({ a }: { a: Ad }) {
  const cr = a.creative
  const picture = cr?.image_url || cr?.thumbnail_url
  const live = cr?.status === 'ACTIVE'
  return (
    <div className="bg-white border border-sand-300 rounded-xl overflow-hidden flex flex-col">
      <div className="relative aspect-square bg-paper-100">
        {cr?.video_url ? (
          <video src={cr.video_url} poster={picture ?? undefined} controls preload="none" playsInline className="w-full h-full object-cover bg-black" />
        ) : picture ? (
          <img src={picture} alt={cr?.title ?? a.name} className="w-full h-full object-cover" loading="lazy" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-taupe-500"><Megaphone className="w-8 h-8" /></div>
        )}
        {cr?.video_id && !cr.video_url && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="w-12 h-12 rounded-full bg-black/50 flex items-center justify-center"><Play className="w-5 h-5 text-white ml-0.5" /></span>
          </div>
        )}
        {cr?.status && (
          <span className={cn('absolute top-2 left-2 badge', live ? 'bg-emerald-50 text-emerald-700' : 'bg-white/90 text-taupe-600')}>
            {cr.status.toLowerCase().replace(/_/g, ' ')}
          </span>
        )}
        {a.fatigue && (
          <span className="absolute top-2 right-2 badge gap-1 normal-case shadow-sm cursor-help" style={{ background: 'var(--warning-bg)', color: 'var(--warning)', backdropFilter: 'blur(6px)' }} title={`Refresh the creative: ${a.fatigue.summary}`}>
            <Flame className="w-3 h-3" /> Creative tiring
          </span>
        )}
      </div>
      <div className="p-4 flex-1 flex flex-col gap-2">
        <p className="text-xs text-taupe-500 truncate">{a.name}</p>
        {cr?.title && <p className="font-semibold text-ink leading-snug">{cr.title}</p>}
        {cr?.body && <p className="text-sm text-umber-700 line-clamp-3 whitespace-pre-line">{cr.body}</p>}
        {!cr && <p className="text-sm text-taupe-500">Preview appears after the next sync.</p>}
        <div className="mt-auto pt-3 border-t border-paper-200 grid grid-cols-4 gap-2">
          <Metric label="Spend" value={aedShort(a.spend).replace('AED ', '')} />
          <Metric label="Leads" value={count(a.leads)} />
          <Metric label="CPL" value={a.cpl === null ? '—' : a.cpl.toFixed(0)} />
          <Metric label="CRM" value={count(a.crm_leads)} />
        </div>
        {!!a.quality?.rated && (
          <p className="text-xs text-taupe-600 tabular-nums">
            {goodLine(a)}{a.cost_per_good != null && <> · <b className="text-ink">{aed(a.cost_per_good)}</b> per good lead</>}
          </p>
        )}
        {a.fatigue && <p className="text-xs rounded-lg px-2.5 py-2 leading-snug" style={WARN}>Refresh the creative — {a.fatigue.summary}.</p>}
        {(cr?.permalink_url || cr?.link_url) && (
          <div className="flex gap-3 text-xs">
            {cr.permalink_url && <a href={cr.permalink_url} target="_blank" rel="noreferrer" className="text-brand-600 hover:underline inline-flex items-center gap-1">View post <ExternalLink className="w-3 h-3" /></a>}
            {cr.link_url && <a href={cr.link_url} target="_blank" rel="noreferrer" className="text-taupe-600 hover:underline inline-flex items-center gap-1 truncate">Landing page <ExternalLink className="w-3 h-3" /></a>}
          </div>
        )}
      </div>
    </div>
  )
}

function LeadsCard({ data }: { data: Overview }) {
  const crm = data.crm
  const max = Math.max(1, ...crm.by_campaign.map((b) => b.count))
  return (
    <section className="card p-5 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl text-ink" style={DISPLAY}>Leads in the CRM</h2>
          <p className="text-sm text-taupe-500">Facebook & Instagram lead-form leads that landed in the CRM in this period.</p>
        </div>
        <Link href="/crm" className="btn-secondary btn-sm"><Users2 className="w-3.5 h-3.5" /> Open CRM</Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-5">
        {[
          { label: 'Leads', value: count(crm.total), sub: null },
          { label: 'Won', value: count(crm.won), sub: null },
          { label: 'Cost / CRM lead', value: aed(data.totals.crm_cpl), sub: null },
          { label: 'Cost / good lead', value: aed(data.totals.cost_per_good), sub: goodLine(data.totals) ?? 'Tag leads Good / Bad / Spam in the CRM' },
        ].map((f) => (
          <div key={f.label} className="min-w-0">
            <p className="text-[11px] uppercase tracking-widest text-taupe-500">{f.label}</p>
            <p className="text-3xl text-ink tabular-nums truncate" style={DISPLAY}>{f.value}</p>
            {f.sub && <p className="text-xs text-taupe-500">{f.sub}</p>}
          </div>
        ))}
      </div>
      {crm.by_campaign.length > 0 && (
        <div className="mt-6 space-y-2">
          <p className="section-title">By campaign</p>
          {crm.by_campaign.slice(0, 8).map((b) => (
            <div key={b.name} className="flex items-center gap-3 text-sm">
              <span className="w-32 sm:w-64 truncate text-umber-700">{b.name}</span>
              <div className="flex-1 h-2 rounded-full bg-paper-100 overflow-hidden">
                <div className="h-full rounded-full bg-brand-600 overflow-hidden" style={{ width: `${(b.count / max) * 100}%` }}>
                  {!!b.good && <div className="h-full" style={{ background: 'var(--success)', width: `${(b.good / b.count) * 100}%` }} title={`${b.good} good`} />}
                </div>
              </div>
              <span className="w-8 text-right tabular-nums font-semibold">{b.count}</span>
              <span className="w-14 text-right text-xs tabular-nums" style={{ color: b.good ? 'var(--success)' : undefined }}>{b.good ? `${b.good} good` : ''}</span>
            </div>
          ))}
        </div>
      )}
      {crm.recent.length > 0 && (
        <div className="mt-6">
          <p className="section-title">Latest</p>
          <div className="divide-y divide-paper-200">
            {crm.recent.slice(0, 10).map((l) => (
              <div key={l.id} className="py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <Link href={`/crm?lead=${l.id}`} className="font-medium text-ink flex-1 min-w-[160px] truncate hover:underline">{l.name}</Link>
                {l.quality && <QualityBadge quality={l.quality} />}
                <span className="text-taupe-600 truncate max-w-[260px]">{[l.campaign_name, l.ad_name].filter(Boolean).join(' · ') || (l.source === 'instagram' ? 'Instagram' : 'Facebook')}</span>
                <span className={cn('badge', l.status === 'won' ? 'bg-emerald-50 text-emerald-700' : l.status === 'lost' ? 'bg-red-50 text-red-700' : 'bg-paper-200 text-umber-700')}>{l.status}</span>
                <span className="text-xs text-taupe-500 w-20 text-right">{ago(l.created_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function AccountsCard({ data, onChanged }: { data: Overview; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)

  const patch = async (a: Account, body: Record<string, unknown>) => {
    setBusy(a.id)
    const res = await fetch(`/api/ads/accounts/${a.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const out = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(out.error ?? 'Could not save'); return }
    toast.success('Saved')
    onChanged()
  }
  const disconnect = async (a: Account) => {
    if (!confirm(`Disconnect ${a.name}? Its numbers disappear from this page. Expenses already recorded stay in Finance.`)) return
    setBusy(a.id)
    const res = await fetch(`/api/ads/accounts/${a.id}`, { method: 'DELETE' })
    setBusy(null)
    if (!res.ok) { toast.error((await res.json().catch(() => ({}))).error ?? 'Could not disconnect'); return }
    toast.success('Disconnected')
    onChanged()
  }

  return (
    <section className="card p-5 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-xl text-ink" style={DISPLAY}>Ad accounts & expenses</h2>
          <p className="text-sm text-taupe-500">Each month’s spend is added to Finance → Expenses automatically (category “Ads”, in AED), updated daily.</p>
        </div>
        {data.can.connect && data.metaReady && (
          <a href="/api/ads/connect" className="btn-secondary btn-sm"><Plug className="w-3.5 h-3.5" /> Connect / reconnect</a>
        )}
      </div>
      <div className="divide-y divide-paper-200">
        {data.accounts.map((a) => {
          const expiresDays = a.token_expires_at ? Math.round((Date.parse(a.token_expires_at) - Date.now()) / 86400_000) : null
          return (
            <div key={a.id} className={cn('py-4 flex flex-wrap items-center gap-x-6 gap-y-3', busy === a.id && 'opacity-60')}>
              <div className="flex-1 min-w-[220px]">
                <p className="font-medium text-ink">{a.name}</p>
                <p className="text-xs text-taupe-500">
                  {[a.external_id.replace('act_', 'ID '), a.currency, a.business_name, `synced ${ago(a.last_synced_at)}`].filter(Boolean).join(' · ')}
                </p>
                {expiresDays !== null && expiresDays < 14 && (
                  <p className="text-xs text-amber-700 mt-1">
                    {expiresDays <= 0 ? 'Facebook sign-in expired — reconnect to keep syncing.' : `Facebook sign-in expires in ${expiresDays} day${expiresDays === 1 ? '' : 's'} — reconnect soon.`}
                  </p>
                )}
              </div>
              <label className={cn('flex items-center gap-2 text-sm', !data.can.expenseSettings && 'opacity-60')}>
                <input type="checkbox" checked={a.auto_expense} disabled={!data.can.expenseSettings || busy === a.id}
                  onChange={(e) => patch(a, { auto_expense: e.target.checked })} className="accent-[#6E1318]" />
                Record spend as expenses
              </label>
              <label className="flex items-center gap-2 text-sm text-umber-700">
                from
                <input type="month" value={a.expense_from.slice(0, 7)} disabled={!data.can.expenseSettings || busy === a.id}
                  onChange={(e) => e.target.value && patch(a, { expense_from: e.target.value })} className="input !w-auto !py-1" />
              </label>
              {data.can.connect && (
                <button className="btn-ghost btn-sm !text-red-700" onClick={() => disconnect(a)} disabled={busy === a.id}>
                  <Trash2 className="w-3.5 h-3.5" /> Disconnect
                </button>
              )}
            </div>
          )
        })}
      </div>
      <p className="text-xs text-taupe-500 mt-3">
        Months before the “from” month are never added (so ad spend you already typed in by hand isn’t counted twice).
        Other currencies are converted to AED with the day’s rate from open.er-api.com — the original amount and rate are kept on the expense.
      </p>
    </section>
  )
}

function ConnectCard({ metaReady, canConnect }: { metaReady: boolean; canConnect: boolean }) {
  return (
    <div className="relative overflow-hidden rounded-2xl p-8 lg:p-12 text-[#FBF3E8]" style={{ background: 'linear-gradient(135deg, #5A0F15 0%, #7A1820 55%, #3B1C14 100%)' }}>
      <div className="max-w-xl">
        <p className="text-xs uppercase tracking-[0.2em] text-[#FBF3E8]/70">Not connected yet</p>
        <h2 className="text-4xl lg:text-5xl mt-2 leading-tight" style={DISPLAY}>Connect Mesh Media’s ad account</h2>
        <p className="mt-3 text-[#FBF3E8]/80">
          Once connected you’ll see spend, leads and cost per lead here every day, every ad with its picture or video, the CRM leads each ad brought in —
          and each month’s ad spend goes into Expenses by itself.
        </p>
        {!metaReady ? (
          <p className="mt-6 inline-block rounded-xl bg-white/10 px-4 py-3 text-sm">
            Waiting for the Meta app to be approved. As soon as its keys are added on the server, a “Connect ad account” button appears here.
          </p>
        ) : canConnect ? (
          <a href="/api/ads/connect" className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#FBF3E8] px-5 py-2.5 text-sm font-semibold text-[#6E1318] hover:bg-white">
            <Plug className="w-4 h-4" /> Connect ad account
          </a>
        ) : (
          <p className="mt-6 text-sm text-[#FBF3E8]/80">Ask a manager or the owner to connect it.</p>
        )}
      </div>
    </div>
  )
}

function AccountPicker({ onDone }: { onDone: () => void }) {
  const toast = useToast()
  const [list, setList] = useState<PickAccount[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fetch('/api/ads/accounts').then(async (res) => {
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setError(body.error ?? 'Could not load ad accounts'); return }
      setList(body)
      setChosen(new Set((body as PickAccount[]).filter((a) => a.active && !a.connected).slice(0, 1).map((a) => a.id)))
    })
  }, [])

  const toggle = (id: string) => setChosen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const save = async () => {
    setSaving(true)
    const res = await fetch('/api/ads/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountIds: Array.from(chosen) }) })
    const body = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(body.error ?? 'Could not connect'); return }
    const failed = (body.results ?? []).filter((r: any) => r.error)
    if (failed.length) toast.error(`${failed[0].account}: ${failed[0].error}`)
    else toast.success('Connected — the last 90 days are in')
    onDone()
  }

  const sorted = useMemo(() => (list ?? []).slice().sort((a, b) => Number(b.active) - Number(a.active)), [list])
  if (error) return <p className="text-sm text-red-700">{error}</p>
  if (!list) return <p className="text-sm text-taupe-500">Loading your ad accounts…</p>
  if (!list.length) return <p className="text-sm text-taupe-600">This Facebook login can’t see any ad accounts. Make sure you’re an admin or advertiser on Mesh Media’s ad account in Business Manager, then connect again.</p>
  return (
    <div className="space-y-4">
      <p className="text-sm text-taupe-600">Pick Mesh Media’s own ad account(s). Client accounts belong in Campaign Reports instead.</p>
      <div className="divide-y divide-paper-200 border border-sand-300 rounded-xl">
        {sorted.map((a) => (
          <label key={a.id} className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-paper-50">
            <input type="checkbox" checked={chosen.has(a.id)} onChange={() => toggle(a.id)} className="accent-[#6E1318]" />
            <div className="flex-1 min-w-0">
              <p className="font-medium text-ink truncate">{a.name}</p>
              <p className="text-xs text-taupe-500">{[a.id.replace('act_', 'ID '), a.currency, a.business, !a.active && 'not active', a.connected && 'already connected'].filter(Boolean).join(' · ')}</p>
            </div>
          </label>
        ))}
      </div>
      <div className="flex justify-end gap-2">
        <button className="btn-primary" disabled={!chosen.size || saving} onClick={save}>{saving ? 'Connecting… (pulling 90 days)' : `Connect ${chosen.size || ''}`.trim()}</button>
      </div>
    </div>
  )
}
