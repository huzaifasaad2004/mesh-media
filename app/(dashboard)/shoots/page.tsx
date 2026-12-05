'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Camera, Clock, MapPin, Plus } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import ShootForm from '@/components/shoots/ShootForm'
import { getInitials } from '@/lib/utils'

/** Shoots: plan the day, share the call sheet, see who's on set. The crew
 *  run the day from the phone app (Shoot Day). */

const PLANNERS = ['owner', 'admin', 'manager', 'member']
const dubai = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', ...o })
const todayDubai = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })

function ShootCard({ s }: { s: any }) {
  const isToday = new Date(s.call_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }) === todayDubai()
  const checkedIn = (s.crew ?? []).filter((c: any) => c.checked_in_at).length
  const pct = s.shots_total ? Math.round((s.shots_done / s.shots_total) * 100) : 0
  return (
    <Link href={`/shoots/${s.id}`} className={`card p-4 flex gap-4 hover:shadow-md transition-shadow ${s.status === 'cancelled' ? 'opacity-60' : ''}`}>
      <div className={`flex-shrink-0 w-16 rounded-xl text-center py-2 ${isToday ? 'bg-maroon text-paper-0' : 'bg-paper-100 text-umber-800'}`}>
        <div className="text-[11px] uppercase tracking-wide">{dubai(s.call_at, { month: 'short' })}</div>
        <div className="font-display text-3xl leading-none tabular-nums">{dubai(s.call_at, { day: 'numeric' })}</div>
        <div className="text-[11px]">{dubai(s.call_at, { weekday: 'short' })}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-medium text-ink truncate">{s.title}</p>
          {isToday && s.status === 'planned' && <span className="badge bg-brand-50 text-brand-700">Today</span>}
          {s.status === 'wrapped' && <span className="badge bg-green-50 text-green-700">Wrapped</span>}
          {s.status === 'cancelled' && <span className="badge bg-red-50 text-red-700">Cancelled</span>}
        </div>
        <p className="text-sm text-taupe-600 mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
          <span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" /> Call {dubai(s.call_at, { hour: '2-digit', minute: '2-digit' })}</span>
          {s.client?.company_name && <span>{s.client.company_name}</span>}
          {s.location_name && <span className="inline-flex items-center gap-1 min-w-0"><MapPin className="w-3.5 h-3.5 flex-shrink-0" /><span className="truncate">{s.location_name}</span></span>}
        </p>
        <div className="mt-2.5 flex items-center gap-3 flex-wrap">
          <div className="flex -space-x-1.5">
            {(s.crew ?? []).slice(0, 6).map((c: any) => (
              <span key={c.user_id} title={`${c.full_name ?? 'Crew'}${c.checked_in_at ? ' · on set' : ''}`}
                className={`relative w-7 h-7 rounded-full grid place-items-center text-[10px] font-semibold border-2 border-white ${c.checked_in_at ? 'bg-green-100 text-green-800' : 'bg-paper-200 text-umber-800'}`}>
                {getInitials(c.full_name ?? '?')}
              </span>
            ))}
          </div>
          {(s.crew ?? []).length > 0 && <span className="text-xs text-taupe-600">{checkedIn}/{s.crew.length} on set</span>}
          {s.shots_total > 0 && (
            <span className="flex items-center gap-2 text-xs text-taupe-600">
              <span className="w-20 h-1.5 rounded-full bg-paper-200 overflow-hidden"><span className="block h-full bg-maroon" style={{ width: `${pct}%` }} /></span>
              {s.shots_done}/{s.shots_total} shots
            </span>
          )}
        </div>
      </div>
    </Link>
  )
}

export default function ShootsPage() {
  const router = useRouter()
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming')
  const [shoots, setShoots] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [canPlan, setCanPlan] = useState(false)
  const [showForm, setShowForm] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const res = await fetch(`/api/shoots?scope=${tab}`)
    const data = await res.json().catch(() => null)
    if (!res.ok) setError(data?.error ?? 'Couldn’t load shoots')
    setShoots(Array.isArray(data) ? data : [])
    setLoading(false)
  }, [tab])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch('/api/profiles/me').then((r) => r.json()).then((me) => setCanPlan(PLANNERS.includes(me?.role))).catch(() => {})
  }, [])

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Shoots</h1>
          <p className="text-taupe-600 text-sm mt-0.5">Plan the day, share the call sheet, and see who’s on set — the crew run it from the phone app.</p>
        </div>
        {canPlan && (
          <button className="btn-primary" onClick={() => setShowForm(true)}><Plus className="w-4 h-4" /> Plan a shoot</button>
        )}
      </div>

      <div className="inline-flex rounded-lg border border-sand-300 p-0.5 mb-4 bg-paper-50" role="tablist">
        {(['upcoming', 'past'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`px-4 py-1.5 text-sm rounded-md capitalize ${tab === t ? 'bg-white shadow-sm text-ink font-medium' : 'text-taupe-600'}`}>
            {t}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="card h-28 animate-pulse bg-paper-50" />)}</div>
      ) : error ? (
        <div className="card p-6 text-sm text-red-700">{error}</div>
      ) : shoots.length ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{shoots.map((s) => <ShootCard key={s.id} s={s} />)}</div>
      ) : (
        <div className="card">
          <EmptyState
            icon={Camera}
            title={tab === 'upcoming' ? 'No shoots coming up' : 'No past shoots'}
            helper={tab === 'upcoming' ? 'Plan one — the crew get the call sheet, directions and shot list on their phones.' : 'Shoots you’ve wrapped will show here.'}
            action={canPlan && tab === 'upcoming' ? <button className="btn-primary btn-sm inline-flex" onClick={() => setShowForm(true)}><Plus className="w-3 h-3" /> Plan a shoot</button> : undefined}
          />
        </div>
      )}

      <Modal isOpen={showForm} onClose={() => setShowForm(false)} title="Plan a shoot" size="xl">
        <ShootForm onSaved={(s) => { setShowForm(false); router.push(`/shoots/${s.id}`) }} />
      </Modal>
    </div>
  )
}
