'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, CalendarClock, Layers, Loader2, Pencil, Plus, Sparkles, Trash2, Users, X } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import RepeatPicker, { NO_REPEAT, repeatPayload, type RepeatDraft } from '@/components/tasks/RepeatPicker'
import { DELIVERABLE_LABELS, DELIVERABLE_TYPES, isDeliverableType } from '@/lib/taskDeliverables'
import { MAX_LINE_QUANTITY, MAX_TEMPLATE_LINES, type TemplateLine } from '@/lib/taskTemplates'

type Template = {
  id: string
  name: string
  description: string | null
  period: 'none' | 'month'
  lines: TemplateLine[]
  builtin: boolean
  roles: string[]
}
type Person = { id: string; full_name: string | null; email: string | null; role?: string | null }
type Client = { id: string; company_name: string }
type Project = { id: string; name: string; client_id: string | null }
type Preview = {
  start: string
  end: string
  label: string
  count: number
  tasks: { title: string; due_date: string; assignee_name: string | null; deliverable_type: string | null }[]
  by_person: { id: string | null; name: string; count: number }[]
}

const inputClass = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent bg-white'
const labelClass = 'block text-sm font-medium text-gray-700 mb-1'
const WORKERS = ['owner', 'admin', 'manager', 'member']

const dubaiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })
const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)
const lineLabel = (line: TemplateLine) => (isDeliverableType(line.deliverable_type) && line.title.includes('{n}') ? `${DELIVERABLE_LABELS[line.deliverable_type]}s` : line.title.replace(/\{client\}\s*·?\s*/g, '').replace(/\s*\{n\}\/\{qty\}/g, '') || line.title)

