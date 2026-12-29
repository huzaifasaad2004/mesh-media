import type { SupabaseClient } from '@supabase/supabase-js'
import { freeBusy, isGoogleCalendarConnected } from '@/lib/google/calendar'

// Shared availability for booking. Everything is worked out in Asia/Dubai
// (UTC+4, no daylight saving). A person is busy when any of these say so:
//   • their Google calendar (free/busy only — no titles leave Google)
//   • meetings they're invited to · shoots they're crewed on · approved leave
// Nothing here returns what someone is doing, only when they're not free.

const OFFSET_MS = 4 * 60 * 60 * 1000
const MIN = 60 * 1000
export type Interval = { start: number; end: number } // epoch ms
export type BookingSettings = {
  work_days: number[]; day_start: string; day_end: string
  friday_break_start: string | null; friday_break_end: string | null
  min_notice_hours: number; horizon_days: number; buffer_minutes: number
}
export type BookingType = {
  id: string; name: string; description: string | null; kind: 'meeting' | 'shoot'; duration_minutes: number
  people: string[]; client_bookable: boolean; public_bookable: boolean; active: boolean; position: number
}

export const DEFAULT_SETTINGS: BookingSettings = {
  work_days: [1, 2, 3, 4, 5, 6], day_start: '10:00', day_end: '18:00', friday_break_start: '12:00', friday_break_end: '14:30',
  min_notice_hours: 24, horizon_days: 30, buffer_minutes: 15,
}

const hm = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0) }
/** Dubai calendar date (YYYY-MM-DD) for an instant. */
export const dubaiDate = (ms: number) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10)
/** Instant for a Dubai date + minutes after midnight. */
const at = (date: string, minutes: number) => Date.parse(`${date}T00:00:00Z`) - OFFSET_MS + minutes * MIN
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

export async function loadSettings(db: SupabaseClient): Promise<BookingSettings> {
  const { data } = await db.from('booking_settings').select('*').eq('id', 1).maybeSingle()
  return { ...DEFAULT_SETTINGS, ...(data ?? {}) } as BookingSettings
}

/** Open hours on one Dubai date (empty on days off). */
export function openWindows(date: string, s: BookingSettings): Interval[] {
  const wd = weekday(date)
  if (!s.work_days.includes(wd)) return []
  const day = { start: at(date, hm(s.day_start)), end: at(date, hm(s.day_end)) }
  if (wd === 5 && s.friday_break_start && s.friday_break_end) {
    const b = { start: at(date, hm(s.friday_break_start)), end: at(date, hm(s.friday_break_end)) }
    return [{ start: day.start, end: Math.min(day.end, b.start) }, { start: Math.max(day.start, b.end), end: day.end }].filter((w) => w.end > w.start)
  }
  return [day]
}

/** Busy intervals per person between from and to. `linked` = people whose
 *  Google calendar we could read (others still count meetings/shoots/leave). */
