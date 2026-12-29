import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MANAGERS, serviceRole, type Authed } from '@/lib/apiAuth'
import type { Role } from '@/lib/roles'

/**
 * Shoot Day — shared server helpers (supabase/migrations/20261207110000_field_shortcuts.sql).
 *
 *  - Who may do what: managers (owner/admin/manager) and the person who
 *    planned a shoot manage it; crew tick shots, check in and upload footage;
 *    viewers and everyone else only read (RLS: can_see_shoot()).
 *  - Check-in is verified against the pin: within CHECKIN_RADIUS_M (plus a
 *    little for GPS accuracy).
 *  - Weather: MET Norway (free, no key, commercial use allowed with credit),
 *    sunrise/sunset computed here.
 *  - Locations: Google / Apple Maps links are read for their coordinates;
 *    addresses are looked up on OpenStreetMap (Nominatim, free, no key).
 */

export const CHECKIN_RADIUS_M = 300
/** Extra metres allowed for a phone's reported GPS accuracy (capped). */
const ACCURACY_ALLOWANCE_MAX_M = 150
export const FOOTAGE_BUCKET = 'project-files'

export type ShootRow = {
  id: string; title: string; client_id: string | null; project_id: string | null; task_id: string | null
  call_at: string; wrap_at: string | null; location_name: string | null; address: string | null
  lat: number | null; lng: number | null; maps_url: string | null; gear: string[]; contacts: { name: string; role?: string | null; phone?: string | null }[]
  notes: string | null; status: 'planned' | 'wrapped' | 'cancelled'; created_by: string | null; created_at: string; updated_at: string
}

/** True when the shoots tables aren't there yet (migration not applied). */
export function isMissingTable(error: any) {
  const msg = `${error?.message ?? ''}`
  return error?.code === '42P01' || error?.code === 'PGRST205' || /relation .*shoot.* does not exist|could not find the table/i.test(msg)
}

export const notSetUp = () => NextResponse.json({ error: 'Shoots aren’t set up yet — the database update hasn’t been applied.', setup: true }, { status: 503 })

export const isManagerRole = (role: Role | string) => (MANAGERS as string[]).includes(role)

/** Loads a shoot the caller can see (RLS) and says what they may do with it. */
export async function shootAccess(auth: Authed, shootId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(shootId)) return { error: NextResponse.json({ error: 'Shoot not found' }, { status: 404 }) } as const
  const { data: shoot, error } = await auth.db.from('shoots').select('*').eq('id', shootId).maybeSingle()
  if (error) return { error: isMissingTable(error) ? notSetUp() : NextResponse.json({ error: error.message }, { status: 400 }) } as const
  if (!shoot) return { error: NextResponse.json({ error: 'Shoot not found' }, { status: 404 }) } as const
  const { data: crewRow } = await auth.db.from('shoot_crew').select('user_id').eq('shoot_id', shootId).eq('user_id', auth.user.id).maybeSingle()
  const isCrew = !!crewRow
  const canManage = isManagerRole(auth.role) || (shoot as ShootRow).created_by === auth.user.id
  return { shoot: shoot as ShootRow, isCrew, canManage, canWork: isCrew || canManage } as const
}

/* ───────────── input cleaning ───────────── */

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const num = (v: unknown, lo: number, hi: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null
}
const uuid = (v: unknown) => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null)
const iso = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null
  const t = new Date(v)
  return Number.isNaN(t.getTime()) ? null : t.toISOString()
}

/** The editable fields of a shoot, from a request body. `partial` keeps
 *  missing keys out (PUT); otherwise required fields are checked (POST). */
