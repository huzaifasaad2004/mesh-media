'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useSearchParams } from 'next/navigation'
import {
  ArrowLeft, Check, CheckCheck, ChevronDown, ClipboardList, Film, Loader2, Pencil, RefreshCw, RotateCcw, Sparkles, Trash2, Wand2, X,
} from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { CONTENT_PLATFORMS, DELIVERABLE_LABEL, PLATFORM_LABEL, type ContentPlatform, type DeliverableType } from '@/lib/deliverables'
import { DISPLAY, ErrorBar, StudioHeader, dayLabel, monthName, send } from '@/components/studio/shared'
import { cn } from '@/lib/utils'

type Item = {
  id: string; position: number; deliverable_type: DeliverableType; platform: ContentPlatform | null; suggested_date: string | null; post_time: string | null
  title: string; hook: string | null; outline: string | null; shot_list: string[]; caption: string | null; angle: string | null; season_key: string | null
  status: 'proposed' | 'approved' | 'discarded' | 'created'; task_id: string | null; content_item_id: string | null; edited: boolean
}
type Remaining = { deliverable_type: DeliverableType; target: number; have: number; remaining: number }
type Payload = {
  plan: {
    id: string; client_id: string; month: string; status: string; brief: string | null; season_keys: string[]; company_name: string | null
    grounding: { package_name: string | null; notes: number; kb: string[]; insights: string | null; best_time: string | null }
  }
  items: Item[]
  remaining: Remaining[]
  seasons: { key: string; name: string; dates: string; estimate: boolean; applied: boolean; summary: string }[]
  roles: string[]
  can_edit: boolean
}
type Person = { id: string; full_name: string | null; email: string | null; role: string }
type Preview = { count: number; roles: string[]; tasks: { title: string; due_date: string; assignee_name: string | null }[]; by_person: { id: string | null; name: string; count: number }[] }

