import type { SupabaseClient } from '@supabase/supabase-js'
import { eachDay, getHolidays, getLeaveSettings, type LeaveType } from '@/lib/leave'

/** Daily attendance per person, from Mesh Tracker blocks and timer entries:
 *  first activity in, last activity out, and time worked ("in 9:12 · out
 *  18:40 · 7h 20m"). Tracker blocks are the truth for tracked time (deleted
 *  blocks don't count); timer/manual entries the tracker didn't record add
 *  on top. Dubai calendar days (UTC+4, no DST). */
export type AttendanceDay = {
  day: string
  first_in: string | null
  last_out: string | null
  worked_seconds: number
  running: boolean
  leave: { type: LeaveType; half: boolean } | null
  holiday: string | null
  weekend: boolean
}

const dubaiDay = (iso: string) => new Date(Date.parse(iso) + 4 * 3600_000).toISOString().slice(0, 10)

export async function attendanceFor(db: SupabaseClient, userIds: string[], from: string, to: string) {
  const start = new Date(`${from}T00:00:00+04:00`).toISOString()
  const end = new Date(Date.parse(`${to}T00:00:00+04:00`) + 86400_000).toISOString()
  const days = eachDay(from, to)
  const [settings, holidays, { data: blocks }, { data: entries }, { data: leave }] = await Promise.all([
    getLeaveSettings(db),
    getHolidays(db, from, to),
    db.from('tracker_blocks').select('user_id, block_start, tracked_seconds, time_entry_id')
      .in('user_id', userIds).is('deleted_at', null).gte('block_start', start).lt('block_start', end).limit(20000),
    db.from('time_entries').select('id, user_id, minutes, started_at, ended_at, entry_date')
      .in('user_id', userIds).gte('entry_date', shift(from, -1)).lte('entry_date', shift(to, 1)).limit(5000),
    db.from('leave_requests').select('user_id, type, start_date, end_date, start_half, end_half')
      .in('user_id', userIds).eq('status', 'approved').lte('start_date', to).gte('end_date', from),
  ])
  const holidayBy = new Map(holidays.map((h) => [h.day, h.name]))
  const now = Date.now()

  const out = new Map<string, Map<string, AttendanceDay>>()
  const cell = (u: string, d: string) => {
    let m = out.get(u)
    if (!m) out.set(u, (m = new Map()))
    let c = m.get(d)
    if (!c) {
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay()
      m.set(d, (c = { day: d, first_in: null, last_out: null, worked_seconds: 0, running: false, leave: null, holiday: holidayBy.get(d) ?? null, weekend: settings.weekend_days.includes(dow) }))
    }
    return c
  }
  const widen = (c: AttendanceDay, inAt: number, outAt: number) => {
    if (!c.first_in || inAt < Date.parse(c.first_in)) c.first_in = new Date(inAt).toISOString()
    if (!c.last_out || outAt > Date.parse(c.last_out)) c.last_out = new Date(outAt).toISOString()
  }

  for (const u of userIds) for (const d of days) cell(u, d)

  const trackedEntries = new Set<string>()
  for (const b of blocks ?? []) {
    const d = dubaiDay(b.block_start)
    if (d < from || d > to) continue
    const c = cell(b.user_id, d)
    const t = Date.parse(b.block_start)
    const secs = Math.max(0, Math.min(600, b.tracked_seconds))
    c.worked_seconds += secs
    // A part-filled block: the timer started late in it (first) or stopped early (last).
    widen(c, t + (600 - secs) * 1000, t + secs * 1000)
    if (b.time_entry_id) trackedEntries.add(b.time_entry_id)
  }

  for (const e of entries ?? []) {
    if (e.started_at) {
      const d = dubaiDay(e.started_at)
      if (d < from || d > to) continue
      const c = cell(e.user_id, d)
      const s = Date.parse(e.started_at)
      const running = !e.ended_at
      const f = running ? now : Date.parse(e.ended_at)
      widen(c, s, f)
      if (running) c.running = true
      if (!trackedEntries.has(e.id)) c.worked_seconds += running ? Math.max(0, Math.round((now - s) / 1000)) : (e.minutes ?? 0) * 60
    } else if (e.entry_date >= from && e.entry_date <= to) {
      // Typed-in time with no clock times: counts as worked, but no in/out.
      cell(e.user_id, e.entry_date).worked_seconds += (e.minutes ?? 0) * 60
    }
  }

  for (const r of leave ?? []) {
    for (const d of eachDay(r.start_date, r.end_date)) {
      if (d < from || d > to) continue
      const half = (d === r.start_date && r.start_half) || (d === r.end_date && r.end_date !== r.start_date && r.end_half)
      cell(r.user_id, d).leave = { type: r.type, half }
    }
  }
  return out
}

function shift(d: string, n: number) {
  return new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)
}