export function cleanShootFields(b: any, partial: boolean): { fields: Record<string, unknown>; error?: string } {
  const f: Record<string, unknown> = {}
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b ?? {}, k)
  if (!partial || has('title')) {
    const title = str(b?.title, 160)
    if (!title) return { fields: f, error: 'Give the shoot a name' }
    f.title = title
  }
  if (!partial || has('call_at')) {
    const callAt = iso(b?.call_at)
    if (!callAt) return { fields: f, error: 'Pick the date and call time' }
    f.call_at = callAt
  }
  if (has('wrap_at')) f.wrap_at = iso(b.wrap_at)
  for (const k of ['client_id', 'project_id', 'task_id']) if (has(k)) f[k] = uuid(b[k])
  if (has('location_name')) f.location_name = str(b.location_name, 200)
  if (has('address')) f.address = str(b.address, 500)
  if (has('maps_url')) f.maps_url = str(b.maps_url, 1000)
  if (has('lat') || has('lng')) {
    const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180)
    f.lat = lat !== null && lng !== null ? lat : null
    f.lng = lat !== null && lng !== null ? lng : null
  }
  if (has('notes')) f.notes = str(b.notes, 5000)
  if (has('gear')) {
    f.gear = (Array.isArray(b.gear) ? b.gear : []).map((g: unknown) => str(g, 120)).filter(Boolean).slice(0, 100)
  }
  if (has('contacts')) {
    f.contacts = (Array.isArray(b.contacts) ? b.contacts : [])
      .map((c: any) => ({ name: str(c?.name, 120), role: str(c?.role, 80), phone: str(c?.phone, 40) }))
      .filter((c: any) => c.name || c.phone)
      .slice(0, 30)
  }
  if (has('moodboard')) {
    // Reference images / screenshots / links (Pinterest, Instagram, YouTube…).
    const items = (Array.isArray(b.moodboard) ? b.moodboard : [])
      .map((m: any) => ({
        kind: m?.kind === 'image' ? 'image' : 'link',
        url: str(m?.url, 2000),
        title: str(m?.title, 160),
        note: str(m?.note, 500),
      }))
      .filter((m: any) => m.url && /^https:\/\/\S+$/i.test(m.url))
    if (items.length > 40) return { fields: f, error: 'A mood board can hold up to 40 references' }
    f.moodboard = items
  }
  if (has('status')) {
    if (!['planned', 'wrapped', 'cancelled'].includes(b.status)) return { fields: f, error: 'Unknown status' }
    f.status = b.status
  }
  if (f.wrap_at && f.call_at && Date.parse(f.wrap_at as string) < Date.parse(f.call_at as string)) {
    return { fields: f, error: 'Wrap time is before the call time' }
  }
  return { fields: f }
}

export type CrewInput = { user_id: string; role: string | null; call_at?: string | null }
export function cleanCrew(v: unknown): CrewInput[] | null {
  if (!Array.isArray(v)) return null
  const seen = new Set<string>()
  const out: CrewInput[] = []
  for (const c of v) {
    const id = uuid((c as any)?.user_id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    // call_at: a personal call time (optional). Left out = keep what's saved.
    const has = Object.prototype.hasOwnProperty.call(c ?? {}, 'call_at')
    out.push({ user_id: id, role: str((c as any)?.role, 80), ...(has ? { call_at: iso((c as any).call_at) } : {}) })
  }
  return out.slice(0, 60)
}

export type ShotInput = { id: string | null; title: string; notes: string | null; kind: 'shot' | 'task'; ref_url: string | null }
export function cleanShots(v: unknown): ShotInput[] | null {
  if (!Array.isArray(v)) return null
  return v
    .map((s: any) => ({
      id: uuid(s?.id), title: str(typeof s === 'string' ? s : s?.title, 300) ?? '', notes: str(s?.notes, 1000),
      kind: (s?.kind === 'task' ? 'task' : 'shot') as 'shot' | 'task',
      ref_url: (() => { const u = str(s?.ref_url, 2000); return u && /^https:\/\/\S+$/i.test(u) ? u : null })(),
    }))
    .filter((s) => s.title)
    .slice(0, 300)
}

/** Crew must be real staff (not clients/contractors, not archived). */
export async function validStaffIds(ids: string[]) {
  if (!ids.length) return new Set<string>()
  const { data } = await serviceRole().from('profiles').select('id, role, archived_at').in('id', ids)
  return new Set((data ?? []).filter((p: any) => !p.archived_at && !['client', 'contractor'].includes(p.role)).map((p: any) => p.id as string))
}

/** Replace a shoot's crew, keeping check-ins of people who stay. Returns
 *  the ids that were newly added (to tell them). */
export async function saveCrew(db: SupabaseClient, shootId: string, crew: CrewInput[]) {
  const ok = await validStaffIds(crew.map((c) => c.user_id))
  const wanted = crew.filter((c) => ok.has(c.user_id))
  const { data: existing } = await db.from('shoot_crew').select('user_id').eq('shoot_id', shootId)
  const before = new Set((existing ?? []).map((r: any) => r.user_id as string))
  const keep = new Set(wanted.map((c) => c.user_id))
  const removed = Array.from(before).filter((id) => !keep.has(id))
  if (removed.length) await db.from('shoot_crew').delete().eq('shoot_id', shootId).in('user_id', removed)
  if (wanted.length) {
    // Upsert only the role, so check-in columns of existing crew survive.
    const { error } = await db.from('shoot_crew').upsert(wanted.map((c) => ({ shoot_id: shootId, user_id: c.user_id, role: c.role, ...(c.call_at !== undefined ? { call_at: c.call_at } : {}) })), { onConflict: 'shoot_id,user_id' })
    if (error) throw new Error(error.message)
  }
  return wanted.map((c) => c.user_id).filter((id) => !before.has(id))
}

/** Replace the shot list, keeping the ticked state of shots that stay. */
export async function saveShots(db: SupabaseClient, shootId: string, shots: ShotInput[]) {
  const { data: existing } = await db.from('shoot_shots').select('id').eq('shoot_id', shootId)
  const keepIds = new Set(shots.map((s) => s.id).filter(Boolean) as string[])
  const known = new Set((existing ?? []).map((r: any) => r.id as string))
  const removed = Array.from(known).filter((id) => !keepIds.has(id))
  if (removed.length) await db.from('shoot_shots').delete().eq('shoot_id', shootId).in('id', removed)
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i]
    if (s.id && known.has(s.id)) {
      await db.from('shoot_shots').update({ title: s.title, notes: s.notes, position: i, kind: s.kind, ref_url: s.ref_url }).eq('id', s.id).eq('shoot_id', shootId)
    } else {
      const { error } = await db.from('shoot_shots').insert({ shoot_id: shootId, title: s.title, notes: s.notes, position: i, kind: s.kind, ref_url: s.ref_url })
      if (error) throw new Error(error.message)
    }
  }
}

