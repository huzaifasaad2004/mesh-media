'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, CalendarHeart, ChevronDown, Wand2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import { ClientSelect, DISPLAY, ErrorBar, SkeletonCards, StudioHeader, useClients, useJson } from '@/components/studio/shared'
import { cn } from '@/lib/utils'

type Season = {
  key: string; name: string; date: string; end?: string; category: string; category_label: string; estimate: boolean; lead_days: number
  dates_label: string; industries: string[]; all_clients: boolean; clients: { id: string; name: string }[]
  template: { summary: string; ideas: string[]; angles: string[]; formats: string[]; cautions?: string[] }
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })
const monthKey = (d: string) => d.slice(0, 7)
const monthTitle = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const prepFrom = (s: Season) => {
  const d = new Date(`${s.date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - s.lead_days)
  return d.toISOString().slice(0, 10)
}

export default function SeasonsPage() {
  const router = useRouter()
  const { data, error, loading, reload } = useJson<{ seasons: Season[] }>('/api/seasons?all=1')
  const [cat, setCat] = useState('')
  const [showPast, setShowPast] = useState(false)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [applying, setApplying] = useState<Season | null>(null)

  const t = today()
  const list = useMemo(() => (data?.seasons ?? [])
    .filter((s) => showPast || (s.end ?? s.date) >= t)
    .filter((s) => !cat || s.category_label === cat), [data, showPast, cat, t])
  const cats = Array.from(new Set((data?.seasons ?? []).map((s) => s.category_label)))
  const byMonth = useMemo(() => {
    const m = new Map<string, Season[]>()
    for (const s of list) m.set(monthKey(s.date), [...(m.get(monthKey(s.date)) ?? []), s])
    return Array.from(m.entries())
  }, [list])

  return (
    <div>
      <StudioHeader title="UAE seasonal planner" subtitle="The Gulf marketing calendar with ready campaign angles and how early to start. Islamic dates are estimates until the moon is sighted." />

      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <button onClick={() => setCat('')} aria-pressed={!cat} className={cn('rounded-full px-3 py-1 text-xs font-medium', !cat ? 'bg-ink text-paper-100' : 'bg-paper-100 text-umber-700 hover:bg-paper-200')}>Everything</button>
        {cats.map((c) => (
          <button key={c} onClick={() => setCat(c)} aria-pressed={cat === c} className={cn('rounded-full px-3 py-1 text-xs font-medium', cat === c ? 'bg-ink text-paper-100' : 'bg-paper-100 text-umber-700 hover:bg-paper-200')}>{c}</button>
        ))}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-taupe-600"><input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} /> Show past</label>
      </div>

      {error ? <ErrorBar message={error} onRetry={reload} /> : loading && !data ? <SkeletonCards count={6} /> : byMonth.length === 0 ? (
        <div className="card"><EmptyState icon={CalendarHeart} title="Nothing here" helper="No occasions match this filter." /></div>
      ) : (
        <div className="space-y-6">
          {byMonth.map(([m, seasons]) => (
            <section key={m}>
              <h2 className="mb-2 text-2xl text-ink" style={DISPLAY}>{monthTitle(m)}</h2>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {seasons.map((s) => {
                  const open = openKey === s.key
                  const prep = prepFrom(s)
                  const prepOpen = prep <= t && (s.end ?? s.date) >= t
                  return (
                    <article key={s.key} className="card flex flex-col p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-xl leading-tight text-ink" style={DISPLAY}>{s.name}</h3>
                          <p className="text-xs text-taupe-500">{s.dates_label}{s.estimate ? ' · estimated' : ''} · {s.category_label}</p>
                        </div>
                        {prepOpen && <span className="badge flex-shrink-0 bg-brand-50 text-brand-700">Prep now</span>}
                      </div>
                      <p className="mt-2 text-sm text-umber-700">{s.template.summary}</p>
                      <p className="mt-1 text-[11px] text-taupe-500">Start about {Math.round(s.lead_days / 7)} weeks ahead (from {new Date(`${prep}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}){s.all_clients ? ' · suits every client' : s.clients.length ? ` · best for ${s.clients.slice(0, 3).map((c) => c.name).join(', ')}${s.clients.length > 3 ? ` +${s.clients.length - 3}` : ''}` : ''}</p>

                      <button className="mt-2 inline-flex items-center gap-1 self-start text-xs font-medium text-brand-700" onClick={() => setOpenKey(open ? null : s.key)} aria-expanded={open}>
                        {open ? 'Hide' : 'Campaign ideas & angles'} <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
                      </button>
                      {open && (
                        <div className="mt-2 space-y-2 text-sm">
                          <Block title="Ideas" items={s.template.ideas} />
                          <Block title="Angles" items={s.template.angles} />
                          <Block title="Formats" items={s.template.formats} />
                          {s.template.cautions?.length ? (
                            <div className="flex gap-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                              <ul className="space-y-0.5">{s.template.cautions.map((c, i) => <li key={i}>{c}</li>)}</ul>
                            </div>
                          ) : null}
                        </div>
                      )}
                      {(s.end ?? s.date) >= t && (
                        <div className="mt-auto pt-3">
                          <button className="btn-secondary btn-sm" onClick={() => setApplying(s)}><Wand2 className="h-3.5 w-3.5" /> Use in a client’s plan</button>
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {applying && <ApplyModal season={applying} onClose={() => setApplying(null)} onGo={(clientId) => router.push(`/studio?client=${clientId}&month=${monthKey(applying.date >= t ? applying.date : t)}&season=${applying.key}`)} />}
    </div>
  )
}

function Block({ title, items }: { title: string; items: string[] }) {
  if (!items?.length) return null
  return (
    <div>
      <p className="section-title !mb-1">{title}</p>
      <ul className="space-y-0.5 text-umber-700">{items.map((x, i) => <li key={i}>• {x}</li>)}</ul>
    </div>
  )
}

function ApplyModal({ season, onClose, onGo }: { season: Season; onClose: () => void; onGo: (clientId: string) => void }) {
  const { clients } = useClients()
  const suggested = season.clients.map((c) => c.id)
  const sorted = [...clients].sort((a, b) => Number(suggested.includes(b.id)) - Number(suggested.includes(a.id)))
  const [clientId, setClientId] = useState('')
  return (
    <Modal isOpen onClose={onClose} title={`${season.name} → monthly plan`} size="md">
      <div className="space-y-3">
        <p className="text-sm text-taupe-600">Opens the monthly plan for {monthTitle(season.date.slice(0, 7))} with this occasion switched on — Aether weaves its angles into the ideas.</p>
        <ClientSelect clients={sorted} value={clientId} onChange={setClientId} />
        {season.clients.length > 0 && !season.all_clients && <p className="text-[11px] text-taupe-500">Best fit: {season.clients.slice(0, 5).map((c) => c.name).join(', ')}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!clientId} onClick={() => onGo(clientId)}>Continue</button>
        </div>
      </div>
    </Modal>
  )
}