export default function TaskTemplatesPage() {
  const toast = useToast()
  const [templates, setTemplates] = useState<Template[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [forbidden, setForbidden] = useState(false)
  const [people, setPeople] = useState<Person[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [using, setUsing] = useState<Template | null>(null)
  const [editing, setEditing] = useState<Template | 'new' | null>(null)
  const [instance, setInstance] = useState(0)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/task-templates', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (res.status === 403) { setForbidden(true); return }
      if (!res.ok) throw new Error(data.error ?? 'Couldn’t load templates')
      setTemplates(Array.isArray(data) ? data : [])
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load templates')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    fetch('/api/profiles').then((r) => r.json()).then((d) => setPeople(Array.isArray(d) ? d.filter((p: Person) => !p.role || WORKERS.includes(p.role)) : [])).catch(() => {})
    fetch('/api/clients').then((r) => r.json()).then((d) => setClients(Array.isArray(d) ? d : [])).catch(() => {})
    fetch('/api/projects').then((r) => r.json()).then((d) => setProjects(Array.isArray(d) ? d : [])).catch(() => {})
  }, [load])

  const archive = async (t: Template) => {
    if (!confirm(`Remove the “${t.name}” template? Tasks already created from it stay.`)) return
    const res = await fetch(`/api/task-templates/${t.id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Template removed'); load() } else toast.error('Couldn’t remove the template')
  }

  const openUse = (t: Template) => { setUsing(t); setInstance((n) => n + 1) }
  const openEdit = (t: Template | 'new') => { setEditing(t); setInstance((n) => n + 1) }
  const duplicate = (t: Template) => openEdit({ ...t, id: '', builtin: false, name: `${t.name} (copy)` })

  if (forbidden) {
    return (
      <div className="card px-6 py-14 text-center max-w-lg mx-auto mt-10">
        <Layers className="w-8 h-8 mx-auto text-taupe-500" />
        <h1 className="font-display text-2xl text-ink mt-3">Templates are for managers</h1>
        <p className="text-sm text-taupe-500 mt-1">People who create and assign the team’s tasks use templates. Your tasks are on the Tasks page.</p>
        <Link href="/tasks" className="btn-secondary mt-4 inline-flex"><ArrowLeft className="w-4 h-4" /> Back to tasks</Link>
      </div>
    )
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <Link href="/tasks" className="text-xs text-taupe-500 hover:text-brand-700 inline-flex items-center gap-1 mb-1"><ArrowLeft className="w-3 h-3" /> Tasks</Link>
          <h1>Task templates</h1>
          <p className="text-taupe-600 text-sm mt-0.5">Make a month of work in one go — preview every task before it’s created.</p>
        </div>
        <button className="btn-primary" onClick={() => openEdit('new')}><Plus className="w-4 h-4" /> New template</button>
      </div>

      {error && (
        <div className="mb-4 px-4 py-2.5 rounded-lg text-sm flex items-center gap-3" style={{ color: 'var(--danger)', background: 'var(--danger-bg)' }}>
          <span className="flex-1">Couldn’t load templates: {error}</span>
          <button className="underline font-medium" onClick={() => { setLoading(true); load() }}>Try again</button>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => <div key={i} className="card h-44 animate-pulse bg-paper-100" />)}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {templates.map((t) => (
            <div key={t.id} className={`card p-5 flex flex-col ${t.builtin ? 'ring-1 ring-brand-200' : ''}`}>
              <div className="flex items-start gap-3">
                <span className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${t.builtin ? 'bg-brand-600 text-paper-100' : 'bg-paper-100 text-brand-700'}`}>
                  {t.builtin ? <Sparkles className="w-4 h-4" /> : <Layers className="w-4 h-4" />}
                </span>
                <div className="flex-1 min-w-0">
                  <h3 className="font-display text-xl text-ink leading-tight">{t.name}</h3>
                  <p className="text-[11px] uppercase tracking-wide text-taupe-500 mt-0.5">
                    {t.builtin ? 'Built in · ' : ''}{t.period === 'month' ? 'Spread over a month' : 'From a start date'} · {t.lines.length} {t.lines.length === 1 ? 'line' : 'lines'}
                  </p>
                </div>
              </div>
              {t.description && <p className="text-sm text-taupe-600 mt-3 line-clamp-3">{t.description}</p>}
              <div className="flex flex-wrap gap-1 mt-3">
                {t.lines.slice(0, 6).map((l, i) => <span key={i} className="text-[10px] font-medium rounded-full bg-paper-100 text-umber-700 px-2 py-0.5">{lineLabel(l)}</span>)}
                {t.lines.length > 6 && <span className="text-[10px] text-taupe-500 px-1 py-0.5">+{t.lines.length - 6} more</span>}
              </div>
              <div className="flex items-center gap-1.5 mt-auto pt-4">
                <button className="btn-primary btn-sm" onClick={() => openUse(t)}>Use template</button>
                {t.builtin ? (
                  <button className="btn-ghost btn-sm" onClick={() => duplicate(t)}>Save a copy</button>
                ) : (
                  <>
                    <button className="btn-ghost btn-sm" onClick={() => openEdit(t)} aria-label={`Edit ${t.name}`}><Pencil className="w-3.5 h-3.5" /></button>
                    <button className="btn-ghost btn-sm text-red-700" onClick={() => archive(t)} aria-label={`Remove ${t.name}`}><Trash2 className="w-3.5 h-3.5" /></button>
                  </>
                )}
              </div>
            </div>
          ))}
          {templates.length <= 1 && (
            <button onClick={() => openEdit('new')} className="card p-5 border-dashed border-2 border-sand-300 text-left hover:border-brand-300 transition-colors">
              <Plus className="w-5 h-5 text-brand-700" />
              <p className="font-display text-xl text-ink mt-2">Your own template</p>
              <p className="text-sm text-taupe-500 mt-1">E.g. “New client onboarding”: kickoff call on day 0, brand audit by day 3, first content plan by day 7.</p>
            </button>
          )}
        </div>
      )}

      <Modal isOpen={!!using} onClose={() => setUsing(null)} title={using ? `Use “${using.name}”` : ''} size="xl">
        {using && <ApplyTemplate key={instance} template={using} people={people} clients={clients} projects={projects} onDone={() => setUsing(null)} />}
      </Modal>
      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'New template' : editing && editing.id ? 'Edit template' : 'Save a copy'} size="xl">
        {editing && <TemplateEditor key={instance} initial={editing === 'new' ? null : editing} people={people} onSaved={() => { setEditing(null); load() }} />}
      </Modal>
    </div>
  )
}

