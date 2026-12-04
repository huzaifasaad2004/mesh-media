/**
 * Date helpers for Aether — everything is in the agency's own timezone
 * (Asia/Dubai), so "this month" means the Dubai calendar month no matter
 * where the server (Vercel, UTC) runs.
 */

export const AGENCY_TZ = 'Asia/Dubai'

export const PERIODS = [
  'today', 'yesterday', 'this_week', 'last_week', 'next_7_days', 'this_month', 'last_month',
  'next_month', 'this_quarter', 'last_quarter', 'this_year', 'last_year', 'last_30_days',
  'last_90_days', 'all_time',
] as const
export type Period = typeof PERIODS[number]

const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
const at = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d))

/** Today's calendar date in Dubai as {y, m (0-based), d}. */
export function dubaiParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: AGENCY_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const v = (t: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === t)?.value)
  return { y: v('year'), m: v('month') - 1, d: v('day') }
}

/** YYYY-MM-DD for today in Dubai. */
export function dubaiToday(now = new Date()) {
  const { y, m, d } = dubaiParts(now)
  return iso(at(y, m, d))
}

/** e.g. "Saturday, 5 December 2026, 14:32" in Dubai time — for the system prompt. */
export function dubaiNowLabel(now = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: AGENCY_TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(now)
}

export interface DateRange { start: string | null; end: string | null; label: string }

/** Inclusive [start, end] YYYY-MM-DD range for a named period, in Dubai time. */
export function periodRange(period: Period, now = new Date()): DateRange {
  const { y, m, d } = dubaiParts(now)
  const today = at(y, m, d)
  const t = iso(today)
  const weekday = (today.getUTCDay() + 6) % 7 // Monday = 0
  switch (period) {
    case 'today': return { start: t, end: t, label: 'today' }
    case 'yesterday': { const s = iso(at(y, m, d - 1)); return { start: s, end: s, label: 'yesterday' } }
    case 'this_week': return { start: iso(at(y, m, d - weekday)), end: iso(at(y, m, d - weekday + 6)), label: 'this week (Mon–Sun)' }
    case 'last_week': return { start: iso(at(y, m, d - weekday - 7)), end: iso(at(y, m, d - weekday - 1)), label: 'last week' }
    case 'next_7_days': return { start: t, end: iso(at(y, m, d + 7)), label: 'the next 7 days' }
    case 'this_month': return { start: iso(at(y, m, 1)), end: iso(at(y, m + 1, 0)), label: monthLabel(y, m) }
    case 'last_month': return { start: iso(at(y, m - 1, 1)), end: iso(at(y, m, 0)), label: monthLabel(y, m - 1) }
    case 'next_month': return { start: iso(at(y, m + 1, 1)), end: iso(at(y, m + 2, 0)), label: monthLabel(y, m + 1) }
    case 'this_quarter': { const q = Math.floor(m / 3) * 3; return { start: iso(at(y, q, 1)), end: iso(at(y, q + 3, 0)), label: `Q${q / 3 + 1} ${y}` } }
    case 'last_quarter': { const q = Math.floor(m / 3) * 3 - 3; const s = at(y, q, 1); return { start: iso(s), end: iso(at(y, q + 3, 0)), label: `Q${Math.floor(s.getUTCMonth() / 3) + 1} ${s.getUTCFullYear()}` } }
    case 'this_year': return { start: `${y}-01-01`, end: `${y}-12-31`, label: String(y) }
    case 'last_year': return { start: `${y - 1}-01-01`, end: `${y - 1}-12-31`, label: String(y - 1) }
    case 'last_30_days': return { start: iso(at(y, m, d - 29)), end: t, label: 'the last 30 days' }
    case 'last_90_days': return { start: iso(at(y, m, d - 89)), end: t, label: 'the last 90 days' }
    case 'all_time':
    default: return { start: null, end: null, label: 'all time' }
  }
}

function monthLabel(y: number, m: number) {
  const dt = at(y, m, 1)
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dt)
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Resolve tool args {period?, start_date?, end_date?} → a range. Explicit dates win. */
export function resolveRange(args: { period?: string; start_date?: string; end_date?: string }, fallback: Period = 'this_month'): DateRange {
  const s = typeof args.start_date === 'string' && DATE_RE.test(args.start_date) ? args.start_date : null
  const e = typeof args.end_date === 'string' && DATE_RE.test(args.end_date) ? args.end_date : null
  if (s || e) return { start: s, end: e, label: `${s ?? 'the beginning'} to ${e ?? 'today'}` }
  const p = (PERIODS as readonly string[]).includes(args.period ?? '') ? (args.period as Period) : fallback
  return periodRange(p)
}

/** Is a YYYY-MM-DD (or ISO timestamp) inside the inclusive range? Timestamps are read in Dubai time. */
export function inRange(value: string | null | undefined, range: DateRange): boolean {
  if (!value) return false
  const day = value.length > 10 ? dubaiDateOf(value) : value
  if (range.start && day < range.start) return false
  if (range.end && day > range.end) return false
  return true
}

/** The Dubai calendar date (YYYY-MM-DD) of an ISO timestamp. */
export function dubaiDateOf(timestamp: string) {
  return dubaiToday(new Date(timestamp))
}

/** Start/end of a Dubai date range as UTC ISO timestamps, for timestamptz filters. */
export function rangeToTimestamps(range: DateRange) {
  return {
    from: range.start ? new Date(`${range.start}T00:00:00+04:00`).toISOString() : null,
    to: range.end ? new Date(`${range.end}T23:59:59.999+04:00`).toISOString() : null,
  }
}

/** Month keys (YYYY-MM) for the last n months, oldest first, ending with the current Dubai month. */
export function lastMonths(n: number, now = new Date()) {
  const { y, m } = dubaiParts(now)
  const out: { key: string; start: string; end: string; label: string }[] = []
  for (let i = n - 1; i >= 0; i--) {
    const s = at(y, m - i, 1)
    out.push({ key: iso(s).slice(0, 7), start: iso(s), end: iso(at(s.getUTCFullYear(), s.getUTCMonth() + 1, 0)), label: monthLabel(s.getUTCFullYear(), s.getUTCMonth()) })
  }
  return out
}
