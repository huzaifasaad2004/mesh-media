'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { CalendarHeart, ChevronRight, Clapperboard, Loader2, Minus, Plus, Sparkles, Wand2 } from 'lucide-react'
import EmptyState from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { DELIVERABLE_LABEL, DELIVERABLE_TYPES, type DeliverableType } from '@/lib/deliverables'
import { ClientSelect, DISPLAY, ErrorBar, StudioHeader, monthName, nextMonth, send, thisMonth, useClients, useJson } from '@/components/studio/shared'
import { cn } from '@/lib/utils'

type Target = { deliverable_type: DeliverableType; quantity: number }
type PlanSummary = { id: string; month: string; status: string; season_keys: string[]; targets: Target[]; created_at: string; counts: Record<string, number> }
type SeasonLite = { key: string; name: string; dates_label: string; estimate: boolean; category_label: string; template: { summary: string }; prep_now?: boolean; running?: boolean; days_until?: number; clients?: { id: string; name: string }[]; all_clients?: boolean }

const STATUS_LABEL: Record<string, string> = { draft: 'Draft', tasks_created: 'Tasks created', archived: 'Archived' }

/**
 * Content Studio home: pick a client + month, see the package Aether will
 * plan for, pick occasions, add a brief → Aether drafts the month.
 */
