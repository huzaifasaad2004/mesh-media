'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, Flame, Loader2, Lock, MessageSquare, Play, Repeat, RotateCcw, ShieldCheck, Square, Sun, Sunrise, Timer } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { burstFrom } from '@/components/tasks/confetti'
import { MY_DAY_REASON_LABELS, type MyDayReason } from '@/lib/myDay'
import { DELIVERABLE_LABELS, isDeliverableType } from '@/lib/taskDeliverables'

type MyDayTask = {
  id: string
  title: string
  status: string
  priority: string
  due_date: string | null
  client_id: string | null
  project_id: string | null
  visibility?: string | null
  deliverable_type?: string | null
  series_id?: string | null
  reason: MyDayReason
  client?: { company_name: string } | null
  comment_count?: number
  unread_comments?: number
}
type RunningTimer = { id: string; task_id: string | null; started_at: string; task?: { title: string } | null; description?: string | null }
type MyDayData = { today: string; tasks: MyDayTask[]; timer: RunningTimer | null; done_today: number; snoozed: number }

const REASONS: MyDayReason[] = ['overdue', 'today', 'in_progress', 'priority']
const REASON_TONE: Record<MyDayReason, string> = {
  overdue: 'text-red-700 bg-red-50',
  today: 'text-orange-700 bg-orange-50',
  in_progress: 'text-blue-700 bg-blue-50',
  priority: 'text-brand-700 bg-brand-50',
}
const REASON_ICON: Record<MyDayReason, typeof Sun> = { overdue: AlertCircle, today: Sun, in_progress: Timer, priority: Flame }

