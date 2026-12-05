'use client'

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Circle, AlertTriangle, XCircle, MinusCircle, RotateCcw, Loader2, CalendarPlus, Rocket, X } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { DELIVERABLE_TYPES, deliverableLabel } from '@/lib/deliverables'

type StepStatus = 'pending' | 'done' | 'skipped' | 'needs_review' | 'failed'
type Step = { key: string; label: string; status: StepStatus; detail: string; at: string | null }
type PlanLine = { line: number; description: string; monthly: boolean; matches: { deliverable_type: string; quantity: number }[]; confidence: 'high' | 'medium' | 'low'; note: string | null }
type Onboarding = {
  id: string; quotation_id: string; status: 'running' | 'needs_review' | 'done' | 'failed'
  quote: { quote_number: string | null; total: number; subject: string | null } | null
  steps: Step[]
  plan: { lines: PlanLine[]; items: { deliverable_type: string; quantity: number }[]; monthly_fee: number | null; reasons: string[] }
  task_month: string | null; task_count: number | null
  kickoff_slots: { start: string; end: string; label: string }[]; kickoff_meeting_id: string | null
  account_manager_id: string | null; last_error: string | null; created_at: string; completed_at: string | null; running: boolean
}
type Data = {
  onboardings: Onboarding[]
  client: { id: string; company_name: string; email: string | null; account_manager_id: string | null } | null
  team: { id: string; name: string }[]
  roles: string[]
  not_started: { id: string; quote_number: string | null; total: number; decided_at: string | null }[]
}

