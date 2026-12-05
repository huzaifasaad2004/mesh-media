'use client'

import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, ExternalLink, Eye, Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { ClientSelect, DISPLAY, ErrorBar, SkeletonCards, StudioHeader, dayLabel, send, useClients, useJson, useMe } from '@/components/studio/shared'
import { cn } from '@/lib/utils'

type Competitor = {
  id: string; name: string; facebook_page: string | null; page_id: string | null; notes: string | null; active: boolean
  last_checked_at: string | null; last_status: 'ok' | 'empty' | 'no_token' | 'not_authorised' | 'error' | null; last_error: string | null
  ad_library_url: string; help: string | null
}
type Digest = {
  week_start: string; ads_count: number; new_count: number; status: string; note: string | null
  summary: { headline: string; offers: string[]; formats: string[]; themes: string[]; new_this_week: string[]; watch_out: string[]; per_competitor: { name: string; summary: string; ads: number; new: number }[] } | null
}
type Ad = { id: string; competitor_id: string; page_name: string | null; body: string | null; title: string | null; description: string | null; snapshot_url: string | null; platforms: string[] | null; started_at: string | null; first_seen_at: string }
type Payload = { competitors: Competitor[]; digest: Digest | null; ads: Ad[] }

const STATUS: Record<NonNullable<Competitor['last_status']>, { label: string; tone: string }> = {
  ok: { label: 'Ads found', tone: 'bg-green-50 text-green-700' },
  empty: { label: 'No API results', tone: 'bg-paper-100 text-umber-700' },
  no_token: { label: 'Meta not connected', tone: 'bg-amber-50 text-amber-700' },
  not_authorised: { label: 'Meta needs approval', tone: 'bg-amber-50 text-amber-700' },
  error: { label: 'Check failed', tone: 'bg-red-50 text-red-600' },
}