const clock = (secs: number) => {
  const s = Math.max(0, Math.floor(secs))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

const dueText = (due: string | null, today: string) => {
  if (!due) return null
  const days = Math.round((Date.parse(`${due.slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  if (days < 0) return days === -1 ? 'Due yesterday' : `${-days} days late`
  if (days === 0) return 'Due today'
  if (days === 1) return 'Due tomorrow'
  return `Due ${new Date(`${due.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}`
}

/** Today's work, in order: overdue → due today → in progress → high priority.
 *  Tick to finish (with a little celebration), ▶ to time it, "Tomorrow" to snooze. */
export default function MyDay({ onOpenTask, refreshKey = 0, onChanged }: { onOpenTask: (taskId: string) => void; refreshKey?: number; onChanged?: () => void }) {
  const toast = useToast()
  const [data, setData] = useState<MyDayData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [leaving, setLeaving] = useState<Set<string>>(new Set())
  const [undo, setUndo] = useState<{ task: MyDayTask; label: string; restore: () => Promise<void> } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/tasks/my-day', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Couldn’t load your day')
      setData(json)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load your day')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load, refreshKey])

  const timer = data?.timer ?? null
  useEffect(() => {
    if (!timer) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [timer])
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current) }, [])

  const showUndo = (task: MyDayTask, label: string, restore: () => Promise<void>) => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndo({ task, label, restore })
    undoTimer.current = setTimeout(() => setUndo(null), 7000)
  }

  const removeRow = (id: string) => {
    setLeaving((s) => new Set(s).add(id))
    setTimeout(() => {
      setData((d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== id) } : d))
      setLeaving((s) => { const n = new Set(s); n.delete(id); return n })
    }, 380)
  }

  const markDone = async (task: MyDayTask, button: HTMLElement | null) => {
    if (busy) return
    setBusy(task.id)
    burstFrom(button)
    removeRow(task.id)
    setData((d) => (d ? { ...d, done_today: d.done_today + 1 } : d))
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'done', expected_status: task.status }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Couldn’t mark it done')
      // Finishing what you're timing stops the clock.
      if (timer?.task_id === task.id) {
        await fetch('/api/time/timer', { method: 'PATCH' })
        setData((d) => (d ? { ...d, timer: null } : d))
      }
      showUndo(task, 'Marked done', async () => {
        await fetch(`/api/tasks/${task.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: task.status }) })
      })
      onChanged?.()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t mark it done')
      load()
    } finally {
      setBusy(null)
    }
  }

  const snooze = async (task: MyDayTask) => {
    if (busy) return
    setBusy(task.id)
    removeRow(task.id)
    try {
      const res = await fetch(`/api/tasks/${task.id}/snooze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Couldn’t snooze it')
      showUndo(task, json.due_date_moved ? 'Moved to tomorrow' : 'Snoozed until tomorrow', async () => {
        await fetch(`/api/tasks/${task.id}/snooze`, {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(json.due_date_moved ? { restore_due_date: json.previous_due_date ?? null } : {}),
        })
      })
      if (json.due_date_moved) onChanged?.()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t snooze it')
      load()
    } finally {
      setBusy(null)
    }
  }

  const toggleTimer = async (task: MyDayTask) => {
    if (busy) return
    setBusy(`timer:${task.id}`)
    const running = timer?.task_id === task.id
    try {
      const res = running
        ? await fetch('/api/time/timer', { method: 'PATCH' })
        : await fetch('/api/time/timer', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task_id: task.id, client_id: task.client_id, project_id: task.project_id, billable: true }),
        })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Couldn’t update the timer')
      setData((d) => (d ? { ...d, timer: running ? null : { ...json, task: { title: task.title } } } : d))
      setNow(Date.now())
      if (running) toast.success(`Logged ${Math.max(1, json.minutes ?? 1)} min on “${task.title}”`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t update the timer')
    } finally {
      setBusy(null)
    }
  }

  const runUndo = async () => {
    if (!undo) return
    const { restore } = undo
    setUndo(null)
    try {
      await restore()
    } finally {
      load()
      onChanged?.()
    }
  }

  const groups = useMemo(() => REASONS.map((reason) => ({ reason, items: (data?.tasks ?? []).filter((t) => t.reason === reason) })).filter((g) => g.items.length), [data])
  const left = data?.tasks.length ?? 0
  const done = data?.done_today ?? 0
  const progress = left + done ? done / (left + done) : 0
  const dateLine = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Dubai' })
  const timerTask = timer ? data?.tasks.find((t) => t.id === timer.task_id) : null

  return (
    <div className="space-y-4">
      {/* Summary band */}
      <div className="rounded-2xl p-5 sm:p-6 text-paper-100 relative overflow-hidden" style={{ background: 'linear-gradient(135deg, #5A0F15 0%, #7A1820 55%, #3B1C14 100%)' }}>
        <div className="flex items-center gap-5">
          <div className="flex-1 min-w-0">
            <p className="text-[11px] uppercase tracking-[0.18em] text-paper-100/70">{dateLine}</p>
            <p className="font-display text-5xl sm:text-6xl leading-none mt-2 tabular-nums">{loading ? '—' : left}</p>
            <p className="text-sm text-paper-100/75 mt-1.5">
              {loading ? ' ' : left ? `left for today · ${done} done` : done ? 'All clear — lovely work' : 'Nothing pressing today'}
              {data?.snoozed ? ` · ${data.snoozed} snoozed` : ''}
            </p>
          </div>
          <ProgressRing value={progress} label={`${Math.round(progress * 100)}%`} />
        </div>
        {timer && (
          <div className="mt-4 flex items-center gap-3 rounded-xl bg-white/10 border border-white/15 px-3.5 py-2.5">
            <span className="relative flex w-2.5 h-2.5"><span className="absolute inline-flex h-full w-full rounded-full bg-[#FF8A80] opacity-60 animate-ping" /><span className="relative inline-flex w-2.5 h-2.5 rounded-full bg-[#FF8A80]" /></span>
            <p className="flex-1 min-w-0 text-sm truncate">{timer.task?.title ?? timer.description ?? 'Timer running'}</p>
            <span className="font-display text-2xl tabular-nums">{clock((now - new Date(timer.started_at).getTime()) / 1000)}</span>
            <button
              onClick={() => timerTask ? toggleTimer(timerTask) : fetch('/api/time/timer', { method: 'PATCH' }).then(load)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-paper-100 text-brand-700 px-2.5 py-1.5 text-xs font-semibold hover:bg-white transition-colors"
              aria-label="Stop the timer"
            >
              <Square className="w-3 h-3 fill-current" /> Stop
            </button>
          </div>
        )}
      </div>

      {undo && (
        <div role="status" className="card px-4 py-2.5 flex items-center gap-3 text-sm">
          <Check className="w-4 h-4 text-green-700 flex-shrink-0" />
          <span className="flex-1 min-w-0 truncate"><span className="font-medium">{undo.label}</span> · {undo.task.title}</span>
          <button onClick={runUndo} className="inline-flex items-center gap-1 text-brand-700 font-medium hover:underline"><RotateCcw className="w-3.5 h-3.5" /> Undo</button>
        </div>
      )}

      {error && (
        <div className="px-4 py-2.5 rounded-lg text-sm flex items-center gap-3" style={{ color: 'var(--danger)', background: 'var(--danger-bg)' }}>
          <span className="flex-1">Couldn’t load your day: {error}</span>
          <button onClick={() => { setLoading(true); load() }} className="underline font-medium">Try again</button>
        </div>
      )}

      {loading ? (
        <div className="card divide-y divide-paper-200">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-4 animate-pulse">
              <div className="w-7 h-7 rounded-full bg-paper-200" />
              <div className="flex-1 space-y-2"><div className="h-3.5 bg-paper-200 rounded w-2/3" /><div className="h-2.5 bg-paper-100 rounded w-1/3" /></div>
              <div className="w-16 h-7 rounded-lg bg-paper-100" />
            </div>
          ))}
        </div>
      ) : !error && groups.length === 0 ? (
        <div className="card px-6 py-14 text-center">
          <Sunrise className="w-9 h-9 mx-auto text-brand-600" />
          <h3 className="font-display text-2xl text-ink mt-3">A clear day</h3>
          <p className="text-sm text-taupe-500 mt-1 max-w-sm mx-auto">
            Nothing overdue, due today, in progress or high priority on your plate.{data?.snoozed ? ' Snoozed tasks come back tomorrow.' : ' Pick something from the board, or enjoy the breathing room.'}
          </p>
        </div>
      ) : (
        groups.map((g) => {
          const Icon = REASON_ICON[g.reason]
          return (
            <section key={g.reason}>
              <div className="flex items-center gap-2 px-1 mb-2">
                <span className={`w-6 h-6 rounded-md flex items-center justify-center ${REASON_TONE[g.reason]}`}><Icon className="w-3.5 h-3.5" /></span>
                <h3 className="text-sm font-semibold text-ink">{MY_DAY_REASON_LABELS[g.reason]}</h3>
                <span className="text-[11px] font-semibold text-taupe-500 bg-paper-100 rounded-full px-2 py-0.5 tabular-nums">{g.items.length}</span>
              </div>
              <ul className="card divide-y divide-paper-200 overflow-hidden">
                {g.items.map((t) => {
                  const timing = timer?.task_id === t.id
                  const due = dueText(t.due_date, data?.today ?? '')
                  const out = leaving.has(t.id)
                  return (
                    <li
                      key={t.id}
                      className={`flex items-start sm:items-center gap-3 px-3 sm:px-4 py-3 transition-all duration-300 ${out ? 'opacity-0 translate-x-6 max-h-0 py-0' : 'max-h-40'} ${timing ? 'bg-brand-50' : ''}`}
                    >
                      <button
                        onClick={(e) => markDone(t, e.currentTarget)}
                        disabled={!!busy}
                        aria-label={`Mark “${t.title}” done`}
                        className="group mt-0.5 sm:mt-0 w-7 h-7 flex-shrink-0 rounded-full border-2 border-sand-400 hover:border-green-600 hover:bg-paper-100 flex items-center justify-center transition-colors disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5 text-green-700 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </button>
                      <button onClick={() => onOpenTask(t.id)} className="flex-1 min-w-0 text-left">
                        <p className="text-sm font-medium text-ink leading-snug flex items-center gap-1.5">
                          {t.visibility === 'private' && <Lock className="w-3.5 h-3.5 text-brand-700 flex-shrink-0" aria-label="Private task" />}
                          {t.visibility === 'managers' && <ShieldCheck className="w-3.5 h-3.5 text-taupe-600 flex-shrink-0" aria-label="Managers only" />}
                          <span className="truncate">{t.title}</span>
                          {t.series_id && <Repeat className="w-3 h-3 text-taupe-500 flex-shrink-0" aria-label="Repeats" />}
                        </p>
                        <p className="text-xs text-taupe-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                          {due && <span className={t.reason === 'overdue' ? 'font-semibold text-red-700' : ''}>{due}</span>}
                          {t.client?.company_name && <span>{t.client.company_name}</span>}
                          {isDeliverableType(t.deliverable_type) && <span className="rounded-full bg-paper-100 px-1.5 py-px text-[10px] font-medium text-umber-700">{DELIVERABLE_LABELS[t.deliverable_type]}</span>}
                          {(t.priority === 'urgent' || t.priority === 'high') && <span className="capitalize text-orange-700 font-medium">{t.priority}</span>}
                          {!!t.comment_count && (
                            <span className={`inline-flex items-center gap-0.5 ${t.unread_comments ? 'text-brand-700 font-semibold' : ''}`}>
                              <MessageSquare className="w-3 h-3" />{t.comment_count}{t.unread_comments ? <span className="w-1.5 h-1.5 rounded-full bg-brand-600 ml-0.5" aria-label={`${t.unread_comments} unread`} /> : null}
                            </span>
                          )}
                        </p>
                      </button>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {timing && <span className="hidden sm:inline font-display text-lg tabular-nums text-brand-700">{clock((now - new Date(timer!.started_at).getTime()) / 1000)}</span>}
                        <button
                          onClick={() => toggleTimer(t)}
                          disabled={!!busy}
                          aria-label={timing ? 'Stop the timer' : `Start a timer on “${t.title}”`}
                          title={timing ? 'Stop timer' : 'Start timer'}
                          className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors disabled:opacity-50 ${timing ? 'bg-brand-600 text-paper-100 hover:bg-brand-700' : 'border border-sand-300 text-taupe-600 hover:text-brand-700 hover:border-brand-300'}`}
                        >
                          {busy === `timer:${t.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : timing ? <Square className="w-3 h-3 fill-current" /> : <Play className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          onClick={() => snooze(t)}
                          disabled={!!busy}
                          title="Not today — back tomorrow"
                          className="h-8 px-2.5 rounded-lg border border-sand-300 text-xs font-medium text-taupe-600 hover:text-brand-700 hover:border-brand-300 transition-colors disabled:opacity-50"
                        >
                          Tomorrow
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })
      )}
      {!loading && groups.length > 0 && (
        <p className="text-xs text-taupe-500 text-center">Tick to finish · ▶ to time it · “Tomorrow” takes it off today without changing a deadline someone gave you</p>
      )}
    </div>
  )
}

function ProgressRing({ value, label }: { value: number; label: string }) {
  const r = 34
  const c = 2 * Math.PI * r
  return (
    <div className="relative w-[88px] h-[88px] flex-shrink-0" aria-label={`${label} of today done`}>
      <svg viewBox="0 0 80 80" className="w-full h-full -rotate-90">
        <circle cx="40" cy="40" r={r} fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth="7" />
        <circle cx="40" cy="40" r={r} fill="none" stroke="#C79A5B" strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - value)} style={{ transition: 'stroke-dashoffset 600ms ease' }} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-display text-2xl tabular-nums">{label}</span>
    </div>
  )
}