export async function busyFor(db: SupabaseClient, people: string[], from: number, to: number): Promise<{ busy: Record<string, Interval[]>; linked: Record<string, boolean> }> {
  const busy: Record<string, Interval[]> = Object.fromEntries(people.map((p) => [p, []]))
  const linked: Record<string, boolean> = Object.fromEntries(people.map((p) => [p, false]))
  if (!people.length) return { busy, linked }
  const fromIso = new Date(from).toISOString(); const toIso = new Date(to).toISOString()
  const push = (p: string, s: number, e: number) => { if (busy[p] && e > s) busy[p].push({ start: s, end: e }) }

  const [profiles, meetings, shoots, leave, google] = await Promise.all([
    db.from('profiles').select('id, email').in('id', people),
    db.from('meeting_attendees').select('user_id, meeting:meetings!inner(start_time, end_time, status)')
      .in('user_id', people).eq('meeting.status', 'scheduled').lt('meeting.start_time', toIso).gt('meeting.end_time', fromIso),
    db.from('shoot_crew').select('user_id, shoot:shoots!inner(call_at, wrap_at, status)')
      .in('user_id', people).eq('shoot.status', 'planned').lt('shoot.call_at', toIso),
    db.from('leave_requests').select('user_id, start_date, end_date').in('user_id', people).eq('status', 'approved')
      .lte('start_date', dubaiDate(to)).gte('end_date', dubaiDate(from)),
    db.from('google_oauth_tokens').select('connected_by').eq('provider', 'google').maybeSingle(),
  ])

  for (const m of (meetings.data ?? []) as any[]) push(m.user_id, Date.parse(m.meeting.start_time), Date.parse(m.meeting.end_time))
  for (const s of (shoots.data ?? []) as any[]) {
    const start = Date.parse(s.shoot.call_at)
    const end = s.shoot.wrap_at ? Date.parse(s.shoot.wrap_at) : start + 8 * 60 * MIN
    if (end > from) push(s.user_id, start, end)
  }
  for (const l of (leave.data ?? []) as any[]) push(l.user_id, at(l.start_date, 0), at(addDays(l.end_date, 1), 0))

  // Google free/busy. The person who connected Google is read as 'primary'.
  if (await isGoogleCalendarConnected()) {
    const owner = (google.data as any)?.connected_by as string | undefined
    const emailOf = new Map(((profiles.data ?? []) as any[]).map((p) => [p.id as string, (p.email as string | null) ?? null]))
    const ids = people.map((p) => (p === owner ? 'primary' : emailOf.get(p))).filter((x): x is string => !!x)
    try {
      const fb = await freeBusy(ids, fromIso, toIso)
      for (const p of people) {
        const key = p === owner ? 'primary' : emailOf.get(p)
        if (!key || !fb.busy[key]) continue
        linked[p] = true
        for (const b of fb.busy[key]) push(p, Date.parse(b.start), Date.parse(b.end))
      }
    } catch (e: any) {
      console.error('Google free/busy failed:', e?.message)
    }
  }
  return { busy, linked }
}

const overlaps = (a: Interval, list: Interval[]) => list.some((b) => a.start < b.end && b.start < a.end)

/** Start times (epoch ms) where everyone in `people` is free for `minutes`,
 *  grouped by Dubai date, from `fromDate` for `days` days. */
export async function freeSlots(db: SupabaseClient, opts: { people: string[]; minutes: number; fromDate?: string; days?: number; settings?: BookingSettings; stepMinutes?: number }) {
  const s = opts.settings ?? await loadSettings(db)
  const now = Date.now()
  const earliest = now + s.min_notice_hours * 60 * MIN
  const first = opts.fromDate && opts.fromDate > dubaiDate(earliest) ? opts.fromDate : dubaiDate(earliest)
  const days = Math.min(opts.days ?? 14, s.horizon_days)
  const last = addDays(dubaiDate(now), s.horizon_days)
  const dates: string[] = []
  for (let d = first; dates.length < days && d <= last; d = addDays(d, 1)) dates.push(d)
  if (!dates.length) return { days: [] as { date: string; slots: string[] }[], linked: {} as Record<string, boolean> }

  const from = at(dates[0], 0); const to = at(addDays(dates[dates.length - 1], 1), 0)
  const { busy, linked } = await busyFor(db, opts.people, from, to)
  const all = Object.values(busy).flat()
  const buf = s.buffer_minutes * MIN
  const len = opts.minutes * MIN
  const step = (opts.stepMinutes ?? (opts.minutes >= 240 ? 60 : 30)) * MIN

  const out = dates.map((date) => {
    const slots: string[] = []
    for (const w of openWindows(date, s)) {
      for (let t = w.start; t + len <= w.end; t += step) {
        if (t < earliest) continue
        if (overlaps({ start: t - buf, end: t + len + buf }, all)) continue
        slots.push(new Date(t).toISOString())
      }
    }
    return { date, slots }
  })
  return { days: out, linked }
}

/** True when the slot is still bookable for everyone (checked again on booking). */
export async function slotStillFree(db: SupabaseClient, people: string[], startIso: string, minutes: number) {
  const s = await loadSettings(db)
  const start = Date.parse(startIso)
  if (!Number.isFinite(start) || start < Date.now() + s.min_notice_hours * 60 * MIN) return false
  const date = dubaiDate(start)
  const inHours = openWindows(date, s).some((w) => start >= w.start && start + minutes * MIN <= w.end)
  if (!inHours) return false
  const buf = s.buffer_minutes * MIN
  const { busy } = await busyFor(db, people, start - buf, start + minutes * MIN + buf)
  return !overlaps({ start: start - buf, end: start + minutes * MIN + buf }, Object.values(busy).flat())
}
