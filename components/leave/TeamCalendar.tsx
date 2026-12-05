'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, CalendarDays, RefreshCw } from 'lucide-react'
import { cn, getInitials } from '@/lib/utils'
import { LEAVE_LABEL, eachDay, todayDubai, type LeaveType } from '@/lib/leaveShared'

type Entry = { id: string; user_id: string; type: LeaveType | null; start_date: string; end_date: string; start_half: boolean; end_half: boolean; status: 'approved' | 'pending'; days: number | null }
type Data = {
  month: string; from: string; to: string; me: string; weekend_days: number[]
  holidays: { day: string; name: string }[]
  people: { id: string; name: string; avatar_url: string | null }[]
  entries: Entry[]
}

export const TYPE_COLOR: Record<LeaveType, string> = { annual: '#B8801F', sick: '#B23A2E', unpaid: '#4A5A6E', other: '#7A4A6E' }
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(Date.UTC(y, mo - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}
const monthTitle = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayTitle = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })

/** Month view: who's off each day (approved solid, pending dashed) and
 *  public holidays. Tap a day for the details. */
export default function TeamCalendar({ refreshKey = 0 }: { refreshKey?: number }) {
  const [month, setMonth] = useState(todayDubai().slice(0, 7))
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>(todayDubai())

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`/api/leave/calendar?month=${month}`)
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Could not load the calendar')
      setData(d)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the calendar')
    }
  }, [month])
  useEffect(() => { setData(null); load() }, [load, refreshKey])

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data])
  const holidays = useMemo(() => new Map((data?.holidays ?? []).map((h) => [h.day, h.name])), [data])
  const byDay = useMemo(() => {
    const m = new Map<string, (Entry & { half: boolean })[]>()
    for (const e of data?.entries ?? []) {
      for (const d of eachDay(e.start_date, e.end_date)) {
        const half = (d === e.start_date && e.start_half) || (d === e.end_date && e.end_date !== e.start_date && e.end_half)
        m.set(d, [...(m.get(d) ?? []), { ...e, half }])
      }
    }
    return m
  }, [data])

  // Monday-first grid covering the month.
  const cells = useMemo(() => {
    const first = `${month}-01`
    const [y, mo] = month.split('-').map(Number)
    const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)
    const lead = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7
    const days: (string | null)[] = [...Array(lead).fill(null), ...eachDay(first, last)]
    while (days.length % 7) days.push(null)
    return days
  }, [month])

  const today = todayDubai()
  const weekend = data?.weekend_days ?? [0, 6]
  const selectedEntries = byDay.get(selected) ?? []

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-2xl">{monthTitle(month)}</h2>
        <div className="flex items-center gap-1">
          <button className="btn-secondary !px-2.5" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month"><ChevronLeft className="w-4 h-4" /></button>
          <button className="btn-secondary btn-sm" onClick={() => { setMonth(today.slice(0, 7)); setSelected(today) }}>Today</button>
          <button className="btn-secondary !px-2.5" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month"><ChevronRight className="w-4 h-4" /></button>
        </div>
      </div>

      {error ? (
        <div className="card px-6 py-12 text-center">
          <p className="text-sm text-umber-700">{error}</p>
          <button className="btn-secondary btn-sm mt-3" onClick={load}><RefreshCw className="w-3 h-3" /> Try again</button>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="grid grid-cols-7 border-b border-sand-300 bg-paper-50">
            {WEEKDAYS.map((w) => <div key={w} className="px-1 sm:px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-taupe-500 text-center sm:text-left">{w}</div>)}
          </div>
          <div className="grid grid-cols-7">
            {cells.map((d, i) => {
              if (!d) return <div key={`x${i}`} className="min-h-[56px] sm:min-h-[104px] border-b border-r border-paper-200 bg-paper-50/50" />
              const off = byDay.get(d) ?? []
              const isWeekend = weekend.includes(new Date(`${d}T12:00:00Z`).getUTCDay())
              const holiday = holidays.get(d)
              return (
                <button key={d} type="button" onClick={() => setSelected(d)}
                  className={cn('min-h-[56px] sm:min-h-[104px] border-b border-r border-paper-200 p-1 sm:p-2 text-left align-top flex flex-col gap-1 transition-colors hover:bg-paper-50',
                    isWeekend && 'bg-paper-50', selected === d && 'ring-2 ring-inset ring-brand-600')}
                  aria-label={`${dayTitle(d)}${holiday ? `, ${holiday}` : ''}${off.length ? `, ${off.length} off` : ''}`}>
                  <span className={cn('text-xs font-semibold tabular-nums w-6 h-6 rounded-full flex items-center justify-center',
                    d === today ? 'bg-brand-600 text-paper-100' : 'text-umber-700')}>{Number(d.slice(8))}</span>
                  {holiday && <span className="hidden sm:block text-[10px] leading-tight font-medium rounded px-1 py-0.5 truncate" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>{holiday}</span>}
                  {holiday && <span className="sm:hidden w-1.5 h-1.5 rounded-full" style={{ background: 'var(--warning)' }} />}
                  {/* Desktop: name chips. Mobile: up to 3 initials. */}
                  <div className="hidden sm:flex flex-col gap-0.5">
                    {off.slice(0, 3).map((e) => (
                      <span key={e.id} className={cn('text-[10px] leading-tight rounded px-1 py-0.5 truncate', e.status === 'pending' ? 'border border-dashed' : 'text-white')}
                        style={e.status === 'pending' ? { borderColor: e.type ? TYPE_COLOR[e.type] : '#6E1318', color: e.type ? TYPE_COLOR[e.type] : '#6E1318' } : { background: e.type ? TYPE_COLOR[e.type] : '#6E1318' }}>
                        {(people.get(e.user_id)?.name ?? 'Someone').split(' ')[0]}{e.half ? ' ½' : ''}
                      </span>
                    ))}
                    {off.length > 3 && <span className="text-[10px] text-taupe-500">+{off.length - 3} more</span>}
                  </div>
                  <div className="flex sm:hidden -space-x-1">
                    {off.slice(0, 3).map((e) => (
                      <span key={e.id} className="w-4 h-4 rounded-full text-[7px] font-bold text-white flex items-center justify-center ring-1 ring-white"
                        style={{ background: e.type ? TYPE_COLOR[e.type] : '#6E1318', opacity: e.status === 'pending' ? 0.55 : 1 }}>
                        {getInitials(people.get(e.user_id)?.name ?? '?').slice(0, 1)}
                      </span>
                    ))}
                  </div>
                </button>
              )
            })}
          </div>
          {!data && (
            <div className="px-4 py-3 border-t border-paper-200 text-xs text-taupe-500 animate-pulse">Loading…</div>
          )}
        </div>
      )}

      <div className="card p-4 sm:p-5">
        <p className="section-title">{dayTitle(selected)}</p>
        {holidays.get(selected) && (
          <p className="text-sm font-medium mb-2" style={{ color: 'var(--warning)' }}>{holidays.get(selected)} — public holiday</p>
        )}
        {selectedEntries.length === 0 ? (
          <p className="text-sm text-taupe-600 flex items-center gap-2"><CalendarDays className="w-4 h-4" /> Everyone’s in{holidays.get(selected) ? ' (apart from the holiday)' : ''}.</p>
        ) : (
          <ul className="divide-y divide-paper-200">
            {selectedEntries.map((e) => {
              const p = people.get(e.user_id)
              return (
                <li key={e.id} className="flex items-center gap-3 py-2.5">
                  {p?.avatar_url ? <img src={p.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                    : <div className="w-8 h-8 rounded-full bg-paper-200 text-umber-700 text-xs font-semibold flex items-center justify-center">{getInitials(p?.name)}</div>}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-ink truncate">{p?.name ?? 'Team member'}{e.user_id === data?.me ? ' (you)' : ''}</p>
                    <p className="text-xs text-taupe-500">{e.type ? LEAVE_LABEL[e.type] : 'Away'}{e.half ? ' · half day' : ''}</p>
                  </div>
                  {e.status === 'pending' && <span className="badge" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>Pending</span>}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-taupe-600">
        {(Object.keys(TYPE_COLOR) as LeaveType[]).map((t) => (
          <span key={t} className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: TYPE_COLOR[t] }} />{LEAVE_LABEL[t]}</span>
        ))}
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm border border-dashed border-taupe-500" />Pending</span>
      </div>
    </div>
  )
}
