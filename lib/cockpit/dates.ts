/**
 * Dubai calendar helpers for the owner cockpit. The agency's day runs on
 * Asia/Dubai (UTC+4, no daylight saving) — never the server's clock.
 */

const DUBAI_MS = 4 * 3600_000

/** "2026-12-06" in Dubai right now. */
export const dubaiToday = () => new Date(Date.now() + DUBAI_MS).toISOString().slice(0, 10)

/** Day of week in Dubai: 0 = Sunday … 6 = Saturday. */
export const dubaiWeekday = (day = dubaiToday()) => new Date(`${day}T12:00:00Z`).getUTCDay()

export const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)

/** UTC instant when a Dubai day starts ("2026-12-06" → "2026-12-05T20:00:00.000Z"). */
export const dubaiStart = (day: string) => new Date(`${day}T00:00:00+04:00`).toISOString()

/** The Dubai date of an instant. */
export const dubaiDateOf = (iso: string) => new Date(Date.parse(iso) + DUBAI_MS).toISOString().slice(0, 10)

export const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v)

export const daysInMonth = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()

/** First and last day of a "YYYY-MM" month. */
export const monthRange = (ym: string) => ({ start: `${ym}-01`, end: `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}` })

export const shiftMonth = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}

export const monthName = (ym: string, opts: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' }) =>
  new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })

export type ProfitPeriod = { key: string; label: string; start: string; end: string; months: string[] }

/** this_month | last_month | this_quarter | last_quarter | YYYY-MM | YYYY-Qn */
export function resolveProfitPeriod(raw: string | null | undefined): ProfitPeriod {
  const today = dubaiToday()
  const ym = today.slice(0, 7)
  const quarterOf = (m: string) => `${m.slice(0, 4)}-Q${Math.floor((Number(m.slice(5, 7)) - 1) / 3) + 1}`
  const quarter = (q: string): ProfitPeriod => {
    const year = Number(q.slice(0, 4))
    const n = Number(q.slice(6))
    const first = `${year}-${String((n - 1) * 3 + 1).padStart(2, '0')}`
    const months = [first, shiftMonth(first, 1), shiftMonth(first, 2)]
    return { key: q, label: `Q${n} ${year}`, start: `${first}-01`, end: monthRange(months[2]).end, months }
  }
  const month = (m: string): ProfitPeriod => ({ key: m, label: monthName(m), ...monthRange(m), months: [m] })

  const value = raw ?? 'this_month'
  if (value === 'last_month') return month(shiftMonth(ym, -1))
  if (value === 'this_quarter') return quarter(quarterOf(ym))
  if (value === 'last_quarter') return quarter(quarterOf(shiftMonth(`${quarterOf(ym).slice(0, 4)}-${String((Number(quarterOf(ym).slice(6)) - 1) * 3 + 1).padStart(2, '0')}`, -1)))
  if (isMonth(value) && value <= ym) return month(value)
  if (/^\d{4}-Q[1-4]$/.test(value) && value <= quarterOf(ym)) return quarter(value)
  return month(ym)
}