/** Pick people for a role (or for the general pool). Work is shared round-robin. */
function PeoplePicker({ people, value, onChange }: { people: Person[]; value: string[]; onChange: (ids: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {people.map((p) => {
        const on = value.includes(p.id)
        return (
          <button key={p.id} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((id) => id !== p.id) : [...value, p.id])}
            className={`text-xs rounded-full px-2.5 py-1 border transition-colors ${on ? 'border-brand-500 bg-brand-50 text-brand-700 font-medium' : 'border-sand-300 text-umber-700 hover:border-brand-300'}`}>
            {p.full_name ?? p.email}
          </button>
        )
      })}
    </div>
  )
}

function ApplyTemplate({ template, people, clients, projects, onDone }: { template: Template; people: Person[]; clients: Client[]; projects: Project[]; onDone: () => void }) {
  const toast = useToast()
  const today = dubaiToday()
  const [clientId, setClientId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [month, setMonth] = useState(today.slice(0, 7))
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState('')
  const [quantities, setQuantities] = useState<Record<number, number>>(() => Object.fromEntries(template.lines.map((l, i) => [i, l.quantity])))
  const [rolePeople, setRolePeople] = useState<Record<string, string[]>>({})
  const [pool, setPool] = useState<string[]>([])
  const [visibility, setVisibility] = useState<'team' | 'managers'>('team')
  const [everyMonth, setEveryMonth] = useState(false)
  const [repeat, setRepeat] = useState<RepeatDraft>(NO_REPEAT)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)
  const [error, setError] = useState('')
  const [key, setKey] = useState(newKey)

  // Any change after a preview means the preview is out of date.
  const touch = <T,>(setter: (v: T) => void) => (v: T) => { setter(v); setPreview(null); setError('') }
  const needsPool = template.lines.some((l) => !l.assignee_id && !l.role)
  const total = Object.values(quantities).reduce((a, b) => a + (Number(b) || 0), 0)
  const clientProjects = projects.filter((p) => !clientId || !p.client_id || p.client_id === clientId)

  const body = () => ({
    template_id: template.id,
    client_id: clientId || null,
    project_id: projectId || null,
    ...(template.period === 'month' ? { month } : { start, end: end || null }),
    quantities,
    role_people: rolePeople,
    people: pool,
    visibility,
    ...(template.period === 'month' ? (everyMonth ? { repeat: true } : {}) : (repeatPayload(repeat) ? { repeat: repeatPayload(repeat) } : {})),
  })

  const runPreview = async () => {
    setBusy('preview'); setError('')
    try {
      const res = await fetch('/api/task-templates/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Couldn’t preview')
      setPreview(data)
      setKey(newKey())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t preview')
    } finally {
      setBusy(null)
    }
  }

  const apply = async () => {
    setBusy('apply'); setError('')
    try {
      const res = await fetch('/api/task-templates/apply', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body()) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Couldn’t create the tasks')
      toast.success(`Created ${data.created} tasks${data.repeat_summary ? ` · repeats ${String(data.repeat_summary).toLowerCase()}` : ''}`)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t create the tasks')
    } finally {
      setBusy(null)
    }
  }

  // Preview grouped by week for an at-a-glance spread.
  const byDay = useMemo(() => {
    const map = new Map<string, Preview['tasks']>()
    for (const t of preview?.tasks ?? []) map.set(t.due_date, [...(map.get(t.due_date) ?? []), t])
    return Array.from(map.entries())
  }, [preview])

  return (
    <div className="space-y-4">
      {template.description && <p className="text-sm text-taupe-600">{template.description}</p>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>Client</label>
          <select className={inputClass} value={clientId} onChange={(e) => { touch(setClientId)(e.target.value); setProjectId('') }}>
            <option value="">No client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.company_name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass}>Project <span className="text-taupe-500 font-normal">(optional)</span></label>
          <select className={inputClass} value={projectId} onChange={(e) => touch(setProjectId)(e.target.value)}>
            <option value="">None</option>
            {clientProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        {template.period === 'month' ? (
          <div>
            <label className={labelClass}>Month</label>
            <input type="month" className={inputClass} min={today.slice(0, 7)} value={month} onChange={(e) => touch(setMonth)(e.target.value)} />
            {month === today.slice(0, 7) && <p className="text-xs text-taupe-500 mt-1">This month: tasks are spread from today.</p>}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelClass}>Start</label>
              <input type="date" className={inputClass} min={today} value={start} onChange={(e) => touch(setStart)(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Spread until</label>
              <input type="date" className={inputClass} min={start} value={end} onChange={(e) => touch(setEnd)(e.target.value)} />
            </div>
          </div>
        )}
        <div>
          <label className={labelClass}>Who sees these tasks</label>
          <select className={inputClass} value={visibility} onChange={(e) => touch(setVisibility)(e.target.value as 'team' | 'managers')}>
            <option value="team">Team (the people assigned + managers)</option>
            <option value="managers">Managers only (+ the people assigned)</option>
          </select>
        </div>
      </div>

      <div>
        <p className={labelClass}>How many of each</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {template.lines.map((l, i) => (
            <label key={i} className="flex items-center gap-2 rounded-lg border border-sand-300 px-2.5 py-2">
              <input type="number" min={0} max={MAX_LINE_QUANTITY} value={quantities[i] ?? 0}
                onChange={(e) => touch((v: number) => setQuantities((q) => ({ ...q, [i]: v })))(Math.max(0, Math.min(MAX_LINE_QUANTITY, Number(e.target.value) || 0)))}
                className="w-14 border border-gray-200 rounded-md px-1.5 py-1 text-sm font-display text-lg text-center tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-500" />
              <span className="text-xs text-umber-700 leading-tight">{lineLabel(l)}{l.due_offset != null ? <span className="block text-taupe-500">day {l.due_offset}</span> : null}</span>
            </label>
          ))}
        </div>
        <p className="text-xs text-taupe-500 mt-1.5">{total} {total === 1 ? 'task' : 'tasks'} · lines without a set day are spread evenly over the working days (Mon–Fri).</p>
      </div>

      {(template.roles.length > 0 || needsPool) && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-gray-700 flex items-center gap-1.5"><Users className="w-4 h-4" /> Who does the work <span className="text-xs font-normal text-taupe-500">— pick one or more; work is shared in turn</span></p>
          {template.roles.map((role) => (
            <div key={role}>
              <p className="text-xs font-semibold text-umber-700 mb-1">{role}</p>
              <PeoplePicker people={people} value={rolePeople[role] ?? []} onChange={(ids) => touch((v: string[]) => setRolePeople((r) => ({ ...r, [role]: v })))(ids)} />
            </div>
          ))}
          {(needsPool || template.roles.length > 0) && (
            <div>
              <p className="text-xs font-semibold text-umber-700 mb-1">{template.roles.length ? 'Anyone else (for roles left empty)' : 'Team'}</p>
              <PeoplePicker people={people} value={pool} onChange={touch(setPool)} />
            </div>
          )}
          <p className="text-xs text-taupe-500">Nobody picked? Those tasks are created unassigned.</p>
        </div>
      )}

      <div className="rounded-lg border border-sand-300 px-3.5 py-3">
        {template.period === 'month' ? (
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={everyMonth} onChange={(e) => touch(setEveryMonth)(e.target.checked)} />
            <CalendarClock className="w-4 h-4 text-taupe-500" /> Repeat every month (next month’s set is created ~10 days ahead)
          </label>
        ) : (
          <>
            <p className="text-xs font-semibold text-umber-700 mb-1.5">Repeat this set</p>
            <RepeatPicker value={repeat} onChange={touch(setRepeat)} startDate={start} />
          </>
        )}
      </div>

      {error && <p className="text-sm" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}

      {preview ? (
        <div className="space-y-3">
          <div className="rounded-xl p-4 text-paper-100" style={{ background: 'linear-gradient(135deg, #5A0F15 0%, #7A1820 60%, #3B1C14 100%)' }}>
            <div className="flex items-end gap-3">
              <span className="font-display text-5xl leading-none tabular-nums">{preview.count}</span>
              <span className="text-sm text-paper-100/80 pb-1">tasks · {preview.label || `${fmtDay(preview.start)} – ${fmtDay(preview.end)}`}</span>
            </div>
            <div className="flex flex-wrap gap-1.5 mt-3">
              {preview.by_person.map((p) => <span key={p.id ?? 'none'} className="text-xs rounded-full bg-white/10 border border-white/15 px-2 py-0.5">{p.name} · {p.count}</span>)}
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-lg border border-sand-300 divide-y divide-paper-200">
            {byDay.map(([day, tasks]) => (
              <div key={day} className="px-3 py-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-taupe-500">{fmtDay(day)}</p>
                {tasks.map((t, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm py-0.5">
                    <span className="flex-1 min-w-0 truncate text-ink">{t.title}</span>
                    <span className="text-xs text-taupe-500 flex-shrink-0">{t.assignee_name ?? 'Unassigned'}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
            <button className="btn-ghost" onClick={() => setPreview(null)} disabled={!!busy}>Change something</button>
            <button className="btn-primary justify-center" onClick={apply} disabled={!!busy}>
              {busy === 'apply' ? <><Loader2 className="w-4 h-4 animate-spin" /> Creating…</> : `Create ${preview.count} tasks`}
            </button>
          </div>
        </div>
      ) : (
        <button className="btn-primary w-full justify-center" onClick={runPreview} disabled={!!busy || total === 0}>
          {busy === 'preview' ? <><Loader2 className="w-4 h-4 animate-spin" /> Laying it out…</> : total === 0 ? 'Set how many of each first' : `Preview ${total} tasks`}
        </button>
      )}
    </div>
  )
}

type DraftLine = { title: string; deliverable_type: string; quantity: number; priority: string; who: string; role: string; due_offset: string }
const toDraft = (l: TemplateLine): DraftLine => ({
  title: l.title,
  deliverable_type: l.deliverable_type ?? '',
  quantity: l.quantity,
  priority: l.priority,
  who: l.assignee_id ? l.assignee_id : l.role ? 'role' : '',
  role: l.role ?? '',
  due_offset: l.due_offset == null ? '' : String(l.due_offset),
})
const BLANK_LINE: DraftLine = { title: '', deliverable_type: '', quantity: 1, priority: 'medium', who: '', role: '', due_offset: '' }

function TemplateEditor({ initial, people, onSaved }: { initial: Template | null; people: Person[]; onSaved: () => void }) {
  const toast = useToast()
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [period, setPeriod] = useState<'none' | 'month'>(initial?.period ?? 'none')
  const [lines, setLines] = useState<DraftLine[]>(initial?.lines.length ? initial.lines.map(toDraft) : [{ ...BLANK_LINE }])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const setLine = (i: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  const save = async () => {
    setSaving(true); setError('')
    const payload = {
      name, description, period,
      lines: lines.map((l) => ({
        title: l.title,
        deliverable_type: l.deliverable_type || null,
        quantity: l.quantity,
        priority: l.priority,
        assignee_id: l.who && l.who !== 'role' ? l.who : null,
        role: l.who === 'role' ? l.role : null,
        due_offset: l.due_offset === '' ? null : Number(l.due_offset),
      })),
    }
    try {
      const editingId = initial?.id && !initial.builtin ? initial.id : ''
      const res = await fetch(editingId ? `/api/task-templates/${editingId}` : '/api/task-templates', {
        method: editingId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Couldn’t save')
      toast.success('Template saved')
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>Name *</label>
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="New client onboarding" />
        </div>
        <div>
          <label className={labelClass}>Dates</label>
          <select className={inputClass} value={period} onChange={(e) => setPeriod(e.target.value as 'none' | 'month')}>
            <option value="none">From a start date</option>
            <option value="month">Spread over a chosen month</option>
          </select>
        </div>
      </div>
      <div>
        <label className={labelClass}>Description</label>
        <textarea className={inputClass} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="When to use it" />
      </div>

      <div>
        <div className="flex items-center justify-between mb-1.5">
          <p className="text-sm font-medium text-gray-700">Task lines</p>
          <p className="text-[11px] text-taupe-500">Titles can use {'{client}'}, {'{month}'}, {'{n}'} and {'{qty}'}</p>
        </div>
        <div className="space-y-2">
          {lines.map((l, i) => (
            <div key={i} className="rounded-lg border border-sand-300 p-2.5 space-y-2">
              <div className="flex gap-2">
                <input className={inputClass} value={l.title} onChange={(e) => setLine(i, { title: e.target.value })} placeholder={`e.g. {client} · Reel {n}/{qty}`} aria-label={`Line ${i + 1} title`} />
                <button type="button" className="btn-ghost btn-sm flex-shrink-0" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={lines.length === 1} aria-label={`Remove line ${i + 1}`}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <select className={inputClass} value={l.deliverable_type} onChange={(e) => setLine(i, { deliverable_type: e.target.value })} aria-label="Deliverable">
                  <option value="">Not a deliverable</option>
                  {DELIVERABLE_TYPES.map((t) => <option key={t} value={t}>{DELIVERABLE_LABELS[t]}</option>)}
                </select>
                <label className="flex items-center gap-1.5 text-xs text-taupe-600">
                  <input type="number" min={0} max={MAX_LINE_QUANTITY} className={inputClass} value={l.quantity} onChange={(e) => setLine(i, { quantity: Math.max(0, Math.min(MAX_LINE_QUANTITY, Number(e.target.value) || 0)) })} aria-label="How many" />
                  ×
                </label>
                <select className={inputClass} value={l.priority} onChange={(e) => setLine(i, { priority: e.target.value })} aria-label="Priority">
                  <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
                </select>
                <select className={inputClass} value={l.who} onChange={(e) => setLine(i, { who: e.target.value })} aria-label="Who">
                  <option value="">Picked when used</option>
                  <option value="role">A role…</option>
                  {people.map((p) => <option key={p.id} value={p.id}>{p.full_name ?? p.email}</option>)}
                </select>
                <input className={inputClass} type="number" min={0} max={365} value={l.due_offset} onChange={(e) => setLine(i, { due_offset: e.target.value })}
                  placeholder={period === 'month' ? 'Spread' : 'Day (blank = spread)'} aria-label="Due on day (blank spreads it out)" title="Due this many days after the start (blank = spread evenly)" />
              </div>
              {l.who === 'role' && (
                <input className={inputClass} value={l.role} onChange={(e) => setLine(i, { role: e.target.value })} placeholder="Role, e.g. Video editor (you pick who when using the template)" aria-label="Role" />
              )}
            </div>
          ))}
        </div>
        {lines.length < MAX_TEMPLATE_LINES && (
          <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => setLines((ls) => [...ls, { ...BLANK_LINE }])}><Plus className="w-3.5 h-3.5" /> Add a line</button>
        )}
      </div>

      {error && <p className="text-sm" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
      <button className="btn-primary w-full justify-center" onClick={save} disabled={saving || !name.trim()}>
        {saving ? 'Saving…' : 'Save template'}
      </button>
    </div>
  )
}