const STATUS_TONE: Record<Item['status'], string> = {
  proposed: 'bg-paper-100 text-umber-700', approved: 'bg-green-50 text-green-700', discarded: 'bg-red-50 text-red-600', created: 'bg-brand-50 text-brand-700',
}
const STATUS_LABEL: Record<Item['status'], string> = { proposed: 'Idea', approved: 'Approved', discarded: 'Discarded', created: 'Task created' }
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`

export default function PlanEditor() {
  const { id } = useParams<{ id: string }>()
  const params = useSearchParams()
  const toast = useToast()
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | DeliverableType>('all')
  const [statusFilter, setStatusFilter] = useState<'live' | 'approved' | 'proposed' | 'discarded' | 'created'>('live')
  const [editing, setEditing] = useState<Item | null>(null)
  const [busyItem, setBusyItem] = useState<string | null>(null)
  const [applying, setApplying] = useState<string | null>(null)
  const [tasksOpen, setTasksOpen] = useState(false)
  const [showWhy, setShowWhy] = useState(false)
  const autoStarted = useRef(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/content-plans/${id}`, { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Couldn’t load the plan')
      setData(body)
      setError(null)
      return body as Payload
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load the plan')
      return null
    }
  }, [id])
  useEffect(() => { load() }, [load])

  const remainingTotal = (data?.remaining ?? []).reduce((s, r) => s + r.remaining, 0)
  const targetTotal = (data?.remaining ?? []).reduce((s, r) => s + r.target, 0)

  // Draft chunk by chunk until the package is covered.
  const generate = useCallback(async () => {
    setGenerating(true)
    setGenError(null)
    try {
      for (let guard = 0; guard < 12; guard++) {
        const res = await send<{ added: Item[]; remaining: Remaining[]; remaining_total: number }>(`/api/content-plans/${id}/generate`, 'POST')
        setData((d) => (d ? { ...d, items: [...d.items, ...res.added], remaining: res.remaining } : d))
        if (!res.remaining_total || !res.added.length) break
      }
    } catch (e) {
      setGenError(e instanceof Error ? e.message : 'Aether stopped — try again')
    } finally {
      setGenerating(false)
    }
  }, [id])

  useEffect(() => {
    if (!data || autoStarted.current || !data.can_edit) return
    if (params?.get('generate') === '1' && remainingTotal > 0) {
      autoStarted.current = true
      window.history.replaceState(null, '', window.location.pathname)
      generate()
    }
  }, [data, params, remainingTotal, generate])

  const items = data?.items ?? []
  const visible = useMemo(() => items
    .filter((i) => filter === 'all' || i.deliverable_type === filter)
    .filter((i) => (statusFilter === 'live' ? i.status !== 'discarded' : i.status === statusFilter))
    .sort((a, b) => (a.suggested_date ?? '9999').localeCompare(b.suggested_date ?? '9999') || a.position - b.position), [items, filter, statusFilter])
  const counts = useMemo(() => {
    const c: Record<string, number> = { proposed: 0, approved: 0, discarded: 0, created: 0 }
    for (const i of items) c[i.status] = (c[i.status] ?? 0) + 1
    return c
  }, [items])
  const types = Array.from(new Set(items.map((i) => i.deliverable_type)))

  const replaceItem = (next: Item) => setData((d) => (d ? { ...d, items: d.items.map((i) => (i.id === next.id ? next : i)) } : d))

  async function patch(item: Item, body: Record<string, unknown>, quiet = false) {
    setBusyItem(item.id)
    try {
      const next = await send<Item>(`/api/content-plans/${id}/items/${item.id}`, 'PATCH', body)
      replaceItem(next)
      if (!quiet) toast.success('Saved')
      return true
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save')
      return false
    } finally {
      setBusyItem(null)
    }
  }

  async function regenerate(item: Item) {
    const note = window.prompt('Anything Aether should change? (optional)', '') ?? null
    if (note === null) return
    setBusyItem(item.id)
    try {
      replaceItem(await send<Item>(`/api/content-plans/${id}/items/${item.id}/regenerate`, 'POST', { note }))
      toast.success('New idea drafted')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t redo it')
    } finally {
      setBusyItem(null)
    }
  }

  async function bulk(action: 'approve_all' | 'discard_proposed' | 'restore_discarded') {
    try {
      const r = await send<{ changed: number }>(`/api/content-plans/${id}/items`, 'POST', { action })
      toast.success(`${r.changed} idea${r.changed === 1 ? '' : 's'} updated`)
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t update')
    }
  }

  async function applySeason(key: string, name: string) {
    setApplying(key)
    try {
      const r = await send<Payload & { replaced: number }>(`/api/content-plans/${id}/apply-season`, 'POST', { season_key: key })
      setData(r)
      toast.success(r.replaced ? `${r.replaced} ideas re-angled for ${name}` : `${name} added — new ideas will include it`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t apply it')
    } finally {
      setApplying(null)
    }
  }

  if (error && !data) {
    return <div><StudioHeader title="Monthly content plan" /><ErrorBar message={error} onRetry={load} /></div>
  }
  if (!data) {
    return (
      <div>
        <StudioHeader title="Monthly content plan" />
        <div className="space-y-3">{[0, 1, 2, 3].map((i) => <div key={i} className="card h-36 animate-pulse bg-paper-100" />)}</div>
      </div>
    )
  }

  const { plan } = data
  const drafted = targetTotal - remainingTotal
  const canEdit = data.can_edit

  return (
    <div className="pb-24">
      <StudioHeader
        title={`${plan.company_name ?? 'Client'} · ${monthName(plan.month)}`}
        subtitle={plan.grounding.package_name ? `Planned against “${plan.grounding.package_name}”.` : undefined}
        actions={<Link href={`/studio?client=${plan.client_id}`} className="btn-ghost btn-sm"><ArrowLeft className="h-3.5 w-3.5" /> All plans</Link>}
      />

      {/* Progress / generation */}
      {(generating || remainingTotal > 0) && (
        <div className="card mb-5 overflow-hidden">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full" style={{ background: 'rgba(43,214,214,0.14)', color: '#1E8C8C' }}>
              {generating ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{generating ? `Aether is drafting… ${drafted} of ${targetTotal} ideas` : `${drafted} of ${targetTotal} ideas drafted`}</p>
              <p className="text-xs text-taupe-500">{generating ? 'About 15 seconds per batch of 14. You can review the first ideas while the rest arrive.' : genError ?? 'Some ideas still to draft for this package.'}</p>
              <div className="mt-2 h-1.5 rounded-full bg-paper-200"><div className="h-1.5 rounded-full bg-brand-600 transition-all" style={{ width: `${targetTotal ? (drafted / targetTotal) * 100 : 0}%` }} /></div>
            </div>
            {!generating && canEdit && remainingTotal > 0 && (
              <button className="btn-primary btn-sm" onClick={generate}><Wand2 className="h-3.5 w-3.5" /> {drafted ? 'Draft the rest' : 'Draft ideas'}</button>
            )}
          </div>
        </div>
      )}

      {/* Seasons + why */}
      <div className="mb-5 grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="card p-4 lg:col-span-2">
          <p className="section-title">Occasions this month</p>
          {data.seasons.length === 0 ? <p className="text-sm text-taupe-500">No big UAE occasions in {monthName(plan.month)}.</p> : (
            <div className="flex flex-wrap gap-2">
              {data.seasons.map((s) => (
                <div key={s.key} className={cn('flex items-center gap-2 rounded-xl border px-3 py-2', s.applied ? 'border-brand-200 bg-brand-50' : 'border-sand-300 bg-paper-50')}>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{s.name}</p>
                    <p className="text-[11px] text-taupe-500">{s.dates}{s.estimate ? ' · est.' : ''}</p>
                  </div>
                  {canEdit && (
                    <button className={cn('btn-sm', s.applied ? 'btn-ghost' : 'btn-secondary')} disabled={!!applying || generating} onClick={() => applySeason(s.key, s.name)} title={s.summary}>
                      {applying === s.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />} {s.applied ? 'Re-apply' : 'Apply'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="mt-2 text-[11px] text-taupe-500">Apply re-angles up to a third of the untouched ideas for that occasion. Approved and edited ideas are never changed.</p>
        </div>
        <div className="card p-4">
          <button className="flex w-full items-center justify-between text-left" onClick={() => setShowWhy((v) => !v)} aria-expanded={showWhy}>
            <span className="section-title !mb-0">What Aether used</span><ChevronDown className={cn('h-4 w-4 text-taupe-500 transition-transform', showWhy && 'rotate-180')} />
          </button>
          <ul className="mt-2 space-y-1 text-xs text-taupe-600">
            <li>• Client record + {plan.grounding.notes} recent notes</li>
            <li>• {plan.grounding.kb.length ? `Knowledge base: ${plan.grounding.kb.join(', ')}` : 'No knowledge-base articles mention them'}</li>
            <li>• Best posting time: {plan.grounding.best_time ?? '19:00'} (Dubai)</li>
            {plan.brief && <li>• Your brief: “{plan.brief}”</li>}
          </ul>
          {showWhy && plan.grounding.insights && <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-paper-50 p-2 font-sans text-[11px] text-taupe-600">{plan.grounding.insights}</pre>}
        </div>
      </div>

      {/* Filters */}
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {(['live', 'proposed', 'approved', 'created', 'discarded'] as const).map((s) => (
            <button key={s} onClick={() => setStatusFilter(s)} aria-pressed={statusFilter === s}
              className={cn('rounded-full px-3 py-1 text-xs font-medium', statusFilter === s ? 'bg-ink text-paper-100' : 'bg-paper-100 text-umber-700 hover:bg-paper-200')}>
              {s === 'live' ? `All (${items.length - counts.discarded})` : `${STATUS_LABEL[s]} (${counts[s] ?? 0})`}
            </button>
          ))}
          {types.length > 1 && (
            <select className="input !w-auto !py-1 text-xs" value={filter} onChange={(e) => setFilter(e.target.value as any)} aria-label="Deliverable type">
              <option value="all">Every type</option>
              {types.map((t) => <option key={t} value={t}>{DELIVERABLE_LABEL[t].many}</option>)}
            </select>
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-1.5">
            {counts.proposed > 0 && <button className="btn-secondary btn-sm" onClick={() => bulk('approve_all')}><CheckCheck className="h-3.5 w-3.5" /> Approve all ideas</button>}
            {counts.discarded > 0 && statusFilter === 'discarded' && <button className="btn-ghost btn-sm" onClick={() => bulk('restore_discarded')}><RotateCcw className="h-3.5 w-3.5" /> Restore all</button>}
          </div>
        )}
      </div>

      {items.length === 0 && !generating ? (
        <div className="card"><EmptyState icon={Sparkles} title="No ideas yet" helper="Press “Draft ideas” and Aether will plan the month." /></div>
      ) : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {visible.map((item) => (
            <IdeaCard key={item.id} item={item} busy={busyItem === item.id} canEdit={canEdit} seasonName={data.seasons.find((s) => s.key === item.season_key)?.name ?? null}
              onApprove={() => patch(item, { status: item.status === 'approved' ? 'proposed' : 'approved' }, true)}
              onDiscard={() => patch(item, { status: item.status === 'discarded' ? 'proposed' : 'discarded' }, true)}
              onEdit={() => setEditing(item)} onRegenerate={() => regenerate(item)} />
          ))}
          {generating && [0, 1].map((i) => <div key={`g${i}`} className="card h-48 animate-pulse bg-paper-100" />)}
        </div>
      )}

      {/* Sticky create bar */}
      {canEdit && counts.approved > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-sand-300 bg-paper-100/95 px-4 py-3 backdrop-blur lg:left-60" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 0.75rem)' }}>
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
            <p className="text-sm text-umber-700"><span className="text-2xl tabular-nums text-ink" style={DISPLAY}>{counts.approved}</span> approved idea{counts.approved === 1 ? '' : 's'} ready</p>
            <button className="btn-primary" onClick={() => setTasksOpen(true)}><ClipboardList className="h-4 w-4" /> Create tasks</button>
          </div>
        </div>
      )}

      {editing && <EditIdea item={editing} onClose={() => setEditing(null)} onSave={async (body) => { if (await patch(editing, body)) setEditing(null) }} />}
      {tasksOpen && <CreateTasks planId={id} roles={data.roles} approved={counts.approved} onClose={() => setTasksOpen(false)} onDone={async () => { setTasksOpen(false); await load() }} />}
    </div>
  )
}

function IdeaCard({ item, busy, canEdit, seasonName, onApprove, onDiscard, onEdit, onRegenerate }: {
  item: Item; busy: boolean; canEdit: boolean; seasonName: string | null
  onApprove: () => void; onDiscard: () => void; onEdit: () => void; onRegenerate: () => void
}) {
  const [open, setOpen] = useState(false)
  const locked = item.status === 'created'
  return (
    <article className={cn('card flex flex-col p-4 transition-opacity', item.status === 'discarded' && 'opacity-60', item.status === 'approved' && 'ring-1 ring-green-200', busy && 'opacity-70')}>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="font-semibold uppercase tracking-wide text-taupe-500">{dayLabel(item.suggested_date)}{item.post_time ? ` · ${item.post_time}` : ''}</span>
        <span className="badge bg-paper-100 text-umber-700">{DELIVERABLE_LABEL[item.deliverable_type].one}</span>
        {item.platform && <span className="badge bg-paper-100 text-umber-700">{PLATFORM_LABEL[item.platform]}</span>}
        {seasonName && <span className="badge bg-brand-50 text-brand-700">{seasonName}</span>}
        <span className={cn('badge ml-auto', STATUS_TONE[item.status])}>{STATUS_LABEL[item.status]}</span>
      </div>
      <h3 className="mt-2 text-xl leading-snug text-ink" style={DISPLAY}>{item.title}</h3>
      {item.hook && <p className="mt-1 border-l-2 border-brand-600 pl-2 text-sm italic text-umber-700">“{item.hook}”</p>}
      {item.angle && <p className="mt-1 text-[11px] uppercase tracking-wide text-taupe-500">{item.angle}</p>}

      <button className="mt-2 inline-flex items-center gap-1 self-start text-xs font-medium text-brand-700" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? 'Hide' : 'Script, shots & caption'} <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-2 space-y-3 text-sm">
          {item.outline && <div><p className="section-title !mb-1">Outline</p><p className="whitespace-pre-line text-umber-700">{item.outline}</p></div>}
          {item.shot_list.length > 0 && (
            <div><p className="section-title !mb-1">Shot list</p>
              <ul className="space-y-0.5 text-umber-700">{item.shot_list.map((s, i) => <li key={i} className="flex gap-1.5"><Film className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-taupe-500" />{s}</li>)}</ul>
            </div>
          )}
          {item.caption && <div><p className="section-title !mb-1">Caption</p><p className="whitespace-pre-line rounded-lg bg-paper-50 p-2 text-umber-700">{item.caption}</p></div>}
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3">
        {locked ? (
          <Link href={item.task_id ? `/tasks?task=${item.task_id}` : '/tasks'} className="btn-secondary btn-sm"><ClipboardList className="h-3.5 w-3.5" /> Open task</Link>
        ) : canEdit ? (
          <>
            {item.status !== 'discarded' && (
              <button className={cn('btn-sm', item.status === 'approved' ? 'btn-secondary' : 'btn-primary')} onClick={onApprove} disabled={busy}>
                {item.status === 'approved' ? <><X className="h-3.5 w-3.5" /> Unapprove</> : <><Check className="h-3.5 w-3.5" /> Approve</>}
              </button>
            )}
            {item.status !== 'discarded' && <button className="btn-ghost btn-sm" onClick={onEdit} disabled={busy}><Pencil className="h-3.5 w-3.5" /> Edit</button>}
            {item.status !== 'discarded' && <button className="btn-ghost btn-sm" onClick={onRegenerate} disabled={busy}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Regenerate</button>}
            <button className="btn-ghost btn-sm ml-auto" onClick={onDiscard} disabled={busy} aria-label={item.status === 'discarded' ? 'Restore' : 'Discard'}>
              {item.status === 'discarded' ? <><RotateCcw className="h-3.5 w-3.5" /> Restore</> : <Trash2 className="h-3.5 w-3.5" />}
            </button>
          </>
        ) : null}
      </div>
    </article>
  )
}

function EditIdea({ item, onClose, onSave }: { item: Item; onClose: () => void; onSave: (body: Record<string, unknown>) => Promise<void> }) {
  const [f, setF] = useState({
    title: item.title, hook: item.hook ?? '', outline: item.outline ?? '', shot_list: item.shot_list.join('\n'), caption: item.caption ?? '',
    platform: item.platform ?? '', suggested_date: item.suggested_date ?? '', post_time: item.post_time ?? '', angle: item.angle ?? '',
  })
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))
  return (
    <Modal isOpen onClose={onClose} title="Edit idea" size="xl">
      <div className="space-y-3">
        <label className="block"><span className="label">Working title</span><input className="input" value={f.title} onChange={set('title')} maxLength={120} /></label>
        <label className="block"><span className="label">Hook</span><input className="input" value={f.hook} onChange={set('hook')} maxLength={300} /></label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label><span className="label">Post date</span><input className="input" type="date" value={f.suggested_date} onChange={set('suggested_date')} /></label>
          <label><span className="label">Time (Dubai)</span><input className="input" type="time" value={f.post_time} onChange={set('post_time')} /></label>
          <label><span className="label">Platform</span>
            <select className="input" value={f.platform} onChange={set('platform')}>
              <option value="">—</option>
              {CONTENT_PLATFORMS.map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
            </select>
          </label>
        </div>
        <label className="block"><span className="label">Outline / script</span><textarea className="input" rows={5} value={f.outline} onChange={set('outline')} maxLength={3000} /></label>
        <label className="block"><span className="label">Shot list <span className="font-normal text-taupe-500">(one per line)</span></span><textarea className="input" rows={4} value={f.shot_list} onChange={set('shot_list')} /></label>
        <label className="block"><span className="label">Caption</span><textarea className="input" rows={4} value={f.caption} onChange={set('caption')} maxLength={2200} /></label>
        <label className="block"><span className="label">Angle / pillar</span><input className="input" value={f.angle} onChange={set('angle')} maxLength={60} /></label>
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={saving || !f.title.trim()} onClick={async () => {
            setSaving(true)
            await onSave({ ...f, shot_list: f.shot_list.split('\n'), platform: f.platform || null, suggested_date: f.suggested_date || null, post_time: f.post_time || null })
            setSaving(false)
          }}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save</button>
        </div>
      </div>
    </Modal>
  )
}

function CreateTasks({ planId, roles, approved, onClose, onDone }: { planId: string; roles: string[]; approved: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [people, setPeople] = useState<Person[]>([])
  const [rolePeople, setRolePeople] = useState<Record<string, string[]>>({})
  const [visibility, setVisibility] = useState<'team' | 'managers'>('team')
  const [drafts, setDrafts] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'create' | null>(null)
  const [key] = useState(newKey)

  useEffect(() => {
    fetch('/api/profiles').then((r) => r.json()).then((list) => Array.isArray(list) && setPeople(list.filter((p: Person) => ['owner', 'admin', 'manager', 'member', 'contractor'].includes(p.role)))).catch(() => {})
  }, [])

  const body = () => ({ role_people: rolePeople, visibility, make_drafts: drafts })
  const neededRoles = preview?.roles ?? roles

  const toggle = (role: string, pid: string) => {
    setPreview(null)
    setRolePeople((r) => {
      const cur = r[role] ?? []
      return { ...r, [role]: cur.includes(pid) ? cur.filter((x) => x !== pid) : [...cur, pid] }
    })
  }

  async function runPreview() {
    setBusy('preview')
    try { setPreview(await send<Preview>(`/api/content-plans/${planId}/tasks`, 'POST', { ...body(), preview: true })) } catch (e) { toast.error(e instanceof Error ? e.message : 'Couldn’t lay it out') } finally { setBusy(null) }
  }
  async function create() {
    setBusy('create')
    try {
      const r = await send<{ created: number; drafts: number }>(`/api/content-plans/${planId}/tasks`, 'POST', body(), { 'Idempotency-Key': key })
      toast.success(`${r.created} tasks created${r.drafts ? ` · ${r.drafts} planned posts on the calendar` : ''}`)
      onDone()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Couldn’t create the tasks') } finally { setBusy(null) }
  }

  useEffect(() => { runPreview() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Modal isOpen onClose={onClose} title={`Create ${approved} task${approved === 1 ? '' : 's'}`} size="xl">
      <div className="space-y-4">
        <p className="text-sm text-taupe-600">Each approved idea becomes a task with its hook, script, shot list and caption, due a few working days before its post date (Mon–Fri). Pick who does what — work is shared round-robin.</p>
        {neededRoles.map((role) => (
          <div key={role}>
            <span className="label">{role}s</span>
            <div className="flex flex-wrap gap-1.5">
              {people.map((p) => {
                const on = (rolePeople[role] ?? []).includes(p.id)
                return (
                  <button key={p.id} type="button" onClick={() => toggle(role, p.id)} aria-pressed={on}
                    className={cn('rounded-full border px-3 py-1 text-xs', on ? 'border-brand-600 bg-brand-600 text-paper-100' : 'border-sand-300 bg-white text-umber-700 hover:bg-paper-50')}>
                    {p.full_name ?? p.email}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
          <label className="flex items-center gap-2 text-sm text-umber-700"><input type="checkbox" checked={drafts} onChange={(e) => setDrafts(e.target.checked)} /> Also put them on the content calendar as “Planned” placeholders</label>
          <label className="flex items-center gap-2 text-sm text-umber-700"><input type="checkbox" checked={visibility === 'managers'} onChange={(e) => { setVisibility(e.target.checked ? 'managers' : 'team'); setPreview(null) }} /> Managers-only tasks</label>
        </div>

        <div className="rounded-xl border border-sand-300 bg-paper-50 p-3">
          {busy === 'preview' ? <div className="h-24 animate-pulse rounded-lg bg-paper-100" /> : preview ? (
            <>
              <div className="flex flex-wrap gap-2">
                {preview.by_person.map((p) => <span key={p.id ?? 'none'} className="badge bg-white text-umber-700">{p.name}: {p.count}</span>)}
              </div>
              <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto text-xs">
                {preview.tasks.map((t, i) => (
                  <li key={i} className="flex justify-between gap-2"><span className="truncate text-umber-700">{t.title}</span><span className="flex-shrink-0 tabular-nums text-taupe-500">{dayLabel(t.due_date)}{t.assignee_name ? ` · ${t.assignee_name}` : ''}</span></li>
                ))}
              </ul>
            </>
          ) : <button className="btn-secondary btn-sm" onClick={runPreview}>Preview the tasks</button>}
        </div>

        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={create} disabled={!!busy}>{busy === 'create' && <Loader2 className="h-4 w-4 animate-spin" />} Create {approved} task{approved === 1 ? '' : 's'}</button>
        </div>
      </div>
    </Modal>
  )
}
