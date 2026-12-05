'use client'

import { useCallback, useEffect, useState } from 'react'
import { Plus, Check, X, Loader2, Paperclip, CalendarOff, RefreshCw, Inbox } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import LeaveRequestForm from '@/components/leave/LeaveRequestForm'
import TeamCalendar, { TYPE_COLOR } from '@/components/leave/TeamCalendar'
import { LeaveBalances, HolidaysAndPolicy } from '@/components/leave/LeaveAdmin'
import { cn, getInitials } from '@/lib/utils'
import { LEAVE_LABEL, dateRangeLabel, daysLabel, todayDubai, type LeaveRequest } from '@/lib/leaveShared'

type Person = { id: string; full_name: string | null; email: string | null; avatar_url: string | null }
type TeamRequest = LeaveRequest & { person: Person | null }
type Balance = {
  annual: { allowance: number; carried_over: number; used: number; pending: number; remaining: number }
  sick: { allowance: number; used: number; pending: number; remaining: number }
  unpaid: { used: number; pending: number }; other: { used: number; pending: number }
}
type Mine = { me: string; year: number; can_approve: boolean; can_manage: boolean; balance: Balance | null; requests: LeaveRequest[]; team_pending: TeamRequest[] }
type Tab = 'mine' | 'calendar' | 'requests' | 'balances' | 'holidays'

const STATUS_STYLE: Record<LeaveRequest['status'], string> = {
  pending: 'bg-[#F6ECD6] text-[#8a6116]',
  approved: 'bg-[#E7EFE3] text-[#3F5B3A]',
  rejected: 'bg-[#F4E0DC] text-[#8A2D22]',
  cancelled: 'bg-paper-200 text-taupe-600',
}
const n = (v: number) => Number(v.toFixed(1)).toString()