export default function StudioPlanHome() {
  const router = useRouter()
  const params = useSearchParams()
  const toast = useToast()
  const { clients, loading: clientsLoading } = useClients()
  const [clientId, setClientId] = useState(params?.get('client') ?? '')
  const today = thisMonth()
  const dayOfMonth = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(8, 10))
  const [month, setMonth] = useState(params?.get('month') ?? (dayOfMonth >= 15 ? nextMonth(today) : today))
  const [targets, setTargets] = useState<Target[]>([])
  const [packageName, setPackageName] = useState<string | null>(null)
  const [pkgLoading, setPkgLoading] = useState(false)
  const [seasonKeys, setSeasonKeys] = useState<string[]>(params?.get('season') ? [params.get('season')!] : [])
  const [brief, setBrief] = useState('')
  const [busy, setBusy] = useState(false)

  const plans = useJson<PlanSummary[]>(clientId ? `/api/content-plans?client_id=${clientId}` : null)
  const monthSeasons = useJson<{ seasons: SeasonLite[] }>(`/api/seasons?month=${month}`)
  const upcoming = useJson<{ seasons: SeasonLite[] }>('/api/seasons')

  // The client's package for the month = what Aether plans.
  useEffect(() => {
    if (!clientId) { setTargets([]); setPackageName(null); return }
    let cancelled = false
    setPkgLoading(true)
    fetch(`/api/clients/${clientId}/package?month=${month}`, { cache: 'no-store' })
      .then((r) => r.json().catch(() => ({})))
      .then((body) => {
        if (cancelled) return
        const lines: { deliverable_type: DeliverableType; quantity: number }[] = body?.tracker?.lines ?? []
        setTargets(lines.map((l) => ({ deliverable_type: l.deliverable_type, quantity: Math.min(80, l.quantity) })))
        setPackageName(body?.tracker?.package?.name ?? null)
      })
      .finally(() => { if (!cancelled) setPkgLoading(false) })
    return () => { cancelled = true }
  }, [clientId, month])

  const total = targets.reduce((s, t) => s + t.quantity, 0)
  const unused = DELIVERABLE_TYPES.filter((t) => !targets.some((x) => x.deliverable_type === t))
  const client = clients.find((c) => c.id === clientId)

  const setQty = (type: DeliverableType, q: number) =>
    setTargets((ts) => ts.map((t) => (t.deliverable_type === type ? { ...t, quantity: Math.max(0, Math.min(80, q)) } : t)))

  async function start() {
    if (!clientId) { toast.error('Choose a client'); return }
    if (!total) { toast.error('Set how many pieces to plan'); return }
    if (total > 80) { toast.error('Plan up to 80 pieces at a time'); return }
    setBusy(true)
    try {
      const res = await send<{ id: string }>('/api/content-plans', 'POST', { client_id: clientId, month, brief: brief || null, season_keys: seasonKeys, targets: targets.filter((t) => t.quantity > 0) })
      router.push(`/studio/plan/${res.id}?generate=1`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t start the plan')
      setBusy(false)
    }
  }

  const minMonth = today
  const seasonsForClient = useMemo(() => (upcoming.data?.seasons ?? []).slice(0, 6), [upcoming.data])

  return (
    <div>
      <StudioHeader title="Monthly content plan" subtitle="Aether drafts the month to match the client’s package — hooks, scripts, shot lists, captions and dates — grounded in their brand notes, what performed best and the UAE calendar. You review, then turn it into tasks." />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <div className="card p-5">
            <div className="mb-4 flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-paper-100"><Wand2 className="h-4 w-4" /></span>
              <div>
                <h2 className="text-xl text-ink" style={DISPLAY}>Plan a month with Aether</h2>
                <p className="text-xs text-taupe-500">Nothing is created until you approve the ideas and press “Create tasks”.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label><span className="label">Client</span>
                {clientsLoading ? <div className="input h-[38px] animate-pulse bg-paper-100" /> : <ClientSelect clients={clients} value={clientId} onChange={setClientId} />}
              </label>
              <label><span className="label">Month</span>
                <input className="input" type="month" min={minMonth} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
              </label>
            </div>

            <div className="mt-4">
              <div className="mb-1 flex items-center justify-between">
                <span className="label !mb-0">Pieces to plan</span>
                <span className="text-xs text-taupe-500">{packageName ? `From “${packageName}”` : clientId && !pkgLoading ? 'No package for this month — set the numbers here' : ''}</span>
              </div>
              {pkgLoading ? (
                <div className="h-12 animate-pulse rounded-lg bg-paper-100" />
              ) : (
                <div className="flex flex-wrap gap-2">
                  {targets.map((t) => (
                    <div key={t.deliverable_type} className="flex items-center gap-1 rounded-xl border border-sand-300 bg-paper-50 py-1 pl-3 pr-1">
                      <span className="mr-1 text-sm text-umber-700">{DELIVERABLE_LABEL[t.deliverable_type].many}</span>
                      <button type="button" className="rounded-md p-1 text-taupe-600 hover:bg-paper-200" onClick={() => setQty(t.deliverable_type, t.quantity - 1)} aria-label={`Fewer ${DELIVERABLE_LABEL[t.deliverable_type].many}`}><Minus className="h-3.5 w-3.5" /></button>
                      <input className="w-10 bg-transparent text-center text-lg tabular-nums text-ink focus:outline-none" style={DISPLAY} inputMode="numeric" value={t.quantity}
                        onChange={(e) => setQty(t.deliverable_type, Number(e.target.value.replace(/\D/g, '')) || 0)} aria-label={`How many ${DELIVERABLE_LABEL[t.deliverable_type].many}`} />
                      <button type="button" className="rounded-md p-1 text-taupe-600 hover:bg-paper-200" onClick={() => setQty(t.deliverable_type, t.quantity + 1)} aria-label={`More ${DELIVERABLE_LABEL[t.deliverable_type].many}`}><Plus className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                  {unused.length > 0 && (
                    <select className="input !w-auto text-sm" value="" onChange={(e) => e.target.value && setTargets((ts) => [...ts, { deliverable_type: e.target.value as DeliverableType, quantity: 4 }])} aria-label="Add a deliverable type">
                      <option value="">+ Add a type</option>
                      {unused.map((t) => <option key={t} value={t}>{DELIVERABLE_LABEL[t].many}</option>)}
                    </select>
                  )}
                </div>
              )}
              {total > 80 && <p className="mt-1 text-xs" style={{ color: 'var(--danger)' }}>Up to 80 pieces per plan — make two plans for bigger months.</p>}
            </div>

            <div className="mt-4">
              <span className="label">Occasions to build in <span className="font-normal text-taupe-500">({monthName(month)})</span></span>
              {monthSeasons.loading ? <div className="h-9 animate-pulse rounded-lg bg-paper-100" /> : (monthSeasons.data?.seasons ?? []).length === 0 ? (
                <p className="text-sm text-taupe-500">No big UAE occasions this month — Aether will focus on the brand.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {(monthSeasons.data?.seasons ?? []).map((s) => {
                    const on = seasonKeys.includes(s.key)
                    return (
                      <button key={s.key} type="button" onClick={() => setSeasonKeys((k) => (on ? k.filter((x) => x !== s.key) : [...k, s.key]))} aria-pressed={on}
                        className={cn('rounded-full border px-3 py-1.5 text-xs font-medium transition-colors', on ? 'border-brand-600 bg-brand-600 text-paper-100' : 'border-sand-300 bg-white text-umber-700 hover:bg-paper-50')}>
                        {s.name} · {s.dates_label}{s.estimate ? ' (est.)' : ''}
                      </button>
                    )
                  })}
                </div>
              )}
              <p className="mt-1 text-[11px] text-taupe-500">Aether always sees the month’s occasions; picked ones get about a third of the ideas.</p>
            </div>

            <label className="mt-4 block"><span className="label">Brief for Aether <span className="font-normal text-taupe-500">(optional)</span></span>
              <textarea className="input" rows={3} maxLength={2000} value={brief} onChange={(e) => setBrief(e.target.value)}
                placeholder="e.g. Launching the new Marina branch on the 12th; push the breakfast menu; more behind-the-scenes, less product-only." />
            </label>

            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-taupe-500">{client ? `${total} ideas for ${client.company_name}, ${monthName(month)}` : 'Choose a client to start'}</p>
              <button className="btn-primary justify-center" onClick={start} disabled={busy || !clientId || !total || total > 80}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Draft with Aether
              </button>
            </div>
          </div>

          {clientId && (
            <div className="card">
              <div className="border-b border-paper-200 px-5 py-4"><h3>Plans for {client?.company_name ?? 'this client'}</h3></div>
              {plans.error ? <div className="p-4"><ErrorBar message={plans.error} onRetry={plans.reload} /></div> : plans.loading ? (
                <div className="space-y-2 p-4">{[0, 1].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-paper-100" />)}</div>
              ) : !(plans.data ?? []).length ? (
                <EmptyState icon={Clapperboard} title="No plans yet" helper="Your first monthly plan for this client will appear here." />
              ) : (
                <ul className="divide-y divide-paper-200">
                  {(plans.data ?? []).map((p) => {
                    const n = Object.values(p.counts).reduce((s, x) => s + x, 0)
                    return (
                      <li key={p.id}>
                        <Link href={`/studio/plan/${p.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-paper-50">
                          <div className="min-w-0 flex-1">
                            <p className="text-lg leading-tight text-ink" style={DISPLAY}>{monthName(p.month)}</p>
                            <p className="text-xs text-taupe-500">{n} ideas · {p.counts.approved ?? 0} approved · {p.counts.created ?? 0} made into tasks</p>
                          </div>
                          <span className={cn('badge', p.status === 'tasks_created' ? 'bg-green-50 text-green-700' : 'bg-paper-100 text-umber-700')}>{STATUS_LABEL[p.status] ?? p.status}</span>
                          <ChevronRight className="h-4 w-4 text-taupe-500" />
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        <aside className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h3 className="flex items-center gap-2"><CalendarHeart className="h-4 w-4 text-brand-600" /> Coming up</h3>
            <Link href="/studio/seasons" className="text-xs text-brand-600 hover:underline">Full calendar</Link>
          </div>
          {upcoming.loading ? <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="card h-20 animate-pulse bg-paper-100" />)}</div> : seasonsForClient.map((s) => (
            <div key={s.key} className="card p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-lg leading-tight text-ink" style={DISPLAY}>{s.name}</p>
                  <p className="text-xs text-taupe-500">{s.dates_label}{s.estimate ? ' · estimate' : ''}</p>
                </div>
                <span className={cn('badge flex-shrink-0', s.running ? 'bg-green-50 text-green-700' : s.prep_now ? 'bg-amber-50 text-amber-700' : 'bg-paper-100 text-umber-700')}>
                  {s.running ? 'Now' : s.prep_now && (s.days_until ?? 0) > 42 ? 'Prep now' : `${s.days_until}d`}
                </span>
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-taupe-600">{s.template.summary}</p>
              <button type="button" className="mt-2 text-xs font-medium text-brand-700 hover:underline"
                onClick={() => { const m = (s as any).date?.slice(0, 7) ?? month; if (m >= today) setMonth(m); setSeasonKeys((k) => (k.includes(s.key) ? k : [...k, s.key])) }}>
                Build into a plan →
              </button>
            </div>
          ))}
        </aside>
      </div>
    </div>
  )
}
