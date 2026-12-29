'use client'

import { useEffect, useMemo, useState } from 'react'

type BType = { id: string; name: string; description: string | null; kind: 'meeting' | 'shoot'; duration_minutes: number }
type Day = { date: string; slots: string[] }

const TZ = 'Asia/Dubai'
const dur = (m: number) => (m >= 60 ? `${m / 60 >= 1 && m % 60 === 0 ? m / 60 : (m / 60).toFixed(1)} hour${m === 60 ? '' : 's'}` : `${m} min`)
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ })

/** Pick a type → a day → a time → confirm. `guest` shows name/email fields
 *  (the public /book page); signed-in clients book as themselves. */
export default function BookingWidget({ guest = false, via }: { guest?: boolean; via?: 'portal' }) {
  const [types, setTypes] = useState<BType[] | null>(null)
  const [type, setType] = useState<BType | null>(null)
  const [days, setDays] = useState<Day[] | null>(null)
  const [day, setDay] = useState<string | null>(null)
  const [slot, setSlot] = useState<string | null>(null)
  const [form, setForm] = useState({ name: '', email: '', phone: '', company: '', notes: '', website: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ start: string; meet_link?: string | null; kind: string } | null>(null)

  useEffect(() => {
    fetch('/api/booking/types').then((r) => r.json()).then((j) => {
      setTypes(j.types ?? [])
      if (j.types?.length === 1) setType(j.types[0])
    }).catch(() => setTypes([]))
  }, [])

  useEffect(() => {
    if (!type) return
    setDays(null); setDay(null); setSlot(null)
    fetch(`/api/booking/slots?type=${type.id}&days=21`).then((r) => r.json()).then((j) => {
      const list: Day[] = j.days ?? []
      setDays(list)
      setDay(list.find((d) => d.slots.length)?.date ?? null)
    }).catch(() => setDays([]))
  }, [type])

  const slots = useMemo(() => days?.find((d) => d.date === day)?.slots ?? [], [days, day])

  const book = async () => {
    if (!type || !slot) return
    setBusy(true); setError(null)
    const r = await fetch('/api/booking', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type_id: type.id, start: slot, via, ...form }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) {
      setError(j.error ?? 'Something went wrong. Please try again.')
      if (r.status === 409) { setSlot(null); setType({ ...type }) }
      return
    }
    setDone({ start: j.start, meet_link: j.meet_link, kind: j.kind })
  }

  if (done) {
    return (
      <div className="rounded-2xl bg-white border border-sand-300 p-8 text-center">
        <div className="mx-auto mb-4 h-14 w-14 rounded-full bg-green-100 text-green-700 flex items-center justify-center text-2xl">✓</div>
        <h2 className="font-display text-3xl text-ink">You’re booked</h2>
        <p className="mt-2 text-taupe-600">
          {type?.name} · {dayLabel(done.start.slice(0, 10))}, {timeLabel(done.start)} (Abu Dhabi time)
        </p>
        <p className="mt-1 text-sm text-taupe-500">{done.kind === 'shoot' ? 'Our production team will be in touch to plan the shoot.' : 'An invite with the video link is on its way to your email.'}</p>
        {done.meet_link ? <a href={done.meet_link} className="mt-5 inline-block rounded-xl bg-maroon px-5 py-3 font-semibold text-white">Open Google Meet</a> : null}
      </div>
    )
  }

  return (
    <div className="rounded-2xl bg-white border border-sand-300 overflow-hidden">
      {/* 1 · type */}
      <div className="p-5 sm:p-6 border-b border-paper-200">
        <div className="text-xs font-semibold uppercase tracking-wider text-taupe-500 mb-3">1 · What would you like to book?</div>
        {types === null ? <div className="h-16 rounded-xl bg-paper-100 animate-pulse" /> : types.length === 0 ? (
          <p className="text-taupe-600">Booking isn’t open right now — please message us instead.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {types.map((t) => (
              <button key={t.id} onClick={() => setType(t)} className={`text-left rounded-xl border p-4 transition ${type?.id === t.id ? 'border-maroon bg-brand-50 ring-1 ring-maroon' : 'border-sand-300 hover:border-taupe-500'}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">{t.name}</span>
                  <span className="text-xs rounded-full bg-paper-100 px-2 py-0.5 text-taupe-600">{dur(t.duration_minutes)}</span>
                </div>
                {t.description ? <p className="mt-1 text-sm text-taupe-600">{t.description}</p> : null}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 2 · day + time */}
      {type ? (
        <div className="p-5 sm:p-6 border-b border-paper-200">
          <div className="text-xs font-semibold uppercase tracking-wider text-taupe-500 mb-3">2 · Pick a day and time <span className="normal-case tracking-normal font-normal">(Abu Dhabi time)</span></div>
          {days === null ? <div className="h-24 rounded-xl bg-paper-100 animate-pulse" /> : !days.some((d) => d.slots.length) ? (
            <p className="text-taupe-600">No free times in the next few weeks — please message us and we’ll fit you in.</p>
          ) : (
            <>
              <div className="flex gap-2 overflow-x-auto pb-2 -mx-1 px-1">
                {days.map((d) => (
                  <button key={d.date} disabled={!d.slots.length} onClick={() => { setDay(d.date); setSlot(null) }}
                    className={`shrink-0 rounded-xl border px-3 py-2 text-sm min-w-[76px] ${day === d.date ? 'border-maroon bg-maroon text-white' : d.slots.length ? 'border-sand-300 text-ink hover:border-taupe-500' : 'border-paper-200 text-sand-400 cursor-not-allowed'}`}>
                    <div className="font-semibold">{dayLabel(d.date).split(' ')[0]}</div>
                    <div>{dayLabel(d.date).split(' ').slice(1).join(' ')}</div>
                  </button>
                ))}
              </div>
              <div className="mt-3 grid grid-cols-3 sm:grid-cols-5 gap-2">
                {slots.map((s) => (
                  <button key={s} onClick={() => setSlot(s)} className={`rounded-lg border py-2 text-sm font-medium ${slot === s ? 'border-maroon bg-maroon text-white' : 'border-sand-300 text-ink hover:border-maroon'}`}>
                    {timeLabel(s)}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* 3 · confirm */}
      {type && slot ? (
        <div className="p-5 sm:p-6 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-taupe-500">3 · Confirm</div>
          {guest ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <input className="rounded-lg border border-sand-300 px-3 py-2" placeholder="Your name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <input className="rounded-lg border border-sand-300 px-3 py-2" placeholder="Email *" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <input className="rounded-lg border border-sand-300 px-3 py-2" placeholder="Phone / WhatsApp" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <input className="rounded-lg border border-sand-300 px-3 py-2" placeholder="Company" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
              <input className="hidden" tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} aria-hidden />
            </div>
          ) : null}
          <textarea className="w-full rounded-lg border border-sand-300 px-3 py-2" rows={2} placeholder="Anything we should know? (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <button onClick={book} disabled={busy || (guest && (!form.name || !form.email))} className="w-full rounded-xl bg-maroon py-3 font-semibold text-white disabled:opacity-50">
            {busy ? 'Booking…' : `Book ${type.name} · ${dayLabel(slot.slice(0, 10))}, ${timeLabel(slot)}`}
          </button>
        </div>
      ) : null}
    </div>
  )
}