export default function LeavePage() {
  const toast = useToast()
  const [data, setData] = useState<Mine | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('mine')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/leave')
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Could not load your leave')
      setData(d)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your leave')
    }
  }, [])
  useEffect(() => { load() }, [load])

  // Deep links from notifications: /leave?tab=requests, /leave?new=1
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const t = sp.get('tab') as Tab | null
    if (t && ['mine', 'calendar', 'requests', 'balances', 'holidays'].includes(t)) setTab(t)
    if (sp.get('new') === '1') setAsking(true)
  }, [])

  const refresh = () => { load(); setRefreshKey((k) => k + 1) }

  const cancel = async (r: LeaveRequest) => {
    if (!confirm(`Cancel your ${LEAVE_LABEL[r.type].toLowerCase()} for ${dateRangeLabel(r.start_date, r.end_date)}?`)) return
    setBusy(r.id)
    const res = await fetch(`/api/leave/${r.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) return toast.error(d.error ?? 'Could not cancel')
    toast.success('Request cancelled'); refresh()
  }
  const openAttachment = async (id: string) => {
    const res = await fetch(`/api/leave/${id}/attachment`)
    const d = await res.json().catch(() => ({}))
    if (!res.ok || !d.url) return toast.error(d.error ?? 'Could not open the attachment')
    window.open(d.url, '_blank', 'noopener')
  }

  const tabs: { key: Tab; label: string; badge?: number }[] = [
    { key: 'mine', label: 'My leave' },
    { key: 'calendar', label: 'Team calendar' },
    ...(data?.can_approve ? [{ key: 'requests' as Tab, label: 'Requests', badge: data.team_pending.length }, { key: 'balances' as Tab, label: 'Balances' }] : []),
    { key: 'holidays', label: data?.can_manage ? 'Holidays & allowance' : 'Holidays' },
  ]
  const b = data?.balance

  return (
    <div>
      <div className="page-header gap-3 flex-wrap">
        <div>
          <h1>Leave</h1>
          <p className="text-taupe-600 text-sm mt-0.5">Time off, sick days and who’s away</p>
        </div>
        <button className="btn-primary" onClick={() => setAsking(true)}><Plus className="w-4 h-4" /> Request leave</button>
      </div>

      {/* Balance */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-6">
        {!data && !error ? [0, 1, 2, 3].map((i) => <div key={i} className="stat-card h-[104px] animate-pulse" />) : b ? (
          <>
            <Stat label="Annual left" value={n(b.annual.remaining)} sub={`of ${n(b.annual.allowance + b.annual.carried_over)}${b.annual.carried_over ? ` (incl. ${n(b.annual.carried_over)} carried)` : ''}`} accent />
            <Stat label="Annual used" value={n(b.annual.used)} sub={b.annual.pending ? `${n(b.annual.pending)} waiting for approval` : `in ${data?.year}`} />
            <Stat label="Sick days used" value={n(b.sick.used)} sub={`of ${n(b.sick.allowance)}`} />
            <Stat label="Unpaid & other" value={n(b.unpaid.used + b.other.used)} sub={`in ${data?.year}`} />
          </>
        ) : null}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-sand-300 mb-5 overflow-x-auto -mx-1 px-1" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            className={cn('px-3 sm:px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors inline-flex items-center gap-1.5',
              tab === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-taupe-600 hover:text-ink')}>
            {t.label}
            {!!t.badge && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-brand-600 text-paper-100 text-[10px] font-semibold inline-flex items-center justify-center">{t.badge}</span>}
          </button>
        ))}
      </div>

      {error ? (
        <div className="card px-6 py-12 text-center">
          <p className="text-sm text-umber-700">{error}</p>
          <button className="btn-secondary btn-sm mt-3" onClick={load}><RefreshCw className="w-3 h-3" /> Try again</button>
        </div>
      ) : tab === 'mine' ? (
        !data ? <ListSkeleton /> : data.requests.length === 0 ? (
          <div className="card px-6 py-14 text-center">
            <CalendarOff className="w-8 h-8 mx-auto text-sand-400" />
            <p className="mt-3 text-ink" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 22 }}>No leave booked yet</p>
            <p className="text-sm text-taupe-600 mt-1 max-w-sm mx-auto">Planning a trip, or feeling unwell? Send a request — your manager can approve it in one tap.</p>
            <button className="btn-primary mt-4" onClick={() => setAsking(true)}><Plus className="w-4 h-4" /> Request leave</button>
          </div>
        ) : (
          <ul className="card divide-y divide-paper-200 overflow-hidden">
            {data.requests.map((r) => {
              const canCancel = r.status === 'pending' || (r.status === 'approved' && r.start_date > todayDubai())
              return (
                <li key={r.id} className="px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-3">
                  <span className="hidden sm:block w-1.5 self-stretch rounded-full" style={{ background: TYPE_COLOR[r.type] }} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium text-ink">{LEAVE_LABEL[r.type]}</p>
                      <span className={cn('badge', STATUS_STYLE[r.status])}>{r.status}</span>
                    </div>
                    <p className="text-sm text-umber-700 mt-0.5">{dateRangeLabel(r.start_date, r.end_date)} · {daysLabel(Number(r.days))}{r.start_half || r.end_half ? ' (incl. half day)' : ''}</p>
                    {r.note && <p className="text-xs text-taupe-500 mt-1 line-clamp-2">{r.note}</p>}
                    {r.decision_note && <p className="text-xs mt-1 text-umber-700">Manager: “{r.decision_note}”</p>}
                  </div>
                  <div className="flex items-center gap-2 sm:justify-end">
                    {r.attachment_path && <button className="btn-ghost btn-sm" onClick={() => openAttachment(r.id)}><Paperclip className="w-3.5 h-3.5" /> Attachment</button>}
                    {canCancel && <button className="btn-secondary btn-sm" disabled={busy === r.id} onClick={() => cancel(r)}>{busy === r.id ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Cancel'}</button>}
                  </div>
                </li>
              )
            })}
          </ul>
        )
      ) : tab === 'calendar' ? (
        <TeamCalendar refreshKey={refreshKey} />
      ) : tab === 'requests' && data?.can_approve ? (
        <TeamRequests pending={data.team_pending} me={data.me} onChanged={refresh} openAttachment={openAttachment} />
      ) : tab === 'balances' && data?.can_approve ? (
        <LeaveBalances canEdit={data.can_manage} />
      ) : tab === 'holidays' ? (
        <HolidaysAndPolicy canEdit={!!data?.can_manage} />
      ) : <ListSkeleton />}

      <Modal isOpen={asking} onClose={() => setAsking(false)} title="Request leave" size="lg">
        {asking && <LeaveRequestForm remaining={b?.annual.remaining ?? null} onDone={() => { setAsking(false); toast.success('Request sent — your manager has been notified'); setTab('mine'); refresh() }} />}
      </Modal>
    </div>
  )
}

function Stat({ label, value, sub, accent }: { label: string; value: string; sub: string; accent?: boolean }) {
  return (
    <div className="stat-card">
      <p className="section-title !mb-0">{label}</p>
      <p className={cn('stat-number !text-4xl leading-none mt-1', accent ? 'text-brand-600' : 'text-ink')}>{value}</p>
      <p className="text-xs text-taupe-500 mt-1 truncate">{sub}</p>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="card divide-y divide-paper-200" aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="px-5 py-4 space-y-2">
          <div className="h-3.5 w-40 rounded bg-paper-200 animate-pulse" />
          <div className="h-3 w-64 max-w-full rounded bg-paper-100 animate-pulse" />
        </div>
      ))}
    </div>
  )
}

/** Approvers: pending requests to decide (with an optional note), then
 *  recently decided ones. */
function TeamRequests({ pending, me, onChanged, openAttachment }: { pending: TeamRequest[]; me: string; onChanged: () => void; openAttachment: (id: string) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [history, setHistory] = useState<TeamRequest[] | null>(null)

  const loadHistory = useCallback(async () => {
    const res = await fetch('/api/leave?scope=team&status=all')
    const d = await res.json().catch(() => ({}))
    setHistory(res.ok ? (d.requests ?? []).filter((r: TeamRequest) => r.status !== 'pending').slice(0, 30) : [])
  }, [])
  useEffect(() => { loadHistory() }, [loadHistory, pending])

  const decide = async (r: TeamRequest, decision: 'approve' | 'reject') => {
    setBusy(r.id)
    const res = await fetch(`/api/leave/${r.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, note: notes[r.id] ?? '' }),
    })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) return toast.error(d.error ?? 'Could not save')
    toast.success(decision === 'approve' ? 'Approved ✓' : 'Rejected')
    onChanged()
  }

  return (
    <div className="space-y-6">
      {pending.length === 0 ? (
        <div className="card px-6 py-12 text-center">
          <Inbox className="w-8 h-8 mx-auto text-sand-400" />
          <p className="mt-3 text-ink" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 22 }}>All caught up</p>
          <p className="text-sm text-taupe-600 mt-1">New leave requests show here — and on your phone with Approve / Reject buttons.</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {pending.map((r) => (
            <li key={r.id} className="card p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <Avatar p={r.person} />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-ink">{r.person?.full_name ?? r.person?.email ?? 'Team member'}{r.user_id === me ? ' (you)' : ''}</p>
                  <p className="text-sm text-umber-700 mt-0.5">
                    <span className="inline-block w-2 h-2 rounded-sm mr-1.5 align-middle" style={{ background: TYPE_COLOR[r.type] }} />
                    {LEAVE_LABEL[r.type]} · {dateRangeLabel(r.start_date, r.end_date)} · <span className="font-semibold">{daysLabel(Number(r.days))}</span>
                  </p>
                  {r.note && <p className="text-sm text-taupe-600 mt-1.5">“{r.note}”</p>}
                  {r.attachment_path && <button className="btn-ghost btn-sm mt-1 -ml-3" onClick={() => openAttachment(r.id)}><Paperclip className="w-3.5 h-3.5" /> View attachment</button>}
                </div>
              </div>
              <div className="mt-3 flex flex-col sm:flex-row gap-2">
                <input className="input flex-1" placeholder="Note for them (optional)" maxLength={1000}
                  value={notes[r.id] ?? ''} onChange={(e) => setNotes((x) => ({ ...x, [r.id]: e.target.value }))} aria-label="Note" />
                <div className="flex gap-2">
                  <button className="btn-secondary flex-1 sm:flex-none justify-center" disabled={busy === r.id} onClick={() => decide(r, 'reject')}><X className="w-4 h-4" /> Reject</button>
                  <button className="btn-primary flex-1 sm:flex-none justify-center" disabled={busy === r.id} onClick={() => decide(r, 'approve')}>
                    {busy === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Approve
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div>
        <p className="section-title">Recently decided</p>
        {!history ? <ListSkeleton /> : history.length === 0 ? <p className="text-sm text-taupe-600">Nothing decided yet.</p> : (
          <ul className="card divide-y divide-paper-200 overflow-hidden">
            {history.map((r) => (
              <li key={r.id} className="px-4 sm:px-5 py-3 flex items-center gap-3">
                <Avatar p={r.person} small />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-ink truncate"><span className="font-medium">{r.person?.full_name ?? 'Team member'}</span> · {LEAVE_LABEL[r.type]}</p>
                  <p className="text-xs text-taupe-500">{dateRangeLabel(r.start_date, r.end_date)} · {daysLabel(Number(r.days))}</p>
                </div>
                <span className={cn('badge', STATUS_STYLE[r.status])}>{r.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function Avatar({ p, small }: { p: Person | null; small?: boolean }) {
  const cls = small ? 'w-8 h-8 text-[11px]' : 'w-10 h-10 text-xs'
  return p?.avatar_url
    ? <img src={p.avatar_url} alt="" className={cn(cls, 'rounded-full object-cover flex-shrink-0')} />
    : <div className={cn(cls, 'rounded-full bg-paper-200 text-umber-700 font-semibold flex items-center justify-center flex-shrink-0')}>{getInitials(p?.full_name ?? p?.email ?? '?')}</div>
}
