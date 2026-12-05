'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowLeft, Camera, CheckCircle2, Circle, Clock, CloudRain, CloudSun, Cloud, CloudFog, CloudLightning, Film, MapPin, Navigation,
  Pencil, Phone, Snowflake, Sun, Sunrise, Sunset, Trash2, Wind, Wrench,
} from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import ShootForm, { osmEmbed } from '@/components/shoots/ShootForm'
import { createClient } from '@/lib/supabase/client'
import { getInitials } from '@/lib/utils'

/** The call sheet. Managers watch check-ins and shot-list progress live
 *  (Supabase realtime, with a 30-second refresh as a fallback). */

const dubai = (iso: string | null | undefined, o: Intl.DateTimeFormatOptions) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', ...o }) : '')
const clock = (iso: string | null | undefined) => dubai(iso, { hour: '2-digit', minute: '2-digit' })
const WEATHER_ICON: Record<string, any> = { clear: Sun, partly: CloudSun, cloudy: Cloud, fog: CloudFog, rain: CloudRain, storm: CloudLightning, snow: Snowflake }

function directions(s: any) {
  const dest = s.lat != null && s.lng != null ? `${s.lat},${s.lng}` : encodeURIComponent([s.location_name, s.address].filter(Boolean).join(', '))
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${dest}`,
    apple: `https://maps.apple.com/?daddr=${dest}`,
  }
}

