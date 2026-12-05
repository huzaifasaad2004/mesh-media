'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Monitor, Trash2, X, ImageOff, Download, ShieldCheck, Palmtree } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { cn, getInitials } from '@/lib/utils'

type Person = {
  id: string; name: string; avatar_url: string | null; role: string
  tracked_seconds: number; active_pct: number | null; first_block: string | null; last_block: string | null
  working_now: boolean; tracker_online: boolean; has_tracker: boolean; last_seen_at: string | null
  screen_permission: string | null; platform: string | null
  on_leave?: { type: string; half: boolean } | null
  attendance?: { first_in: string | null; last_out: string | null; worked_seconds: number; running: boolean } | null
}
type Team = { day: string; holiday?: string | null; can_see_all: boolean; me: string; can_delete_any: boolean; people: Person[] }
type Block = {
  id: string; block_start: string; tracked_seconds: number; active_seconds: number; activity_pct: number | null
  taken_at: string | null; screenshot_status: string; deleted: boolean; image_url: string | null; working_on: string | null
}
type Day = { day: string; user_id: string; tracked_seconds: number; active_pct: number | null; blocks: Block[] }

const TZ = 'Asia/Dubai'
const todayDubai = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)
const hm = (secs: number) => { const h = Math.floor(secs / 3600), m = Math.round((secs % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m` }
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ })
const dubaiHour = (iso: string) => Number(new Date(iso).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ })) % 24
const pctColor = (p: number | null) => p == null ? 'var(--sand-300, #ddd)' : p >= 60 ? 'var(--success)' : p >= 30 ? 'var(--warning)' : 'var(--danger)'
const MAC_URL = process.env.NEXT_PUBLIC_TRACKER_MAC_URL
const WIN_URL = process.env.NEXT_PUBLIC_TRACKER_WIN_URL

export default function ActivityPage() {
  const toast = useToast()
  const [day, setDay] = useState(todayDubai())
  const [team, setTeam] = useState<Team | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [data, setData] = useState<Day | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<Block | null>(null)

  const loadTeam = useCallback(async () => {
    const res = await fetch(`/api/tracker/team?date=${day}`)
    const d = await res.json()
    if (!res.ok) { toast.error(d.error ?? 'Could not load activity'); return }
    setTeam(d)
    setSelected((cur) => cur ?? (d.can_see_all ? (d.people.find((p: Person) => p.working_now) ?? d.people.find((p: Person) => p.tracked_seconds) ?? d.people[0])?.id : d.me) ?? null)
  }, [day, toast])

  const loadDay = useCallback(async () => {
    if (!selected) return
    setLoading(true)
    const res = await fetch(`/api/tracker/blocks?user=${selected}&date=${day}`)
    const d = await res.json()
    setLoading(false)
    if (!res.ok) { toast.error(d.error ?? 'Could not load the day'); return }
    setData(d)
  }, [selected, day, toast])

  useEffect(() => { loadTeam() }, [loadTeam])
  useEffect(() => { loadDay() }, [loadDay])
  // Live-ish: refresh every 2 minutes while looking at today.
  useEffect(() => {
    if (day !== todayDubai()) return
    const t = setInterval(() => { loadTeam(); loadDay() }, 120_000)
    return () => clearInterval(t)
  }, [day, loadTeam, loadDay])

  const person = team?.people.find((p) => p.id === selected) ?? null
  const canDelete = !!team && !!data && (data.user_id === team.me || team.can_delete_any)

  const hours = useMemo(() => {
    const map = new Map<number, (Block | null)[]>()
    for (const b of data?.blocks ?? []) {
      const h = dubaiHour(b.block_start)
      const slot = Math.floor(new Date(b.block_start).getUTCMinutes() / 10)
      if (!map.has(h)) map.set(h, Array(6).fill(null))
      map.get(h)![slot] = b
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0])
  }, [data])

  const remove = async (b: Block) => {
    if (!confirm(`Delete the ${clock(b.block_start)} screenshot? Those 10 minutes are also removed from the timesheet.`)) return
    const res = await fetch(`/api/tracker/blocks/${b.id}`, { method: 'DELETE' })
    if (!res.ok) { toast.error((await res.json()).error ?? 'Could not delete'); return }
    toast.success('Deleted')
    setOpen(null); loadDay(); loadTeam()
  }

  const me = team?.people.find((p) => p.id === team.me)

  return (
    <div className="p-4 lg:p-8 max-w-7xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-semibold text-ink">Activity</h1>
          <p className="text-sm text-taupe-500">Hours, activity level and screenshots from the Mesh Tracker desktop app.</p>
        </div>
        <div className="flex items-center gap-1">
          <button className="btn-secondary !px-2.5" onClick={() => setDay(shiftDay(day, -1))} aria-label="Previous day"><ChevronLeft className="w-4 h-4" /></button>
          <input type="date" value={day} max={todayDubai()} onChange={(e) => e.target.value && setDay(e.target.value)}
            className="border border-sand-300 rounded-lg px-3 py-2 text-sm bg-white" />
          <button className="btn-secondary !px-2.5" disabled={day >= todayDubai()} onClick={() => setDay(shiftDay(day, 1))} aria-label="Next day"><ChevronRight className="w-4 h-4" /></button>
        </div>
      </div>

      {team?.holiday && (
        <p className="text-sm rounded-lg px-3 py-2 flex items-center gap-2" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>
          <Palmtree className="w-4 h-4" /> {team.holiday} — public holiday
        </p>
      )}
      {team && me && !me.has_tracker && <InstallCard />}

      <div className={cn('grid gap-5', team?.can_see_all ? 'lg:grid-cols-[280px_1fr]' : '')}>
        {team?.can_see_all && (
          <div className="rounded-xl border border-sand-300 bg-white overflow-hidden self-start">
            <p className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-taupe-500 border-b border-sand-300">
              Team · {team.people.filter((p) => p.working_now).length} working now
            </p>
            <div className="max-h-[70vh] overflow-y-auto">
              {team.people.map((p) => (
                <button key={p.id} onClick={() => setSelected(p.id)}
                  className={cn('w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-paper-100', selected === p.id && 'bg-paper-200')}>
                  <div className="relative flex-shrink-0">
                    {p.avatar_url ? <img src={p.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                      : <div className="w-8 h-8 rounded-full bg-paper-200 text-umber-700 text-xs font-semibold flex items-center justify-center">{getInitials(p.name ?? '?')}</div>}
                    <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white"
                      style={{ background: p.working_now ? 'var(--success)' : p.tracker_online ? 'var(--warning)' : '#c8c2ba' }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-ink truncate flex items-center gap-1.5">
                      <span className="truncate">{p.name}</span>
                      {p.on_leave && <span className="badge !px-1.5 !py-0 text-[10px] flex-shrink-0" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>{p.on_leave.half ? 'Half day off' : 'On leave'}</span>}
                    </p>
                    <p className="text-xs text-taupe-500 truncate">
                      {p.attendance?.first_in ? attendanceLine(p.attendance, p.working_now && day === todayDubai())
                        : p.on_leave ? 'Away today'
                        : !p.has_tracker ? 'Tracker not installed' : p.working_now ? 'Working now' : 'No time today'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold text-ink tabular-nums">{p.tracked_seconds ? hm(p.tracked_seconds) : '—'}</p>
                    {p.active_pct != null && <p className="text-[11px] tabular-nums" style={{ color: pctColor(p.active_pct) }}>{p.active_pct}% active</p>}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-4 min-w-0">
          {person && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Stat label="Worked" value={data ? hm(data.tracked_seconds) : '—'} />
              <Stat label="Activity" value={data?.active_pct != null ? `${data.active_pct}%` : '—'} color={pctColor(data?.active_pct ?? null)} />
              <Stat label="Screenshots" value={String(data?.blocks.filter((b) => b.image_url).length ?? 0)} />
              <Stat label="Status" value={person.working_now ? 'Working' : person.tracker_online ? 'Online, timer off' : person.has_tracker ? 'Offline' : 'No tracker'} />
            </div>
          )}
          {person && <AttendanceWeek userId={person.id} day={day} />}
          {person?.screen_permission === 'denied' && (
            <p className="text-sm rounded-lg px-3 py-2" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>
              Screen recording permission is off on {person.name}&apos;s computer, so no screenshots are being taken.
            </p>
          )}

          <div className="rounded-xl border border-sand-300 bg-white p-4">
            {loading && !data ? <p className="text-sm text-taupe-500 text-center py-10">Loading…</p>
              : !hours.length ? (
                <div className="text-center py-12">
                  <Monitor className="w-8 h-8 mx-auto text-taupe-500" />
                  <p className="text-sm text-taupe-500 mt-2">No tracked time on this day.</p>
                </div>
              ) : (
                <div className="space-y-5">
                  {hours.map(([h, slots]) => (
                    <div key={h}>
                      <p className="text-xs font-semibold text-taupe-500 mb-2">{String(h).padStart(2, '0')}:00</p>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                        {slots.map((b, i) => (
                          <Cell key={i} block={b} label={`${String(h).padStart(2, '0')}:${i}0`} onOpen={setOpen} />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
          </div>
          <p className="text-xs text-taupe-500 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" /> Screenshots are only taken while the timer is running, are kept for 30 days, and can be deleted by the employee.
          </p>
        </div>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setOpen(null)}>
          <div className="max-w-6xl w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 text-white mb-2">
              <p className="flex-1 text-sm">
                {clock(open.block_start)}–{clock(new Date(Date.parse(open.block_start) + 600_000).toISOString())}
                {open.taken_at ? ` · taken ${clock(open.taken_at)}` : ''} · {open.activity_pct ?? 0}% active
                {open.working_on ? ` · ${open.working_on}` : ''}
              </p>
              {canDelete && !open.deleted && (
                <button className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20" onClick={() => remove(open)}>
                  <Trash2 className="w-4 h-4" /> Delete
                </button>
              )}
              <button className="p-1.5 rounded-lg hover:bg-white/10" onClick={() => setOpen(null)} aria-label="Close"><X className="w-5 h-5" /></button>
            </div>
            {open.image_url ? <img src={open.image_url} alt="Screenshot" className="w-full max-h-[80vh] object-contain rounded-lg bg-black" />
              : <div className="h-64 rounded-lg bg-white/5 flex items-center justify-center text-white/70 text-sm">{shotLabel(open)}</div>}
          </div>
        </div>
      )}
    </div>
  )
}

function shotLabel(b: Block) {
  if (b.deleted) return 'Deleted'
  if (b.screenshot_status === 'denied') return 'Screen permission off'
  if (b.screenshot_status === 'failed') return 'Screenshot failed'
  return 'No screenshot'
}

function Cell({ block, label, onOpen }: { block: Block | null; label: string; onOpen: (b: Block) => void }) {
  if (!block) return <div className="aspect-video rounded-lg border border-dashed border-sand-300 flex items-end p-1.5"><span className="text-[10px] text-taupe-500">{label}</span></div>
  return (
    <button onClick={() => onOpen(block)} className="text-left group">
      <div className="aspect-video rounded-lg overflow-hidden bg-paper-100 border border-sand-300 group-hover:border-brand-300 relative">
        {block.image_url ? <img src={block.image_url} alt="" loading="lazy" className="w-full h-full object-cover" />
          : <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-taupe-500"><ImageOff className="w-4 h-4" /><span className="text-[10px]">{shotLabel(block)}</span></div>}
      </div>
      <div className="mt-1 h-1 rounded-full bg-paper-200 overflow-hidden">
        <div className="h-full rounded-full" style={{ width: `${block.deleted ? 0 : block.activity_pct ?? 0}%`, background: pctColor(block.activity_pct) }} />
      </div>
      <p className="text-[10px] text-taupe-500 mt-0.5 truncate">{label}{block.deleted ? ' · deleted' : block.activity_pct != null ? ` · ${block.activity_pct}%` : ''}{block.working_on ? ` · ${block.working_on}` : ''}</p>
    </button>
  )
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="rounded-xl border border-sand-300 bg-white px-4 py-3">
      <p className="text-xs text-taupe-500">{label}</p>
      <p className="text-lg font-semibold text-ink tabular-nums" style={color ? { color } : undefined}>{value}</p>
    </div>
  )
}

function InstallCard() {
  return (
    <div className="rounded-xl border border-sand-300 bg-white p-4 flex flex-wrap items-center gap-4">
      <Monitor className="w-8 h-8 text-brand-600 flex-shrink-0" />
      <div className="flex-1 min-w-[220px]">
        <p className="font-semibold text-ink">Install Mesh Tracker on your computer</p>
        <p className="text-sm text-taupe-500">Sign in with your m3m.ae account, pick a task and press Start. It records your hours and takes one screenshot every 10 minutes while the timer runs.</p>
      </div>
      <div className="flex gap-2">
        {MAC_URL && <a className="btn-primary" href={MAC_URL}><Download className="w-4 h-4" /> Mac</a>}
        {WIN_URL && <a className="btn-secondary" href={WIN_URL}><Download className="w-4 h-4" /> Windows</a>}
        {!MAC_URL && !WIN_URL && <span className="text-xs text-taupe-500">Ask your manager for the installer.</span>}
      </div>
    </div>
  )
}

/** "in 9:12 · out 18:40 · 7h 20m" (out shows "now" while the timer runs). */
function attendanceLine(a: { first_in: string | null; last_out: string | null; worked_seconds: number; running: boolean }, workingNow = false) {
  const parts = [a.first_in ? `in ${clock(a.first_in)}` : null, a.running || workingNow ? 'still in' : a.last_out ? `out ${clock(a.last_out)}` : null,
    a.worked_seconds ? hm(a.worked_seconds) : null]
  return parts.filter(Boolean).join(' · ')
}

type AttDay = { day: string; first_in: string | null; last_out: string | null; worked_seconds: number; running: boolean; leave: { type: string; half: boolean } | null; holiday: string | null; weekend: boolean }

/** The person's last 7 days: in / out / worked, leave and holidays. */
function AttendanceWeek({ userId, day }: { userId: string; day: string }) {
  const [days, setDays] = useState<AttDay[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    setDays(null); setFailed(false)
    fetch(`/api/attendance?user=${userId}&to=${day}`)
      .then(async (r) => { const d = await r.json(); if (!live) return; if (!r.ok) setFailed(true); else setDays((d.days ?? []).slice().reverse()) })
      .catch(() => live && setFailed(true))
    return () => { live = false }
  }, [userId, day])
  if (failed) return null
  const total = (days ?? []).reduce((s, d) => s + d.worked_seconds, 0)
  return (
    <div className="rounded-xl border border-sand-300 bg-white">
      <div className="flex items-baseline justify-between px-4 pt-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-taupe-500">Attendance · last 7 days</p>
        <p className="text-sm text-umber-700 tabular-nums">{days ? hm(total) : ''}</p>
      </div>
      <div className="grid grid-cols-7 gap-1 sm:gap-2 p-3">
        {(days ?? Array.from({ length: 7 }, () => null)).map((d, i) => (
          <div key={d?.day ?? i} className={cn('rounded-lg px-1 sm:px-2 py-2 text-center min-w-0', d?.day === day ? 'bg-paper-200' : 'bg-paper-50', !d && 'animate-pulse h-[68px]')}>
            {d && (
              <>
                <p className="text-[10px] uppercase tracking-wide text-taupe-500">{new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</p>
                <p className="stat-number !text-lg leading-tight text-ink">{d.worked_seconds ? hm(d.worked_seconds).replace(/ 0m$/, '') : '—'}</p>
                <p className="text-[10px] text-taupe-500 truncate" title={d.holiday ?? undefined}>
                  {d.leave ? (d.leave.half ? 'Half day off' : 'On leave') : d.holiday ? 'Holiday' : d.first_in ? `${clock(d.first_in)}${d.last_out && !d.running ? `–${clock(d.last_out)}` : ''}` : d.weekend ? 'Weekend' : ''}
                </p>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