export default function CompetitorsPage() {
  const params = useSearchParams()
  const router = useRouter()
  const toast = useToast()
  const { clients } = useClients()
  const { canOps, isManager } = useMe()
  const [clientId, setClientId] = useState(params?.get('client') ?? '')
  const [editing, setEditing] = useState<Partial<Competitor> | null>(null)
  const [checking, setChecking] = useState(false)
  const { data, error, loading, reload } = useJson<Payload>(clientId ? `/api/competitors?client_id=${clientId}` : null)

  const pickClient = (id: string) => {
    setClientId(id)
    router.replace(id ? `/studio/competitors?client=${id}` : '/studio/competitors', { scroll: false })
  }

  async function check() {
    setChecking(true)
    try {
      const r = await send<{ refreshed: { competitors: number; statuses: Record<string, number> }; digest: { ads_count: number; new_count: number } }>('/api/competitors/check', 'POST', { client_id: clientId })
      toast.success(`Checked ${r.refreshed.competitors} competitor${r.refreshed.competitors === 1 ? '' : 's'} · ${r.digest?.ads_count ?? 0} ads running`)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t check right now')
    } finally {
      setChecking(false)
    }
  }

  async function remove(c: Competitor) {
    if (!window.confirm(`Stop watching ${c.name}? Their saved ads are removed too.`)) return
    try {
      await send(`/api/competitors/${c.id}`, 'DELETE')
      toast.success('Removed')
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t remove')
    }
  }

  const comps = data?.competitors ?? []
  const help = comps.find((c) => c.help && (c.last_status === 'not_authorised' || c.last_status === 'no_token'))?.help ?? comps.find((c) => c.help)?.help
  const d = data?.digest
  const nameOf = (id: string) => comps.find((c) => c.id === id)?.name ?? ''

  return (
    <div>
      <StudioHeader
        title="Competitor watch"
        subtitle="Who the client is up against and what they’re advertising. Checked every Monday from Meta’s Ad Library, with a short summary for managers."
        actions={clientId ? (
          <>
            {isManager && comps.length > 0 && <button className="btn-secondary btn-sm" onClick={check} disabled={checking}>{checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Check now</button>}
            {canOps && <button className="btn-primary btn-sm" onClick={() => setEditing({})}><Plus className="h-3.5 w-3.5" /> Add competitor</button>}
          </>
        ) : undefined}
      />
      <div className="mb-5 max-w-sm"><ClientSelect clients={clients} value={clientId} onChange={pickClient} /></div>

      {!clientId ? (
        <div className="card"><EmptyState icon={Eye} title="Choose a client" helper="Pick a client to see and manage their competitors." /></div>
      ) : error ? <ErrorBar message={error} onRetry={reload} /> : loading && !data ? <SkeletonCards count={3} /> : comps.length === 0 ? (
        <div className="card">
          <EmptyState icon={Eye} title="No competitors yet" helper="Add 3–5 brands this client competes with — their Facebook page link works best."
            action={canOps ? <button className="btn-primary btn-sm" onClick={() => setEditing({})}><Plus className="h-3.5 w-3.5" /> Add competitor</button> : undefined} />
        </div>
      ) : (
        <div className="space-y-4">
          {help && (
            <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <p>{help}</p>
            </div>
          )}

          {/* Digest */}
          <div className="card p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="section-title !mb-0">This week{d ? ` · from ${dayLabel(d.week_start)}` : ''}</p>
              {d && <p className="text-xs text-taupe-500">{d.ads_count} ads running · {d.new_count} new</p>}
            </div>
            {!d || !d.summary ? (
              <p className="mt-2 text-sm text-taupe-500">{d?.note ?? 'No summary yet — it’s written every Monday morning, or press “Check now”.'}</p>
            ) : (
              <>
                <p className="mt-2 text-2xl leading-snug text-ink" style={DISPLAY}>{d.summary.headline}</p>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <ListBlock title="New this week" items={d.summary.new_this_week} />
                  <ListBlock title="Offers" items={d.summary.offers} />
                  <ListBlock title="Themes" items={d.summary.themes} />
                  <ListBlock title="Formats" items={d.summary.formats} />
                  <ListBlock title="Respond / test" items={d.summary.watch_out} highlight />
                </div>
              </>
            )}
          </div>

          {/* Competitors */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {comps.map((c) => {
              const st = c.last_status ? STATUS[c.last_status] : null
              const mine = d?.summary?.per_competitor.find((p) => p.name.toLowerCase() === c.name.toLowerCase())
              return (
                <div key={c.id} className="card flex flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-xl text-ink" style={DISPLAY}>{c.name}</h3>
                    {st && <span className={cn('badge flex-shrink-0', st.tone)}>{st.label}</span>}
                  </div>
                  {mine?.summary && <p className="mt-1 text-sm text-umber-700">{mine.summary}</p>}
                  {c.notes && <p className="mt-2 whitespace-pre-line rounded-lg bg-paper-50 p-2 text-xs text-taupe-600">{c.notes}</p>}
                  <p className="mt-2 text-[11px] text-taupe-500">{c.last_checked_at ? `Checked ${new Date(c.last_checked_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'Not checked yet'}{mine ? ` · ${mine.ads} ads, ${mine.new} new` : ''}</p>
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
                    <a href={c.ad_library_url} target="_blank" rel="noreferrer" className="btn-secondary btn-sm"><ExternalLink className="h-3.5 w-3.5" /> Open in Ad Library</a>
                    {canOps && <button className="btn-ghost btn-sm" onClick={() => setEditing(c)}><Pencil className="h-3.5 w-3.5" /> Notes</button>}
                    {canOps && <button className="btn-ghost btn-sm ml-auto" onClick={() => remove(c)} aria-label={`Remove ${c.name}`}><Trash2 className="h-3.5 w-3.5" /></button>}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Ads */}
          {(data?.ads.length ?? 0) > 0 && (
            <div className="card p-5">
              <p className="section-title">Ads running now</p>
              <ul className="divide-y divide-sand-300">
                {data!.ads.map((a) => (
                  <li key={a.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:gap-4">
                    <div className="w-40 flex-shrink-0 text-xs">
                      <p className="font-medium text-ink">{a.page_name ?? nameOf(a.competitor_id)}</p>
                      <p className="text-taupe-500">Since {a.started_at ? dayLabel(a.started_at.slice(0, 10)) : '—'}</p>
                    </div>
                    <div className="min-w-0 flex-1 text-sm">
                      {a.title && <p className="font-medium text-ink">{a.title}</p>}
                      {a.body && <p className="line-clamp-3 text-umber-700">{a.body}</p>}
                      {a.platforms?.length ? <p className="mt-1 text-[11px] text-taupe-500">{a.platforms.join(' · ')}</p> : null}
                    </div>
                    {a.snapshot_url && <a href={a.snapshot_url} target="_blank" rel="noreferrer" className="btn-ghost btn-sm self-start"><ExternalLink className="h-3.5 w-3.5" /> View</a>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {editing && <EditCompetitor clientId={clientId} initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload() }} />}
    </div>
  )
}

function ListBlock({ title, items, highlight }: { title: string; items: string[]; highlight?: boolean }) {
  if (!items?.length) return null
  return (
    <div className={cn(highlight && 'rounded-xl bg-brand-50 p-3')}>
      <p className="section-title !mb-1">{title}</p>
      <ul className="space-y-1 text-sm text-umber-700">{items.map((x, i) => <li key={i}>• {x}</li>)}</ul>
    </div>
  )
}

function EditCompetitor({ clientId, initial, onClose, onSaved }: { clientId: string; initial: Partial<Competitor>; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [name, setName] = useState(initial.name ?? '')
  const [page, setPage] = useState(initial.facebook_page ?? '')
  const [notes, setNotes] = useState(initial.notes ?? '')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      if (initial.id) await send(`/api/competitors/${initial.id}`, 'PATCH', { name, facebook_page: page, notes })
      else await send('/api/competitors', 'POST', { client_id: clientId, name, facebook_page: page, notes })
      toast.success('Saved')
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save')
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal isOpen onClose={onClose} title={initial.id ? `Edit ${initial.name}` : 'Add competitor'} size="lg">
      <div className="space-y-3">
        <label className="block"><span className="label">Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. Brand X Dubai" /></label>
        <label className="block"><span className="label">Facebook page <span className="font-normal text-taupe-500">(link, @handle or page ID)</span></span><input className="input" value={page} onChange={(e) => setPage(e.target.value)} maxLength={300} placeholder="https://facebook.com/brandx" /></label>
        <label className="block"><span className="label">Notes <span className="font-normal text-taupe-500">(what you’ve seen — goes into the weekly summary)</span></span><textarea className="input" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={3000} /></label>
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving || !name.trim()}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save</button>
        </div>
      </div>
    </Modal>
  )
}