export default function ShootPage({ params }: { params: { id: string } }) {
  const router = useRouter()
  const toast = useToast()
  const [shoot, setShoot] = useState<any | null>(null)
  const [weather, setWeather] = useState<any | null>(null)
  const [footage, setFootage] = useState<any[]>([])
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [busyShot, setBusyShot] = useState<string | null>(null)
  const reloadTimer = useRef<any>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/shoots/${params.id}`)
    const data = await res.json().catch(() => null)
    if (!res.ok) { setError(data?.error ?? 'Couldn’t load this shoot'); return }
    setShoot(data)
  }, [params.id])

  const loadFootage = useCallback(async () => {
    const res = await fetch(`/api/shoots/${params.id}/uploads`)
    const data = await res.json().catch(() => [])
    setFootage(Array.isArray(data) ? data : [])
  }, [params.id])

  useEffect(() => { load(); loadFootage() }, [load, loadFootage])
  useEffect(() => {
    fetch(`/api/shoots/${params.id}/weather`).then((r) => r.json()).then(setWeather).catch(() => {})
  }, [params.id, shoot?.lat, shoot?.lng, shoot?.call_at])

  // Live: check-ins and ticked shots as they happen.
  useEffect(() => {
    const supabase = createClient()
    const soon = () => { clearTimeout(reloadTimer.current); reloadTimer.current = setTimeout(() => { load(); loadFootage() }, 400) }
    const channel = supabase.channel(`shoot-${params.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shoot_crew', filter: `shoot_id=eq.${params.id}` }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shoot_shots', filter: `shoot_id=eq.${params.id}` }, soon)
      .subscribe()
    const poll = setInterval(() => { if (document.visibilityState === 'visible') load() }, 30_000)
    return () => { clearInterval(poll); clearTimeout(reloadTimer.current); supabase.removeChannel(channel) }
  }, [params.id, load, loadFootage])

  const toggleShot = async (shot: any) => {
    if (!shoot?.can_work) return
    setBusyShot(shot.id)
    const done = !shot.done_at
    setShoot((s: any) => ({ ...s, shots: s.shots.map((x: any) => (x.id === shot.id ? { ...x, done_at: done ? new Date().toISOString() : null } : x)) }))
    const res = await fetch(`/api/shoots/${params.id}/shots/${shot.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done }) })
    setBusyShot(null)
    if (!res.ok) { toast.error('Couldn’t update the shot'); load() }
  }

  const setStatus = async (status: 'wrapped' | 'planned' | 'cancelled') => {
    if (status === 'cancelled' && !confirm('Cancel this shoot? The crew will still see it, marked cancelled.')) return
    const res = await fetch(`/api/shoots/${params.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) })
    if (res.ok) { toast.success(status === 'wrapped' ? 'Wrapped — nice work' : status === 'cancelled' ? 'Shoot cancelled' : 'Shoot reopened'); load() }
    else toast.error('Couldn’t update the shoot')
  }

  const remove = async () => {
    if (!confirm('Delete this shoot? Footage already uploaded stays in Files.')) return
    const res = await fetch(`/api/shoots/${params.id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Shoot deleted'); router.push('/shoots') }
    else toast.error('Couldn’t delete the shoot')
  }

  if (error) return <div className="card p-6 text-sm text-red-700">{error} <Link href="/shoots" className="underline ml-2">Back to shoots</Link></div>
  if (!shoot) return <div className="space-y-4"><div className="card h-24 animate-pulse bg-paper-50" /><div className="card h-72 animate-pulse bg-paper-50" /></div>

  const done = shoot.shots.filter((s: any) => s.done_at).length
  const pct = shoot.shots.length ? Math.round((done / shoot.shots.length) * 100) : 0
  const onSet = shoot.crew.filter((c: any) => c.checked_in_at).length
  const dir = directions(shoot)
  const WIcon = weather?.available ? WEATHER_ICON[weather.condition] ?? CloudSun : CloudSun

  return (
    <div>
      <Link href="/shoots" className="inline-flex items-center gap-1 text-sm text-taupe-600 hover:text-brand-700 mb-3"><ArrowLeft className="w-4 h-4" /> Shoots</Link>
      <div className="page-header">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="truncate">{shoot.title}</h1>
            {shoot.status === 'wrapped' && <span className="badge bg-green-50 text-green-700">Wrapped</span>}
            {shoot.status === 'cancelled' && <span className="badge bg-red-50 text-red-700">Cancelled</span>}
          </div>
          <p className="text-taupe-600 text-sm mt-0.5">
            {[shoot.client?.company_name, shoot.project?.name].filter(Boolean).join(' · ') || 'No client'}
            {shoot.created_by_name ? ` · planned by ${shoot.created_by_name}` : ''}
          </p>
        </div>
        {shoot.can_manage && (
          <div className="flex gap-2 flex-wrap">
            {shoot.status === 'planned' && <button className="btn-secondary btn-sm" onClick={() => setStatus('wrapped')}><CheckCircle2 className="w-3.5 h-3.5" /> Wrap</button>}
            {shoot.status !== 'planned' && <button className="btn-secondary btn-sm" onClick={() => setStatus('planned')}>Reopen</button>}
            <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}><Pencil className="w-3.5 h-3.5" /> Edit</button>
            {shoot.status === 'planned' && <button className="btn-ghost btn-sm" onClick={() => setStatus('cancelled')}>Cancel</button>}
            <button className="btn-ghost btn-sm text-red-700" onClick={remove} aria-label="Delete shoot"><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
        )}
      </div>

      {/* Key facts */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="card p-4">
          <p className="text-xs text-taupe-600">{dubai(shoot.call_at, { weekday: 'long', day: 'numeric', month: 'short' })}</p>
          <p className="font-display text-3xl text-ink tabular-nums mt-1">{clock(shoot.call_at)}</p>
          <p className="text-xs text-taupe-600">Call{shoot.wrap_at ? ` · wrap ${clock(shoot.wrap_at)}` : ''}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-taupe-600">Crew on set</p>
          <p className="font-display text-3xl text-ink tabular-nums mt-1">{onSet}<span className="text-taupe-500 text-xl">/{shoot.crew.length}</span></p>
          <p className="text-xs text-taupe-600">Checked in</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-taupe-600">Shot list</p>
          <p className="font-display text-3xl text-ink tabular-nums mt-1">{done}<span className="text-taupe-500 text-xl">/{shoot.shots.length}</span></p>
          <div className="h-1.5 rounded-full bg-paper-200 overflow-hidden mt-1"><div className="h-full bg-maroon transition-all" style={{ width: `${pct}%` }} /></div>
        </div>
        <div className="card p-4">
          <p className="text-xs text-taupe-600">Footage</p>
          <p className="font-display text-3xl text-ink tabular-nums mt-1">{shoot.footage_count}</p>
          <p className="text-xs text-taupe-600">Files uploaded</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-4">
          {/* Location */}
          <div className="card p-4">
            <h3 className="mb-2 flex items-center gap-2"><MapPin className="w-4 h-4 text-brand-600" /> Location</h3>
            {shoot.location_name || shoot.address || shoot.lat != null ? (
              <>
                {shoot.location_name && <p className="font-medium text-ink">{shoot.location_name}</p>}
                {shoot.address && <p className="text-sm text-taupe-600">{shoot.address}</p>}
                {shoot.lat != null && shoot.lng != null && (
                  <iframe title="Shoot location map" src={osmEmbed(shoot.lat, shoot.lng)} className="w-full h-56 md:h-64 rounded-lg border border-sand-300 mt-3" loading="lazy" />
                )}
                <div className="flex gap-2 mt-3 flex-wrap">
                  <a href={dir.google} target="_blank" rel="noopener noreferrer" className="btn-primary btn-sm"><Navigation className="w-3.5 h-3.5" /> Google Maps</a>
                  <a href={dir.apple} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-sm"><Navigation className="w-3.5 h-3.5" /> Apple Maps</a>
                </div>
                {shoot.lat == null && <p className="text-xs text-amber-700 mt-2">No pin yet — crew check-in can’t be verified. Edit the shoot and tap “Pin it”.</p>}
              </>
            ) : <p className="text-sm text-taupe-600">No location yet.</p>}
          </div>

          {/* Shot list */}
          <div className="card p-4">
            <div className="flex items-center justify-between mb-2">
              <h3 className="flex items-center gap-2"><Film className="w-4 h-4 text-brand-600" /> Shot list</h3>
              {shoot.shots.length > 0 && <span className="text-xs text-taupe-600 tabular-nums">{pct}% done</span>}
            </div>
            {shoot.shots.length ? (
              <ul className="divide-y divide-sand-300">
                {shoot.shots.map((s: any, i: number) => (
                  <li key={s.id}>
                    <button type="button" disabled={!shoot.can_work || busyShot === s.id} onClick={() => toggleShot(s)}
                      className="w-full flex items-start gap-3 py-2.5 text-left disabled:cursor-default">
                      {s.done_at ? <CheckCircle2 className="w-5 h-5 text-green-700 flex-shrink-0 mt-0.5" /> : <Circle className="w-5 h-5 text-sand-400 flex-shrink-0 mt-0.5" />}
                      <span className="min-w-0 flex-1">
                        <span className={`text-sm ${s.done_at ? 'line-through text-taupe-500' : 'text-ink'}`}><span className="tabular-nums text-taupe-500 mr-1.5">{i + 1}.</span>{s.title}</span>
                        {s.done_at && <span className="block text-xs text-taupe-500">{clock(s.done_at)}{s.done_by_name ? ` · ${s.done_by_name}` : ''}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-taupe-600">No shots listed.</p>}
          </div>

          {(shoot.notes || shoot.gear?.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {shoot.notes && (
                <div className="card p-4">
                  <h3 className="mb-2">Notes</h3>
                  <p className="text-sm text-umber-800 whitespace-pre-line">{shoot.notes}</p>
                </div>
              )}
              {shoot.gear?.length > 0 && (
                <div className="card p-4">
                  <h3 className="mb-2 flex items-center gap-2"><Wrench className="w-4 h-4 text-brand-600" /> Gear</h3>
                  <ul className="text-sm text-umber-800 list-disc pl-5 space-y-0.5">{shoot.gear.map((g: string, i: number) => <li key={i}>{g}</li>)}</ul>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="space-y-4">
          {/* Weather */}
          <div className="card p-4">
            <h3 className="mb-2">Weather & light</h3>
            {weather?.available ? (
              <>
                <div className="flex items-center gap-3">
                  <WIcon className="w-9 h-9 text-brand-600" strokeWidth={1.5} />
                  <div>
                    <p className="font-display text-3xl tabular-nums text-ink leading-none">{weather.temp_max ?? '–'}°<span className="text-taupe-500 text-xl"> / {weather.temp_min ?? '–'}°</span></p>
                    <p className="text-sm text-taupe-600">{weather.label}{weather.wind_max_kmh != null ? ` · wind ${weather.wind_max_kmh} km/h` : ''}{weather.rain_mm > 0 ? ` · ${weather.rain_mm} mm` : ''}</p>
                  </div>
                </div>
                {weather.warnings?.map((w: string) => <p key={w} className="text-xs text-amber-800 bg-amber-50 rounded-md px-2 py-1 mt-2 flex items-center gap-1"><Wind className="w-3 h-3" /> {w}</p>)}
              </>
            ) : (
              <p className="text-sm text-taupe-600">
                {weather?.reason === 'no_location' ? 'Pin the location to see the forecast.' : weather?.reason === 'too_far' ? 'The forecast appears about 9 days before the shoot.' : weather?.reason === 'past' ? 'This shoot is over.' : 'Forecast unavailable right now.'}
              </p>
            )}
            {(weather?.sunrise || weather?.sunset) && (
              <div className="flex gap-4 mt-3 text-sm text-umber-800">
                {weather.sunrise && <span className="inline-flex items-center gap-1"><Sunrise className="w-4 h-4 text-brand-600" /> {clock(weather.sunrise)}</span>}
                {weather.sunset && <span className="inline-flex items-center gap-1"><Sunset className="w-4 h-4 text-brand-600" /> {clock(weather.sunset)}</span>}
              </div>
            )}
            {weather?.available && <p className="text-[11px] text-taupe-500 mt-2">{weather.source}</p>}
          </div>

          {/* Crew */}
          <div className="card p-4">
            <h3 className="mb-2">Crew</h3>
            {shoot.crew.length ? (
              <ul className="space-y-2.5">
                {shoot.crew.map((c: any) => (
                  <li key={c.user_id} className="flex items-center gap-3">
                    <span className={`w-9 h-9 rounded-full grid place-items-center text-xs font-semibold flex-shrink-0 ${c.checked_in_at ? 'bg-green-100 text-green-800' : 'bg-paper-200 text-umber-800'}`}>{getInitials(c.full_name ?? '?')}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-ink truncate">{c.full_name ?? 'Teammate'}{c.role ? <span className="text-taupe-500"> · {c.role}</span> : null}</span>
                      <span className="block text-xs text-taupe-600">
                        {c.checked_in_at
                          ? <>On set {clock(c.checked_in_at)}{c.check_in_verified ? (c.check_in_distance_m != null ? ` · ${c.check_in_distance_m} m from pin` : '') : ' · not verified'}</>
                          : <span className="inline-flex items-center gap-1"><Clock className="w-3 h-3" /> Not checked in</span>}
                      </span>
                    </span>
                    {c.phone && <a href={`tel:${c.phone}`} className="p-1.5 rounded text-taupe-600 hover:text-brand-700 hover:bg-paper-100" aria-label={`Call ${c.full_name}`}><Phone className="w-4 h-4" /></a>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-taupe-600">No crew yet.</p>}
          </div>

          {shoot.contacts?.length > 0 && (
            <div className="card p-4">
              <h3 className="mb-2">On-site contacts</h3>
              <ul className="space-y-2">
                {shoot.contacts.map((c: any, i: number) => (
                  <li key={i} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0"><span className="text-ink">{c.name}</span>{c.role ? <span className="text-taupe-500"> · {c.role}</span> : null}</span>
                    {c.phone && <a href={`tel:${c.phone}`} className="text-brand-700 hover:underline whitespace-nowrap">{c.phone}</a>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="card p-4">
            <h3 className="mb-2 flex items-center gap-2"><Camera className="w-4 h-4 text-brand-600" /> Footage</h3>
            {footage.length ? (
              <ul className="space-y-1.5 text-sm">
                {footage.slice(0, 8).map((f: any) => (
                  <li key={f.id} className="flex items-center justify-between gap-2">
                    <a href={`/api/files/${f.id}/download`} className="truncate text-ink hover:text-brand-700">{f.name}</a>
                    <span className="text-xs text-taupe-500 whitespace-nowrap">{f.file_size ? `${(f.file_size / 1048576).toFixed(f.file_size > 104857600 ? 0 : 1)} MB` : ''}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-taupe-600">The crew upload photos and videos from the phone app — they land in {shoot.client?.company_name ?? 'the client'}’s Files.</p>}
            {footage.length > 8 && <Link href="/files" className="text-xs text-brand-700 hover:underline mt-2 inline-block">All {footage.length} files in Files →</Link>}
          </div>
        </div>
      </div>

      <Modal isOpen={editing} onClose={() => setEditing(false)} title="Edit shoot" size="xl">
        <ShootForm initial={shoot} onSaved={() => { setEditing(false); load(); toast.success('Saved') }} />
      </Modal>
    </div>
  )
}
