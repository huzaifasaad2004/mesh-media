'use client'

import { useEffect, useMemo, useState } from 'react'
import { Paperclip, X, Loader2, Sun, Thermometer, Wallet, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { LEAVE_LABEL, LEAVE_TYPES, daysLabel, todayDubai, workingDays, type LeaveType } from '@/lib/leaveShared'

const TYPE_ICON: Record<LeaveType, typeof Sun> = { annual: Sun, sick: Thermometer, unpaid: Wallet, other: Sparkles }

/** Ask for leave: type, dates (with half days), note, and a sick note
 *  attachment. Shows the working days it will use as you pick. */
export default function LeaveRequestForm({ remaining, onDone }: { remaining?: number | null; onDone: () => void }) {
  const [type, setType] = useState<LeaveType>('annual')
  const [start, setStart] = useState(todayDubai())
  const [end, setEnd] = useState(todayDubai())
  const [startHalf, setStartHalf] = useState(false)
  const [endHalf, setEndHalf] = useState(false)
  const [note, setNote] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [calendar, setCalendar] = useState<{ weekend: number[]; holidays: Set<string> }>({ weekend: [0, 6], holidays: new Set() })

  // Weekend + holidays for the live day count (server recounts on save).
  useEffect(() => {
    const year = start.slice(0, 4)
    Promise.all([fetch(`/api/leave/holidays?year=${year}`).then((r) => r.json()), fetch('/api/leave/settings').then((r) => r.json())])
      .then(([h, s]) => setCalendar({
        weekend: Array.isArray(s?.weekend_days) ? s.weekend_days : [0, 6],
        holidays: new Set((h?.holidays ?? []).map((x: any) => x.day)),
      }))
      .catch(() => {})
  }, [start])

  const single = start === end
  const days = useMemo(() => (end >= start
    ? workingDays({ start_date: start, end_date: end, start_half: startHalf, end_half: !single && endHalf }, calendar.weekend, calendar.holidays)
    : 0), [start, end, startHalf, endHalf, single, calendar])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (end < start) return setError('The last day can’t be before the first day.')
    if (days <= 0) return setError('Those dates are all weekends or public holidays.')
    setSaving(true)
    try {
      let attachment_path: string | null = null
      if (file) {
        if (file.size > 3 * 1024 * 1024) throw new Error('Attachment is too large (max 3MB)')
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
          reader.onerror = () => reject(new Error('Could not read the file'))
          reader.readAsDataURL(file)
        })
        const up = await fetch('/api/leave/attachment', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file_base64: base64, mime_type: file.type }) })
        const u = await up.json()
        if (!up.ok) throw new Error(u.error ?? 'Upload failed')
        attachment_path = u.path
      }
      const res = await fetch('/api/leave', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, start_date: start, end_date: end, start_half: startHalf, end_half: !single && endHalf, note, attachment_path }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Could not send the request')
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setSaving(false)
    }
  }

  const over = type === 'annual' && remaining != null && days > remaining

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <p className="label">Type of leave</p>
        <div className="grid grid-cols-2 gap-2">
          {LEAVE_TYPES.map((t) => {
            const Icon = TYPE_ICON[t]
            return (
              <button key={t} type="button" onClick={() => setType(t)}
                className={cn('flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-medium transition-colors text-left',
                  type === t ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-sand-300 bg-white text-umber-700 hover:bg-paper-50')}
                aria-pressed={type === t}>
                <Icon className="w-4 h-4 flex-shrink-0" /> {LEAVE_LABEL[t]}
              </button>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="leave-start">First day</label>
          <input id="leave-start" type="date" className="input" value={start} required
            onChange={(e) => { const v = e.target.value; setStart(v); if (!end || end < v) setEnd(v) }} />
        </div>
        <div>
          <label className="label" htmlFor="leave-end">Last day</label>
          <input id="leave-end" type="date" className="input" value={end} min={start} required onChange={(e) => setEnd(e.target.value)} />
        </div>
      </div>

      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-umber-700 cursor-pointer">
          <input type="checkbox" className="w-4 h-4 accent-[#6E1318]" checked={startHalf} onChange={(e) => setStartHalf(e.target.checked)} />
          {single ? 'Half day' : 'First day is a half day'}
        </label>
        {!single && (
          <label className="flex items-center gap-2 text-sm text-umber-700 cursor-pointer">
            <input type="checkbox" className="w-4 h-4 accent-[#6E1318]" checked={endHalf} onChange={(e) => setEndHalf(e.target.checked)} />
            Last day is a half day
          </label>
        )}
      </div>

      <div className="rounded-xl bg-paper-100 px-4 py-3 flex items-baseline justify-between gap-3">
        <span className="text-sm text-umber-700">Working days</span>
        <span className="stat-number text-ink" style={{ fontSize: 28 }}>{end >= start ? Number(days.toFixed(1)) : '—'}</span>
      </div>
      {over && (
        <p className="text-sm rounded-lg px-3 py-2" style={{ color: 'var(--warning)', background: 'var(--warning-bg)' }}>
          That’s more than the {daysLabel(remaining ?? 0)} you have left this year — your manager will see that.
        </p>
      )}

      <div>
        <label className="label" htmlFor="leave-note">Note <span className="text-taupe-500 font-normal">(optional)</span></label>
        <textarea id="leave-note" className="input" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={type === 'sick' ? 'e.g. Flu — doctor’s note attached' : 'e.g. Family trip; Sara covers the Al Noor account'} />
      </div>

      {(type === 'sick' || file) && (
        <div>
          <p className="label">{type === 'sick' ? 'Sick note' : 'Attachment'} <span className="text-taupe-500 font-normal">(optional · PDF or photo, max 3MB)</span></p>
          {file ? (
            <div className="flex items-center gap-2 rounded-lg border border-sand-300 px-3 py-2 text-sm">
              <Paperclip className="w-4 h-4 text-taupe-500" />
              <span className="flex-1 truncate text-ink">{file.name}</span>
              <button type="button" className="text-taupe-500 hover:text-ink" onClick={() => setFile(null)} aria-label="Remove attachment"><X className="w-4 h-4" /></button>
            </div>
          ) : (
            <label className="btn-secondary btn-sm cursor-pointer inline-flex">
              <Paperclip className="w-3.5 h-3.5" /> Attach a file
              <input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
          )}
        </div>
      )}

      {error && <p className="text-sm" style={{ color: 'var(--danger)' }}>{error}</p>}
      <button type="submit" className="btn-primary w-full justify-center" disabled={saving}>
        {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Sending…</> : 'Send request'}
      </button>
      <p className="text-xs text-taupe-500 text-center">Your manager gets a notification and can approve it in one tap.</p>
    </form>
  )
}