/* ───────────── time ───────────── */

/** A time the phone recorded while offline. Accepted only within the last
 *  24 hours and never in the future; otherwise null (= now). */
export function clientTime(value: unknown): Date | null {
  if (typeof value !== 'string') return null
  const t = new Date(value)
  const now = Date.now()
  if (Number.isNaN(t.getTime()) || t.getTime() > now + 120_000 || t.getTime() < now - 24 * 3600_000) return null
  return new Date(Math.min(t.getTime(), now))
}

export const dubaiDay = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })
export const dubaiTime = (d: Date | string) => new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' })
export const dubaiDateLabel = (d: Date | string) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Dubai', weekday: 'short', day: 'numeric', month: 'short' })

/* ───────────── distance ───────────── */

/** Great-circle distance in metres. */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export const withinCheckIn = (distance: number, accuracy: number | null) =>
  distance - Math.min(Math.max(accuracy ?? 0, 0), ACCURACY_ALLOWANCE_MAX_M) <= CHECKIN_RADIUS_M

export const fmtDistance = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`)

/* ───────────── map links & address search ───────────── */

const coordPair = (a: string, b: string) => {
  const lat = Number(a), lng = Number(b)
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat, lng } : null
}

/** Coordinates from a Google / Apple Maps link or a "25.19, 55.27" pair. */
export function coordsFromText(text: string): { lat: number; lng: number } | null {
  const s = decodeURIComponent(text.trim())
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, // Google place data (most precise)
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/, // Google viewport
    /[?&](?:q|query|ll|sll|daddr|destination|center|coordinates)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/,
  ]
  for (const p of patterns) {
    const m = p.exec(s)
    if (m) {
      const c = coordPair(m[1], m[2])
      if (c) return c
    }
  }
  return null
}

const MAP_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'maps.google.com', 'www.google.com', 'google.com', 'maps.apple.com', 'www.google.ae', 'google.ae'])

/** Short share links (maps.app.goo.gl/…) hide the coordinates behind a
 *  redirect — follow it (map hosts only, at most 4 hops). */
export async function resolveMapsLink(url: string): Promise<{ lat: number; lng: number } | null> {
  const direct = coordsFromText(url)
  if (direct) return direct
  let current = url.trim()
  for (let i = 0; i < 4; i++) {
    let host: string
    try {
      const u = new URL(current)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
      host = u.hostname.toLowerCase()
    } catch {
      return null
    }
    if (!MAP_HOSTS.has(host)) return null
    const res = await fetch(current, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MeshAgencyOS/1.0)' }, signal: AbortSignal.timeout(6000) }).catch(() => null)
    const next = res?.headers.get('location')
    if (!next) return null
    current = new URL(next, current).toString()
    const found = coordsFromText(current)
    if (found) return found
  }
  return null
}

export type Place = { label: string; lat: number; lng: number }

/** Address search on OpenStreetMap (free; ~1 request a second is fine). */
export async function searchPlaces(q: string): Promise<Place[]> {
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('limit', '5')
  url.searchParams.set('q', q.slice(0, 200))
  // Prefer the UAE without excluding the rest of the world.
  url.searchParams.set('viewbox', '51.5,26.5,56.5,22.5')
  url.searchParams.set('bounded', '0')
  url.searchParams.set('accept-language', 'en')
  const res = await fetch(url, { headers: { 'User-Agent': 'MeshAgencyOS/1.0 (shoot planner)' }, signal: AbortSignal.timeout(8000), next: { revalidate: 86400 } } as RequestInit)
  if (!res.ok) throw new Error('Address search is busy — try again in a moment')
  const rows = (await res.json()) as any[]
  return rows
    .map((r) => ({ label: String(r.display_name ?? ''), lat: Number(r.lat), lng: Number(r.lon) }))
    .filter((p) => p.label && Number.isFinite(p.lat) && Number.isFinite(p.lng))
}

/* ───────────── weather + daylight ───────────── */

/** Sunrise / sunset (UTC ISO) for a calendar day at a place — the standard
 *  sunrise equation, good to about a minute. Null in polar day/night. */
export function sunTimes(day: string, lat: number, lng: number): { sunrise: string | null; sunset: string | null } {
  const rad = Math.PI / 180
  const [y, m, d] = day.split('-').map(Number)
  const jDate = Date.UTC(y, m - 1, d, 12) / 86400000 + 2440587.5
  const n = Math.ceil(jDate - 2451545.0 + 0.0008)
  const jStar = n - lng / 360
  const M = (357.5291 + 0.98560028 * jStar) % 360
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad)
  const lambda = (M + C + 180 + 102.9372) % 360
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lambda * rad)
  const sinDec = Math.sin(lambda * rad) * Math.sin(23.4397 * rad)
  const cosDec = Math.cos(Math.asin(sinDec))
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sinDec) / (Math.cos(lat * rad) * cosDec)
  if (cosH < -1 || cosH > 1) return { sunrise: null, sunset: null }
  const H = Math.acos(cosH) / rad
  const toIso = (j: number) => new Date((j - 2440587.5) * 86400000).toISOString()
  return { sunrise: toIso(jTransit - H / 360), sunset: toIso(jTransit + H / 360) }
}

export type Condition = 'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'storm' | 'snow'
const CONDITION_LABEL: Record<Condition, string> = {
  clear: 'Clear', partly: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog / haze', rain: 'Rain', storm: 'Thunderstorms', snow: 'Snow',
}

function condition(symbol: string | null | undefined): Condition {
  const s = (symbol ?? '').replace(/_(day|night|polartwilight)$/, '')
  if (s.includes('thunder')) return 'storm'
  if (s.includes('snow') || s.includes('sleet')) return 'snow'
  if (s.includes('rain') || s.includes('drizzle')) return 'rain'
  if (s === 'fog') return 'fog'
  if (s === 'cloudy') return 'cloudy'
  if (s === 'partlycloudy' || s === 'fair') return 'partly'
  return 'clear'
}

export type ShootWeather = {
  available: true
  condition: Condition; label: string
  temp_min: number | null; temp_max: number | null; wind_max_kmh: number | null; rain_mm: number
  sunrise: string | null; sunset: string | null
  warnings: string[]
  source: string
}

/** Forecast for the shoot window (call → wrap, or call + 10 h). Forecasts
 *  reach about 9 days ahead; daylight times work for any date. */
export async function shootWeather(s: Pick<ShootRow, 'lat' | 'lng' | 'call_at' | 'wrap_at'>):
  Promise<ShootWeather | { available: false; reason: 'no_location' | 'too_far' | 'past' | 'unavailable'; sunrise?: string | null; sunset?: string | null }> {
  if (s.lat == null || s.lng == null) return { available: false, reason: 'no_location' }
  const day = dubaiDay(s.call_at)
  const sun = sunTimes(day, s.lat, s.lng)
  const start = Date.parse(s.call_at) - 3600_000
  const end = s.wrap_at ? Date.parse(s.wrap_at) : Date.parse(s.call_at) + 10 * 3600_000
  const now = Date.now()
  if (end < now - 3600_000) return { available: false, reason: 'past', ...sun }
  if (start > now + 9 * 86400_000) return { available: false, reason: 'too_far', ...sun }

  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${s.lat.toFixed(4)}&lon=${s.lng.toFixed(4)}`
  let series: any[] = []
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'MeshAgencyOS/1.0 (shoot planner)' },
      signal: AbortSignal.timeout(8000),
      next: { revalidate: 1800 },
    } as RequestInit)
    if (!res.ok) return { available: false, reason: 'unavailable', ...sun }
    series = ((await res.json()) as any)?.properties?.timeseries ?? []
  } catch {
    return { available: false, reason: 'unavailable', ...sun }
  }
  const window = series.filter((t) => {
    const at = Date.parse(t.time)
    return at >= start && at <= end
  })
  if (!window.length) return { available: false, reason: 'unavailable', ...sun }

  const temps = window.map((t) => t.data?.instant?.details?.air_temperature).filter((v: unknown): v is number => typeof v === 'number')
  const winds = window.map((t) => t.data?.instant?.details?.wind_speed).filter((v: unknown): v is number => typeof v === 'number')
  let rain = 0
  for (const t of window) {
    const one = t.data?.next_1_hours?.details?.precipitation_amount
    const six = t.data?.next_6_hours?.details?.precipitation_amount
    rain += typeof one === 'number' ? one : typeof six === 'number' ? six / 6 : 0
  }
  const callAt = Date.parse(s.call_at)
  const nearest = [...window].sort((a, b) => Math.abs(Date.parse(a.time) - callAt) - Math.abs(Date.parse(b.time) - callAt))[0]
  const symbol = nearest?.data?.next_1_hours?.summary?.symbol_code ?? nearest?.data?.next_6_hours?.summary?.symbol_code ?? nearest?.data?.next_12_hours?.summary?.symbol_code
  // The worst sky in the window decides the headline (rain beats sun).
  const order: Condition[] = ['clear', 'partly', 'cloudy', 'fog', 'rain', 'snow', 'storm']
  let worst = condition(symbol)
  for (const t of window) {
    const c = condition(t.data?.next_1_hours?.summary?.symbol_code ?? t.data?.next_6_hours?.summary?.symbol_code)
    if (order.indexOf(c) > order.indexOf(worst) && order.indexOf(c) >= order.indexOf('rain')) worst = c
  }
  const tMax = temps.length ? Math.round(Math.max(...temps)) : null
  const tMin = temps.length ? Math.round(Math.min(...temps)) : null
  const wind = winds.length ? Math.round(Math.max(...winds) * 3.6) : null
  const warnings: string[] = []
  if (tMax !== null && tMax >= 40) warnings.push('Extreme heat — plan shade, water and breaks')
  else if (tMax !== null && tMax >= 36) warnings.push('Very hot — bring water and shade')
  if (wind !== null && wind >= 35) warnings.push('Strong wind — secure stands, watch for dust')
  if (worst === 'rain' || worst === 'storm') warnings.push('Rain likely — pack rain covers')
  return {
    available: true, condition: worst, label: CONDITION_LABEL[worst],
    temp_min: tMin, temp_max: tMax, wind_max_kmh: wind, rain_mm: Math.round(rain * 10) / 10,
    ...sun, warnings, source: 'Forecast: MET Norway',
  }
}

