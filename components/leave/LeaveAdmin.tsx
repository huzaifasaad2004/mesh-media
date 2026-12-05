'use client'

import { useCallback, useEffect, useState } from 'react'
import { Pencil, Plus, Trash2, Loader2, RefreshCw, CalendarHeart } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { getInitials } from '@/lib/utils'
import { todayDubai } from '@/lib/leaveShared'

type Bal = {
  annual: { allowance: number; carried_over: number; used: number; pending: number; remaining: number }
  sick: { allowance: number; used: number; pending: number; remaining: number }
  unpaid: { used: number; pending: number }; other: { used: number; pending: number }
}
type Person = { id: string; name: string; avatar_url: string | null; balance: Bal }
const n = (v: number) => Number(v.toFixed(1)).toString()

/** Balances per person for a year — managers see them, admins edit them. */
export function LeaveBalances({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const [year, setYear] = useState(Number(todayDubai().slice(0, 4)))
  const [data, setData] = useState<{ people: Person[]; settings: { annual_days: number; sick_days: number } } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Person | null>(null)
  const [form, setForm] = useState({ annual_days: '', sick_days: '', carried_over: '' })
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    const res = await fetch(`/api/leave/balances?year=${year}`)
    const d = await res.json()
    if (!res.ok) return setError(d.error ?? 'Could not load balances')
    setData(d)
  }, [year])
  useEffect(() => { setData(null); load() }, [load])

  const open = (p: Person) => {
    setEditing(p)
    setForm({ annual_days: String(p.balance.annual.allowance), sick_days: String(p.balance.sick.allowance), carried_over: String(p.balance.annual.carried_over) })
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing) return
    setSaving(true)
    const res = await fetch('/api/leave/balances', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: editing.id, year, ...form }),
    })
    const d = await res.json()
    setSaving(false)
    if (!res.ok) return toast.error(d.error ?? 'Could not save')
    toast.success(`Saved ${editing.name.split(' ')[0]}’s ${year} allowance`)
    setEditing(null); load()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-taupe-600">Default: {data ? `${n(data.settings.annual_days)} annual · ${n(data.settings.sick_days)} sick days a year` : '…'}</p>
        <select className="input !w-auto" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
          {[-1, 0, 1].map((o) => { const y = Number(todayDubai().slice(0, 4)) + o; return <option key={y} value={y}>{y}</option> })}
        </select>
      </div>
      {error ? (
        <div className="card px-6 py-10 text-center"><p className="text-sm text-umber-700">{error}</p><button className="btn-secondary btn-sm mt-3" onClick={load}><RefreshCw className="w-3 h-3" /> Try again</button></div>
      ) : !data ? (
        <div className="card h-48 animate-pulse bg-paper-100" />
      ) : (
        <div className="card overflow-hidden">
          {/* Desktop table */}
          <table className="w-full text-sm hidden md:table">
            <thead className="bg-paper-50">
              <tr className="text-left text-xs font-semibold text-taupe-600">
                <th className="px-5 py-3">Person</th>
                <th className="px-3 py-3 text-right">Annual left</th>
                <th className="px-3 py-3 text-right">Used</th>
                <th className="px-3 py-3 text-right">Pending</th>
                <th className="px-3 py-3 text-right">Sick used</th>
                <th className="px-3 py-3 text-right">Unpaid</th>
                {canEdit && <th className="px-3 py-3" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-200">
              {data.people.map((p) => (
                <tr key={p.id} className="table-row">
                  <td className="px-5 py-3"><PersonCell p={p} /></td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    <span className="stat-number !text-lg text-ink">{n(p.balance.annual.remaining)}</span>
                    <span className="text-xs text-taupe-500"> / {n(p.balance.annual.allowance + p.balance.annual.carried_over)}</span>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-umber-700">{n(p.balance.annual.used)}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-umber-700">{n(p.balance.annual.pending + p.balance.sick.pending + p.balance.unpaid.pending + p.balance.other.pending)}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-umber-700">{n(p.balance.sick.used)} / {n(p.balance.sick.allowance)}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-umber-700">{n(p.balance.unpaid.used)}</td>
                  {canEdit && <td className="px-3 py-3 text-right"><button className="btn-ghost btn-sm" onClick={() => open(p)} aria-label={`Edit ${p.name}’s allowance`}><Pencil className="w-3.5 h-3.5" /></button></td>}
                </tr>
              ))}
            </tbody>
          </table>
          {/* Mobile cards */}
          <ul className="md:hidden divide-y divide-paper-200">
            {data.people.map((p) => (
              <li key={p.id} className="px-4 py-3 flex items-center gap-3">
                <div className="flex-1 min-w-0"><PersonCell p={p} />
                  <p className="text-xs text-taupe-500 mt-1">Used {n(p.balance.annual.used)} · sick {n(p.balance.sick.used)} · unpaid {n(p.balance.unpaid.used)}</p>
                </div>
                <div className="text-right">
                  <p className="stat-number !text-xl text-ink">{n(p.balance.annual.remaining)}</p>
                  <p className="text-[11px] text-taupe-500">days left</p>
                </div>
                {canEdit && <button className="btn-ghost btn-sm" onClick={() => open(p)} aria-label={`Edit ${p.name}’s allowance`}><Pencil className="w-3.5 h-3.5" /></button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title={editing ? `${editing.name} · ${year}` : 'Allowance'} size="md">
        <form onSubmit={save} className="space-y-4">
          <p className="text-sm text-taupe-600">Leave a box empty to use the agency default.</p>
          {([['annual_days', 'Annual leave days'], ['sick_days', 'Sick leave days'], ['carried_over', 'Carried over from last year']] as const).map(([k, label]) => (
            <div key={k}>
              <label className="label" htmlFor={`al-${k}`}>{label}</label>
              <input id={`al-${k}`} type="number" min={0} max={365} step={0.5} className="input" value={form[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />
            </div>
          ))}
          <button type="submit" className="btn-primary w-full justify-center" disabled={saving}>{saving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save allowance'}</button>
        </form>
      </Modal>
    </div>
  )
}

function PersonCell({ p }: { p: { name: string; avatar_url: string | null } }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      {p.avatar_url ? <img src={p.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
        : <div className="w-8 h-8 rounded-full bg-paper-200 text-umber-700 text-xs font-semibold flex items-center justify-center">{getInitials(p.name)}</div>}
      <span className="font-medium text-ink truncate">{p.name}</span>
    </div>
  )
}

/** Public holidays for a year (everyone sees; admins add / rename / remove)
 *  and the agency's default allowance. */
export function HolidaysAndPolicy({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const [year, setYear] = useState(Math.max(2027, Number(todayDubai().slice(0, 4))))
  const [holidays, setHolidays] = useState<{ id: string; day: string; name: string }[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState({ day: '', name: '' })
  const [policy, setPolicy] = useState({ annual_days: '', sick_days: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    const [h, s] = await Promise.all([fetch(`/api/leave/holidays?year=${year}`), fetch('/api/leave/settings')])
    const hd = await h.json(); const sd = await s.json()
    if (!h.ok) return setError(hd.error ?? 'Could not load holidays')
    setHolidays(hd.holidays ?? [])
    if (s.ok) setPolicy({ annual_days: String(sd.annual_days), sick_days: String(sd.sick_days) })
  }, [year])
  useEffect(() => { setHolidays(null); load() }, [load])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const res = await fetch('/api/leave/holidays', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
    const d = await res.json(); setBusy(false)
    if (!res.ok) return toast.error(d.error ?? 'Could not save')
    toast.success('Holiday saved'); setForm({ day: '', name: '' }); load()
  }
  const remove = async (id: string, name: string) => {
    if (!confirm(`Remove “${name}”?`)) return
    const res = await fetch(`/api/leave/holidays?id=${id}`, { method: 'DELETE' })
    if (!res.ok) return toast.error((await res.json()).error ?? 'Could not remove')
    toast.success('Removed'); load()
  }
  const savePolicy = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const res = await fetch('/api/leave/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(policy) })
    const d = await res.json(); setBusy(false)
    if (!res.ok) return toast.error(d.error ?? 'Could not save')
    toast.success('Default allowance saved')
  }

  const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
      <div className="card overflow-hidden self-start">
        <div className="flex items-center justify-between px-5 py-4 border-b border-paper-200">
          <h3 className="flex items-center gap-2"><CalendarHeart className="w-4 h-4 text-taupe-500" /> Public holidays</h3>
          <select className="input !w-auto !py-1" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
            {[2026, 2027, 2028].map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        {error ? <p className="px-5 py-8 text-sm text-umber-700 text-center">{error}</p>
          : !holidays ? <div className="h-40 animate-pulse bg-paper-100" />
          : holidays.length === 0 ? <p className="px-5 py-10 text-sm text-taupe-600 text-center">No holidays added for {year} yet.</p>
          : (
            <ul className="divide-y divide-paper-200">
              {holidays.map((h) => (
                <li key={h.id} className="px-5 py-3 flex items-center gap-3">
                  <span className="w-28 flex-shrink-0 text-sm tabular-nums text-umber-700">{fmt(h.day)}</span>
                  <span className="flex-1 text-sm text-ink">{h.name}</span>
                  {canEdit && <button className="btn-ghost btn-sm" onClick={() => remove(h.id, h.name)} aria-label={`Remove ${h.name}`}><Trash2 className="w-3.5 h-3.5" /></button>}
                </li>
              ))}
            </ul>
          )}
        <p className="px-5 py-3 text-xs text-taupe-500 border-t border-paper-200">Islamic holidays depend on the moon sighting — dates marked “estimated” are adjusted once the UAE announces them.</p>
      </div>

      {canEdit && (
        <div className="space-y-5">
          <form onSubmit={add} className="card p-5 space-y-3">
            <h3>Add or rename a holiday</h3>
            <input type="date" className="input" required value={form.day} onChange={(e) => setForm((f) => ({ ...f, day: e.target.value }))} aria-label="Date" />
            <input className="input" required maxLength={120} placeholder="e.g. Eid al-Fitr" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} aria-label="Name" />
            <button className="btn-primary w-full justify-center" disabled={busy}><Plus className="w-4 h-4" /> Save holiday</button>
          </form>
          <form onSubmit={savePolicy} className="card p-5 space-y-3">
            <h3>Default allowance</h3>
            <p className="text-xs text-taupe-500">Days per person per year. Change one person on the Balances tab.</p>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label" htmlFor="pol-a">Annual</label><input id="pol-a" type="number" min={0} max={365} step={0.5} className="input" value={policy.annual_days} onChange={(e) => setPolicy((p) => ({ ...p, annual_days: e.target.value }))} /></div>
              <div><label className="label" htmlFor="pol-s">Sick</label><input id="pol-s" type="number" min={0} max={365} step={0.5} className="input" value={policy.sick_days} onChange={(e) => setPolicy((p) => ({ ...p, sick_days: e.target.value }))} /></div>
            </div>
            <button className="btn-secondary w-full justify-center" disabled={busy}>Save default</button>
          </form>
        </div>
      )}
    </div>
  )
}
