'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, MapPin, Plus, Search, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'

/**
 * Plan / edit a shoot (website). Times are entered in Dubai time. The crew,
 * gear, contacts and shot list are edited as rows; shots keep their ticks
 * when renamed or reordered (their ids travel with them).
 */

const inputClass = 'input w-full'
const labelClass = 'block text-sm font-medium text-umber-800 mb-1'

type Person = { id: string; full_name: string | null; email: string | null; role: string }
type Option = { id: string; name: string; client_id?: string | null }
type ShotDraft = { key: string; id: string | null; title: string }
type ContactDraft = { name: string; role: string; phone: string }

export const dubaiDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }) : '')
export const dubaiClock = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' }) : '')
const toIso = (day: string, time: string) => (day && time ? new Date(`${day}T${time}:00+04:00`).toISOString() : null)
const newKey = () => Math.random().toString(36).slice(2, 10)

export function osmEmbed(lat: number, lng: number) {
  const d = 0.006
  return `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d}%2C${lat - d}%2C${lng + d}%2C${lat + d}&layer=mapnik&marker=${lat}%2C${lng}`
}

export default function ShootForm({ initial, onSaved }: { initial?: any; onSaved: (shoot: any) => void }) {
  const isEdit = !!initial?.id
  const [people, setPeople] = useState<Person[]>([])
  const [clients, setClients] = useState<Option[]>([])
  const [projects, setProjects] = useState<Option[]>([])
  const [tasks, setTasks] = useState<Option[]>([])

  const [title, setTitle] = useState(initial?.title ?? '')
  const [clientId, setClientId] = useState<string>(initial?.client_id ?? '')
  const [projectId, setProjectId] = useState<string>(initial?.project_id ?? '')
  const [taskId, setTaskId] = useState<string>(initial?.task_id ?? '')
  const [day, setDay] = useState(dubaiDate(initial?.call_at))
  const [callTime, setCallTime] = useState(dubaiClock(initial?.call_at) || '08:00')
  const [wrapTime, setWrapTime] = useState(dubaiClock(initial?.wrap_at))
  const [locationName, setLocationName] = useState(initial?.location_name ?? '')
  const [address, setAddress] = useState(initial?.address ?? '')
  const [mapsUrl, setMapsUrl] = useState(initial?.maps_url ?? '')
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(initial?.lat != null && initial?.lng != null ? { lat: initial.lat, lng: initial.lng } : null)
  const [places, setPlaces] = useState<{ label: string; lat: number; lng: number }[]>([])
  const [finding, setFinding] = useState(false)
  const [crew, setCrew] = useState<{ user_id: string; role: string }[]>((initial?.crew ?? []).map((c: any) => ({ user_id: c.user_id, role: c.role ?? '' })))
  const [crewPick, setCrewPick] = useState('')
  const [gear, setGear] = useState<string>((initial?.gear ?? []).join('\n'))
  const [contacts, setContacts] = useState<ContactDraft[]>((initial?.contacts ?? []).map((c: any) => ({ name: c.name ?? '', role: c.role ?? '', phone: c.phone ?? '' })))
  const [shots, setShots] = useState<ShotDraft[]>((initial?.shots ?? []).map((s: any) => ({ key: s.id, id: s.id, title: s.title })))
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([fetch('/api/profiles').then((r) => r.json()), fetch('/api/clients').then((r) => r.json()), fetch('/api/projects').then((r) => r.json())])
      .then(([p, c, pr]) => {
        setPeople(Array.isArray(p) ? p.filter((x: Person) => x.role !== 'contractor') : [])
        setClients(Array.isArray(c) ? c.map((x: any) => ({ id: x.id, name: x.company_name })) : [])
        setProjects(Array.isArray(pr) ? pr.filter((x: any) => (x.status !== 'completed' && x.status !== 'cancelled') || x.id === initial?.project_id).map((x: any) => ({ id: x.id, name: x.name, client_id: x.client_id })) : [])
      })
      .catch(() => {})
  }, [initial?.project_id])

  // The optional "shoot task" (for the crew's timer) — tasks of the chosen project / client.
  useEffect(() => {
    if (!projectId && !clientId) { setTasks([]); return }
    const supabase = createClient()
    let q = supabase.from('tasks').select('id, title').neq('status', 'done').order('created_at', { ascending: false }).limit(100)
    q = projectId ? q.eq('project_id', projectId) : q.eq('client_id', clientId)
    q.then(({ data }) => setTasks((data ?? []).map((t: any) => ({ id: t.id, name: t.title }))))
  }, [projectId, clientId])

  const projectOptions = useMemo(() => (clientId ? projects.filter((p) => p.client_id === clientId) : projects), [projects, clientId])
  const personName = (id: string) => people.find((p) => p.id === id)?.full_name ?? people.find((p) => p.id === id)?.email ?? 'Teammate'

  const find = async () => {
    const q = (mapsUrl.trim() || address.trim() || locationName.trim())
    if (!q) { setError('Type an address or paste a Google/Apple Maps link first'); return }
    setFinding(true); setError(''); setPlaces([])
    try {
      const res = await fetch(`/api/shoots/geocode?q=${encodeURIComponent(q)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Not found')
      if (data.length === 1) setPin({ lat: data[0].lat, lng: data[0].lng })
      setPlaces(data.length > 1 ? data : [])
      if (!data.length) setError('No match — try a fuller address or paste a Maps link')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setFinding(false)
    }
  }

  const moveShot = (i: number, d: -1 | 1) => setShots((s) => {
    const j = i + d
    if (j < 0 || j >= s.length) return s
    const next = [...s]
    ;[next[i], next[j]] = [next[j], next[i]]
    return next
  })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const callAt = toIso(day, callTime)
    if (!title.trim() || !callAt) { setError('Name, date and call time are required'); return }
    const wrapAt = wrapTime ? toIso(day, wrapTime) : null
    setSaving(true)
    const payload = {
      title: title.trim(), client_id: clientId || null, project_id: projectId || null, task_id: taskId || null,
      call_at: callAt, wrap_at: wrapAt,
      location_name: locationName.trim() || null, address: address.trim() || null, maps_url: mapsUrl.trim() || null,
      lat: pin?.lat ?? null, lng: pin?.lng ?? null,
      gear: gear.split('\n').map((g) => g.trim()).filter(Boolean),
      contacts: contacts.filter((c) => c.name.trim() || c.phone.trim()),
      notes: notes.trim() || null,
      crew: crew.map((c) => ({ user_id: c.user_id, role: c.role.trim() || null })),
      shots: shots.filter((s) => s.title.trim()).map((s) => ({ id: s.id, title: s.title.trim() })),
    }
    const res = await fetch(isEdit ? `/api/shoots/${initial.id}` : '/api/shoots', {
      method: isEdit ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setError(data.error ?? 'Something went wrong'); return }
    onSaved(data)
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <label className={labelClass}>Shoot name *</label>
        <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Moïse — March reels" required />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className={labelClass}>Date *</label>
          <input type="date" className={inputClass} value={day} onChange={(e) => setDay(e.target.value)} required />
        </div>
        <div>
          <label className={labelClass}>Call time *</label>
          <input type="time" className={inputClass} value={callTime} onChange={(e) => setCallTime(e.target.value)} required />
        </div>
        <div>
          <label className={labelClass}>Wrap (optional)</label>
          <input type="time" className={inputClass} value={wrapTime} onChange={(e) => setWrapTime(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-umber-700 -mt-3">Times are Dubai time.</p>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className={labelClass}>Client</label>
          <select className={inputClass} value={clientId} onChange={(e) => { setClientId(e.target.value); setProjectId(''); setTaskId('') }}>
            <option value="">No client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass}>Project</label>
          <select className={inputClass} value={projectId} onChange={(e) => { setProjectId(e.target.value); setTaskId('') }}>
            <option value="">No project</option>
            {projectOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass}>Shoot task (for the timer)</label>
          <select className={inputClass} value={taskId} onChange={(e) => setTaskId(e.target.value)} disabled={!tasks.length && !taskId}>
            <option value="">{tasks.length ? 'None' : 'Pick a client or project first'}</option>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            {taskId && !tasks.some((t) => t.id === taskId) && <option value={taskId}>{initial?.task?.title ?? 'Current task'}</option>}
          </select>
        </div>
      </div>

      <fieldset className="space-y-3 rounded-xl border border-sand-300 p-3 sm:p-4">
        <legend className="px-1 text-sm font-medium text-umber-800">Location</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={labelClass}>Place name</label>
            <input className={inputClass} value={locationName} onChange={(e) => setLocationName(e.target.value)} placeholder="e.g. Alserkal Avenue, Warehouse 45" />
          </div>
          <div>
            <label className={labelClass}>Address</label>
            <input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, area, city" />
          </div>
        </div>
        <div>
          <label className={labelClass}>Google / Apple Maps link (optional)</label>
          <div className="flex gap-2">
            <input className={inputClass} value={mapsUrl} onChange={(e) => setMapsUrl(e.target.value)} placeholder="https://maps.app.goo.gl/…" />
            <button type="button" onClick={find} className="btn-secondary btn-sm flex-shrink-0" disabled={finding}>
              {finding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />} Pin it
            </button>
          </div>
          <p className="text-xs text-umber-700 mt-1">Paste a Maps link, or fill in the address and tap “Pin it”. The pin is what crew check-in is measured against (300 m).</p>
        </div>
        {places.length > 0 && (
          <ul className="space-y-1">
            {places.map((p, i) => (
              <li key={i}>
                <button type="button" onClick={() => { setPin({ lat: p.lat, lng: p.lng }); setPlaces([]) }} className="w-full text-left text-sm px-3 py-2 rounded-lg hover:bg-paper-100 border border-sand-300">
                  <MapPin className="inline w-3.5 h-3.5 mr-1 text-brand-600" />{p.label}
                </button>
              </li>
            ))}
          </ul>
        )}
        {pin && (
          <div className="space-y-2">
            <iframe title="Shoot location" src={osmEmbed(pin.lat, pin.lng)} className="w-full h-48 rounded-lg border border-sand-300" loading="lazy" />
            <div className="flex items-center justify-between text-xs text-umber-700">
              <span>Pinned at {pin.lat.toFixed(5)}, {pin.lng.toFixed(5)} · © OpenStreetMap</span>
              <button type="button" onClick={() => setPin(null)} className="text-brand-700 hover:underline">Remove pin</button>
            </div>
          </div>
        )}
      </fieldset>

      <div>
        <label className={labelClass}>Crew</label>
        <div className="flex gap-2 mb-2">
          <select className={inputClass} value={crewPick} onChange={(e) => setCrewPick(e.target.value)}>
            <option value="">Add a teammate…</option>
            {people.filter((p) => !crew.some((c) => c.user_id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.full_name ?? p.email}</option>)}
          </select>
          <button type="button" className="btn-secondary btn-sm flex-shrink-0" onClick={() => { if (crewPick) { setCrew((c) => [...c, { user_id: crewPick, role: '' }]); setCrewPick('') } }}>Add</button>
        </div>
        <div className="space-y-1.5">
          {crew.map((c, i) => (
            <div key={c.user_id} className="flex items-center gap-2 bg-paper-100 rounded-lg px-3 py-1.5">
              <span className="text-sm flex-1 min-w-0 truncate">{personName(c.user_id)}</span>
              <input className="input !py-1 w-36 sm:w-44 text-sm" placeholder="Role (DOP, Director…)" value={c.role} onChange={(e) => setCrew((all) => all.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))} />
              <button type="button" aria-label="Remove" onClick={() => setCrew((all) => all.filter((_, j) => j !== i))} className="text-umber-700 hover:text-red-600"><X className="w-4 h-4" /></button>
            </div>
          ))}
          {!crew.length && <p className="text-xs text-umber-700">No crew yet — they’ll get a notification when added.</p>}
        </div>
      </div>

      <div>
        <label className={labelClass}>Shot list</label>
        <div className="space-y-1.5">
          {shots.map((s, i) => (
            <div key={s.key} className="flex items-center gap-1.5">
              <span className="w-6 text-right text-xs text-umber-700 tabular-nums">{i + 1}.</span>
              <input className="input !py-1.5 flex-1 text-sm" value={s.title} onChange={(e) => setShots((all) => all.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} placeholder="Wide of the storefront at golden hour" />
              <button type="button" aria-label="Move up" onClick={() => moveShot(i, -1)} className="p-1 text-umber-700 hover:text-brand-700"><ArrowUp className="w-3.5 h-3.5" /></button>
              <button type="button" aria-label="Move down" onClick={() => moveShot(i, 1)} className="p-1 text-umber-700 hover:text-brand-700"><ArrowDown className="w-3.5 h-3.5" /></button>
              <button type="button" aria-label="Remove" onClick={() => setShots((all) => all.filter((_, j) => j !== i))} className="p-1 text-umber-700 hover:text-red-600"><X className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setShots((s) => [...s, { key: newKey(), id: null, title: '' }])} className="btn-ghost btn-sm mt-2"><Plus className="w-3.5 h-3.5" /> Add shot</button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>Gear list (one per line)</label>
          <textarea className={inputClass} rows={5} value={gear} onChange={(e) => setGear(e.target.value)} placeholder={'Sony FX3 + 24-70\n2× Aputure 300d\nRode wireless kit'} />
        </div>
        <div>
          <label className={labelClass}>On-site contacts</label>
          <div className="space-y-1.5">
            {contacts.map((c, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-1.5">
                <input className="input !py-1.5 text-sm" placeholder="Name" value={c.name} onChange={(e) => setContacts((all) => all.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <input className="input !py-1.5 text-sm" placeholder="Phone" inputMode="tel" value={c.phone} onChange={(e) => setContacts((all) => all.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} />
                <button type="button" aria-label="Remove" onClick={() => setContacts((all) => all.filter((_, j) => j !== i))} className="p-1 text-umber-700 hover:text-red-600"><X className="w-4 h-4" /></button>
                <input className="input !py-1.5 text-sm col-span-2" placeholder="Role (location manager, talent…)" value={c.role} onChange={(e) => setContacts((all) => all.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))} />
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setContacts((c) => [...c, { name: '', role: '', phone: '' }])} className="btn-ghost btn-sm mt-2"><Plus className="w-3.5 h-3.5" /> Add contact</button>
        </div>
      </div>

      <div>
        <label className={labelClass}>Notes for the crew</label>
        <textarea className={inputClass} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Parking, dress code, permits, brand do’s and don’ts…" />
      </div>

      {error && <p className="text-red-600 text-sm">{error}</p>}
      <button type="submit" className="btn-primary w-full justify-center" disabled={saving}>
        {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Plan shoot'}
      </button>
    </form>
  )
}