const ICON: Record<StepStatus, JSX.Element> = {
  done: <CheckCircle2 className="w-4 h-4 text-emerald-600" />,
  skipped: <MinusCircle className="w-4 h-4 text-gray-400" />,
  needs_review: <AlertTriangle className="w-4 h-4 text-amber-600" />,
  failed: <XCircle className="w-4 h-4 text-red-600" />,
  pending: <Circle className="w-4 h-4 text-gray-300" />,
}
const STATUS: Record<Onboarding['status'], { label: string; cls: string }> = {
  done: { label: 'Done', cls: 'bg-emerald-50 text-emerald-700' },
  needs_review: { label: 'Needs your review', cls: 'bg-amber-50 text-amber-700' },
  failed: { label: 'Something failed', cls: 'bg-red-50 text-red-700' },
  running: { label: 'Running', cls: 'bg-paper-100 text-taupe-600' },
}
const aed = (n: number) => `AED ${n.toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** "Onboarding" checklist for quote-accepted onboarding (managers). */
export default function QuoteOnboardingCard({ clientId }: { clientId: string }) {
  const toast = useToast()
  const [data, setData] = useState<Data | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [review, setReview] = useState<Onboarding | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/clients/${clientId}/quote-onboarding`, { cache: 'no-store' })
    const d = await res.json().catch(() => null)
    setData(res.ok && d ? d : { onboardings: [], client: null, team: [], roles: [], not_started: [] })
  }, [clientId])
  useEffect(() => { load() }, [load])

  const act = async (id: string, body: Record<string, unknown>, ok: string) => {
    setBusy(`${id}:${body.action}`)
    const res = await fetch(`/api/quote-onboarding/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(d.error ?? 'Something went wrong'); return false }
    toast.success(ok); await load(); return true
  }
  const start = async (quotationId: string) => {
    setBusy(`start:${quotationId}`)
    const res = await fetch(`/api/clients/${clientId}/quote-onboarding`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quotation_id: quotationId }) })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) toast.error(d.error ?? 'Could not start'); else { toast.success('Onboarding started'); load() }
  }

  if (!data) return <div id="onboarding" className="card p-5"><div className="h-4 w-32 bg-gray-100 rounded animate-pulse mb-3" /><div className="space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-3 bg-gray-100 rounded animate-pulse" />)}</div></div>
  if (!data.onboardings.length && !data.not_started.length) return null

  return (
    <div id="onboarding" className="card p-5 scroll-mt-20">
      <h3 className="flex items-center gap-2 mb-3"><Rocket className="w-4 h-4 text-gray-400" /> Onboarding</h3>
      <div className="space-y-5">
        {data.onboardings.map((o) => {
          const kickoff = o.steps.find((s) => s.key === 'kickoff')
          return (
            <div key={o.id}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <p className="text-xs text-gray-500 min-w-0 truncate">{o.quote?.quote_number ?? 'Quote'}{o.quote ? ` · ${aed(o.quote.total)}` : ''}</p>
                <span className={`badge text-[10px] ${STATUS[o.status].cls}`}>{o.running ? 'Working…' : STATUS[o.status].label}</span>
              </div>
              <ul className="space-y-2">
                {o.steps.map((s) => (
                  <li key={s.key} className="flex items-start gap-2">
                    <span className="mt-0.5 shrink-0">{ICON[s.status] ?? ICON.pending}</span>
                    <div className="min-w-0">
                      <p className="text-sm text-gray-800">{s.label}</p>
                      {s.detail && <p className="text-xs text-gray-500 break-words">{s.detail}</p>}
                    </div>
                  </li>
                ))}
              </ul>

              {o.kickoff_slots.length > 0 && kickoff?.status !== 'done' && (
                <div className="mt-3">
                  <p className="text-xs font-medium text-gray-600 mb-1.5">Book the kickoff (sends the invite)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {o.kickoff_slots.map((sl) => (
                      <button key={sl.start} disabled={!!busy} className="btn-secondary btn-sm"
                        onClick={() => act(o.id, { action: 'book', start: sl.start }, 'Kickoff booked')}>
                        {busy === `${o.id}:book` ? <Loader2 className="w-3 h-3 animate-spin" /> : <CalendarPlus className="w-3 h-3" />} {sl.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {o.status !== 'done' && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {o.status === 'needs_review' && <button className="btn-primary btn-sm" onClick={() => setReview(o)}>Review &amp; confirm</button>}
                  <button className="btn-ghost btn-sm" disabled={!!busy || o.running} onClick={() => act(o.id, { action: 'retry' }, 'Retried')}>
                    {busy === `${o.id}:retry` ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Retry
                  </button>
                  {o.status !== 'needs_review' && <button className="btn-ghost btn-sm" onClick={() => setReview(o)}>Adjust</button>}
                </div>
              )}
              {o.last_error && o.status === 'failed' && <p className="mt-2 text-xs text-red-600 break-words">{o.last_error}</p>}
            </div>
          )
        })}

        {data.not_started.length > 0 && (
          <div className={data.onboardings.length ? 'pt-3 border-t border-gray-100' : ''}>
            <p className="text-xs text-gray-500 mb-2">Accepted quotes not onboarded yet</p>
            {data.not_started.map((q) => (
              <div key={q.id} className="flex items-center justify-between gap-2 py-1">
                <span className="text-sm text-gray-700">{q.quote_number ?? 'Quote'} <span className="text-gray-400 tabular-nums">· {aed(q.total)}</span></span>
                <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => start(q.id)}>
                  {busy === `start:${q.id}` ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Start onboarding'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {review && data && (
        <ReviewModal o={review} data={data} onClose={() => setReview(null)}
          onConfirm={async (body) => { if (await act(review.id, { action: 'confirm', ...body }, 'Onboarding updated')) setReview(null) }} busy={busy === `${review.id}:confirm`} />
      )}
    </div>
  )
}

function ReviewModal({ o, data, onClose, onConfirm, busy }: { o: Onboarding; data: Data; onClose: () => void; onConfirm: (b: Record<string, unknown>) => void; busy: boolean }) {
  const [items, setItems] = useState(o.plan.items.length ? o.plan.items : [{ deliverable_type: 'static_post', quantity: 1 }])
  const [skipPackage, setSkipPackage] = useState(false)
  const [fee, setFee] = useState(o.plan.monthly_fee?.toString() ?? '')
  const [am, setAm] = useState(o.account_manager_id ?? data.client?.account_manager_id ?? '')
  const [people, setPeople] = useState<Record<string, string>>({})
  const [inviteEmail, setInviteEmail] = useState(data.client?.email ?? '')
  const [skipInvite, setSkipInvite] = useState(false)
  const tasksStep = o.steps.find((s) => s.key === 'tasks')
  const [tasksChoice, setTasksChoice] = useState<'default' | 'add' | 'skip'>('default')
  const field = 'w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500'

  const submit = () => {
    const body: Record<string, unknown> = { account_manager_id: am || undefined }
    if (skipPackage) body.skip_package = true
    else {
      body.items = items.filter((i) => i.quantity > 0)
      body.monthly_fee = fee === '' ? null : Number(fee)
    }
    const rp = Object.fromEntries(Object.entries(people).filter(([, v]) => v).map(([k, v]) => [k, [v]]))
    if (Object.keys(rp).length) body.role_people = rp
    if (skipInvite) body.skip_invite = true
    else if (inviteEmail.trim()) body.invite_email = inviteEmail.trim()
    if (tasksChoice === 'add') body.add_tasks_anyway = true
    if (tasksChoice === 'skip') body.skip_tasks = true
    onConfirm(body)
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true">
      <div className="bg-white w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h3>Confirm onboarding</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700" aria-label="Close"><X className="w-4 h-4" /></button>
        </div>
        {o.plan.reasons.length > 0 && (
          <div className="rounded-lg bg-amber-50 text-amber-800 text-xs p-2.5 mb-3 space-y-1">{o.plan.reasons.map((r, i) => <p key={i}>{r}</p>)}</div>
        )}
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Quote lines</p>
        <ul className="text-xs text-gray-600 mb-3 space-y-1">
          {o.plan.lines.map((l) => (
            <li key={l.line}>{l.description} → <span className="text-gray-800">{l.matches.length ? l.matches.map((m) => deliverableLabel(m.deliverable_type, m.quantity)).map((t, i) => `${l.matches[i].quantity} ${t}`).join(', ') : 'nothing recognised'}</span>{l.confidence !== 'high' && <span className="text-amber-600"> ({l.confidence})</span>}</li>
          ))}
        </ul>

        <label className="flex items-center gap-2 text-sm mb-2"><input type="checkbox" checked={skipPackage} onChange={(e) => setSkipPackage(e.target.checked)} /> No monthly package for this client</label>
        {!skipPackage && (
          <div className="space-y-2 mb-4">
            {items.map((it, i) => (
              <div key={i} className="flex gap-2">
                <select className={field} value={it.deliverable_type} onChange={(e) => setItems((p) => p.map((x, j) => (j === i ? { ...x, deliverable_type: e.target.value } : x)))}>
                  {DELIVERABLE_TYPES.map((t) => <option key={t} value={t}>{deliverableLabel(t, 2, true)}</option>)}
                </select>
                <input className={field + ' max-w-[90px] tabular-nums'} type="number" min={0} value={it.quantity} onChange={(e) => setItems((p) => p.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
                <button className="text-gray-400 hover:text-red-500 px-1" onClick={() => setItems((p) => p.filter((_, j) => j !== i))} aria-label="Remove"><X className="w-4 h-4" /></button>
              </div>
            ))}
            <button className="btn-ghost btn-sm" onClick={() => setItems((p) => [...p, { deliverable_type: 'static_post', quantity: 1 }])}>Add item</button>
            <label className="block text-sm text-gray-700">Monthly fee (AED, ex-VAT)
              <input className={field + ' mt-1 tabular-nums'} type="number" min={0} value={fee} onChange={(e) => setFee(e.target.value)} />
            </label>
          </div>
        )}

        <label className="block text-sm text-gray-700 mb-3">Account manager
          <select className={field + ' mt-1'} value={am} onChange={(e) => setAm(e.target.value)}>
            <option value="">—</option>
            {data.team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>

        {!skipPackage && data.roles.length > 0 && (
          <div className="mb-3">
            <p className="text-sm text-gray-700 mb-1">Who makes what</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {data.roles.map((r) => (
                <label key={r} className="text-xs text-gray-500">{r}
                  <select className={field + ' mt-0.5'} value={people[r] ?? ''} onChange={(e) => setPeople((p) => ({ ...p, [r]: e.target.value }))}>
                    <option value="">Auto</option>
                    {data.team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </div>
        )}

        {tasksStep?.status === 'needs_review' && (
          <div className="mb-3">
            <p className="text-sm text-gray-700 mb-1">This client already has repeating package tasks</p>
            <select className={field} value={tasksChoice} onChange={(e) => setTasksChoice(e.target.value as typeof tasksChoice)}>
              <option value="default">Decide later</option>
              <option value="add">Add this month&apos;s tasks anyway</option>
              <option value="skip">Skip — the existing tasks cover it</option>
            </select>
          </div>
        )}

        <label className="flex items-center gap-2 text-sm mb-1"><input type="checkbox" checked={skipInvite} onChange={(e) => setSkipInvite(e.target.checked)} /> Don&apos;t send a portal invite</label>
        {!skipInvite && (
          <label className="block text-sm text-gray-700 mb-4">Portal invite email
            <input className={field + ' mt-1'} type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="client@company.com" />
          </label>
        )}

        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={busy}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Confirm & continue'}</button>
        </div>
      </div>
    </div>
  )
}
