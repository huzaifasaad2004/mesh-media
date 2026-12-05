'use client'

import { useEffect, useState } from 'react'
import { Loader2, Repeat } from 'lucide-react'

/** What the "Repeat" control holds. "Every weekday" is daily on Mon–Fri. */
export type RepeatDraft = {
  mode: 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly'
  interval: number
  weekdays: number[] // ISO: 1 = Mon … 7 = Sun
  month_day: number // 1–31, or -1 = last day
  ends_on: string
}

export const NO_REPEAT: RepeatDraft = { mode: 'none', interval: 1, weekdays: [], month_day: 1, ends_on: '' }

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const isoWeekdayOf = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`).getUTCDay()
  return d === 0 ? 7 : d
}

/** The rule the API expects ({ freq, interval, weekdays, month_day, ends_on }), or null for "doesn't repeat". */
export function repeatPayload(draft: RepeatDraft): Record<string, unknown> | null {
  const ends_on = draft.ends_on || null
  switch (draft.mode) {
    case 'daily': return { freq: 'daily', interval: draft.interval, ends_on }
    case 'weekdays': return { freq: 'daily', interval: 1, weekdays: [1, 2, 3, 4, 5], ends_on }
    case 'weekly': return { freq: 'weekly', interval: draft.interval, weekdays: draft.weekdays, ends_on }
    case 'monthly': return { freq: 'monthly', interval: draft.interval, month_day: draft.month_day, ends_on }
    default: return null
  }
}

/** Turn a saved series row back into the control's state. */
export function draftFromSeries(s: { freq: string; interval_n: number; weekdays: number[] | null; month_day: number | null; ends_on: string | null }): RepeatDraft {
  const weekdays = s.weekdays ?? []
  const base = { ...NO_REPEAT, interval: s.interval_n || 1, ends_on: s.ends_on ?? '' }
  if (s.freq === 'daily') return weekdays.join() === '1,2,3,4,5' && base.interval === 1 ? { ...base, mode: 'weekdays' } : { ...base, mode: 'daily' }
  if (s.freq === 'weekly') return { ...base, mode: 'weekly', weekdays }
  return { ...base, mode: 'monthly', month_day: s.month_day ?? 1 }
}

const fieldClass = 'border border-gray-200 rounded-lg px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent bg-white'

/** "Repeat" control: none / every day / every weekday / weekly on days / monthly on day N. */
export default function RepeatPicker({ value, onChange, startDate }: { value: RepeatDraft; onChange: (next: RepeatDraft) => void; startDate?: string }) {
  const set = (patch: Partial<RepeatDraft>) => onChange({ ...value, ...patch })
  const chooseMode = (mode: RepeatDraft['mode']) => {
    const start = startDate || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })
    set({
      mode,
      interval: mode === 'weekdays' ? 1 : value.interval,
      weekdays: mode === 'weekly' && value.weekdays.length === 0 ? [isoWeekdayOf(start)] : value.weekdays,
      month_day: mode === 'monthly' && value.mode !== 'monthly' ? +start.slice(8, 10) : value.month_day,
    })
  }
  const unit = value.mode === 'daily' ? 'day' : value.mode === 'weekly' ? 'week' : 'month'

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Repeat className="w-4 h-4 text-taupe-500" />
        <select className={fieldClass} value={value.mode} onChange={(e) => chooseMode(e.target.value as RepeatDraft['mode'])} aria-label="Repeat">
          <option value="none">Doesn’t repeat</option>
          <option value="daily">Every day</option>
          <option value="weekdays">Every weekday (Mon–Fri)</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
        </select>
        {(value.mode === 'daily' || value.mode === 'weekly' || value.mode === 'monthly') && (
          <label className="flex items-center gap-1.5 text-sm text-gray-700">
            every
            <input
              type="number" min={1} max={52} className={`${fieldClass} w-16`} value={value.interval}
              onChange={(e) => set({ interval: Math.max(1, Math.min(52, Number(e.target.value) || 1)) })}
              aria-label={`Every how many ${unit}s`}
            />
            {unit}{value.interval === 1 ? '' : 's'}
          </label>
        )}
      </div>

      {value.mode === 'weekly' && (
        <div className="flex gap-1.5" role="group" aria-label="On these days">
          {DAY_LETTERS.map((letter, i) => {
            const day = i + 1
            const on = value.weekdays.includes(day)
            return (
              <button
                key={day} type="button" aria-pressed={on} title={DAY_NAMES[i]}
                onClick={() => set({ weekdays: on ? value.weekdays.filter((d) => d !== day) : [...value.weekdays, day].sort() })}
                className={`w-8 h-8 rounded-full text-xs font-semibold transition-colors ${on ? 'bg-brand-600 text-paper-100' : 'border border-sand-300 text-taupe-600 hover:border-brand-300'}`}
              >
                {letter}
              </button>
            )
          })}
        </div>
      )}

      {value.mode === 'monthly' && (
        <label className="flex items-center gap-2 text-sm text-gray-700">
          On
          <select className={fieldClass} value={value.month_day} onChange={(e) => set({ month_day: Number(e.target.value) })}>
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>day {d}</option>)}
            <option value={-1}>the last day</option>
          </select>
          {value.month_day > 28 && <span className="text-xs text-taupe-500">(or the month’s last day if shorter)</span>}
        </label>
      )}

      {value.mode !== 'none' && (
        <label className="flex flex-wrap items-center gap-2 text-sm text-gray-700">
          Until <span className="text-xs text-taupe-500">(optional)</span>
          <input type="date" className={fieldClass} value={value.ends_on} onChange={(e) => set({ ends_on: e.target.value })} />
        </label>
      )}
    </div>
  )
}

type SeriesInfo = {
  id: string
  freq: string
  interval_n: number
  weekdays: number[] | null
  month_day: number | null
  ends_on: string | null
  active: boolean
  summary: string
  upcoming: string[]
  can_edit: boolean
  is_template: boolean
}

const shortDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

/** For a task that repeats: the rule, the next dates, and change / stop. */
export function SeriesPanel({ seriesId, onChanged }: { seriesId: string; onChanged?: () => void }) {
  const [info, setInfo] = useState<SeriesInfo | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<RepeatDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const load = () => fetch(`/api/task-series/${seriesId}`).then(async (r) => {
    const d = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(d.error ?? 'Couldn’t load the repeat')
    setInfo(d)
  }).catch((e) => setError(e instanceof Error ? e.message : 'Couldn’t load the repeat'))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [seriesId])

  const save = async () => {
    if (!editing) return
    const repeat = repeatPayload(editing)
    if (!repeat) return stop()
    setBusy(true); setError('')
    try {
      const r = await fetch(`/api/task-series/${seriesId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repeat }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error ?? 'Couldn’t save')
      setEditing(null)
      setNote(`Now repeats ${String(d.summary ?? '').toLowerCase()}.`)
      await load()
      onChanged?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t save')
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    if (!confirm('Stop repeating? Upcoming copies nobody has started will be removed. Past and in-progress ones stay.')) return
    setBusy(true); setError('')
    try {
      const r = await fetch(`/api/task-series/${seriesId}?remove_future=1`, { method: 'DELETE' })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error ?? 'Couldn’t stop it')
      setEditing(null)
      setNote(d.removed ? `Stopped. Removed ${d.removed} upcoming ${d.removed === 1 ? 'copy' : 'copies'}.` : 'Stopped repeating.')
      await load()
      onChanged?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t stop it')
    } finally {
      setBusy(false)
    }
  }

  if (!info && !error) return <div className="h-14 rounded-lg bg-paper-100 animate-pulse" />
  return (
    <div className="rounded-lg border border-sand-300 bg-paper-50 px-3.5 py-3 space-y-2">
      {info && (
        <div className="flex flex-wrap items-start gap-2">
          <Repeat className="w-4 h-4 text-brand-700 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-ink">
              {info.active ? info.summary : 'Stopped repeating'}
              {info.is_template && <span className="text-xs font-normal text-taupe-500"> · from a template</span>}
            </p>
            {info.active && info.upcoming.length > 0 && <p className="text-xs text-taupe-500 mt-0.5">Next: {info.upcoming.map(shortDate).join(' · ')}</p>}
            {info.active && info.ends_on && <p className="text-xs text-taupe-500">Until {shortDate(info.ends_on)}</p>}
          </div>
          {info.can_edit && info.active && !editing && (
            <div className="flex gap-1.5">
              {!info.is_template && <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing(draftFromSeries(info))} disabled={busy}>Change</button>}
              <button type="button" className="btn-ghost btn-sm text-red-700" onClick={stop} disabled={busy}>
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Stop repeating'}
              </button>
            </div>
          )}
        </div>
      )}
      {editing && (
        <div className="pt-1 space-y-2">
          <RepeatPicker value={editing} onChange={setEditing} />
          <p className="text-xs text-taupe-500">Upcoming copies nobody has started will follow the new pattern.</p>
          <div className="flex gap-2">
            <button type="button" className="btn-primary btn-sm" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save repeat'}</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing(null)} disabled={busy}>Cancel</button>
          </div>
        </div>
      )}
      {note && <p className="text-xs text-green-700">{note}</p>}
      {error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  )
}