/* ───────────── footage paths ───────────── */

export const safeFileName = (name: string) => (name || 'file').normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(-120)

/** Where one person's footage for a shoot goes in storage. Files show up in
 *  the client's folder (same bucket and layout as Files uploads). */
export const footagePrefix = (s: Pick<ShootRow, 'id' | 'client_id'>, userId: string) => `${s.client_id ?? 'unassigned'}/shoots/${s.id}/${userId}/`

const FOOTAGE_TYPES = /^(image|video|audio)\//
const RAW_EXT = /\.(arw|cr2|cr3|nef|dng|raf|orf|rw2|braw|r3d|mxf|mov|mp4|m4v|wav|heic|heif|jpg|jpeg|png)$/i
export const isFootageType = (type: string, name: string) => FOOTAGE_TYPES.test(type) || ((type === 'application/octet-stream' || !type) && RAW_EXT.test(name))

/** Signed one-time upload token for a footage path (valid ~2 hours). */
export async function signFootageUpload(path: string) {
  const { data, error } = await serviceRole().storage.from(FOOTAGE_BUCKET).createSignedUploadUrl(path)
  if (error || !data) throw new Error(error?.message ?? 'Upload could not start')
  return { path: data.path ?? path, token: data.token, signedUrl: data.signedUrl }
}
