/** Leave helpers that are safe in the browser too (no server imports).
 *  Server-side logic lives in lib/leave.ts, which re-exports these. */

export const LEAVE_TYPES = ['annual', 'sick', 'unpaid', 'other'] as const
export type LeaveType = (typeof LEAVE_TYPES)[number]
export const LEAVE_LABEL: Record<LeaveType, string> = {
  annual: 'Annual leave', sick: 'Sick leave', unpaid: 'Unpaid leave', other: 'Other leave',
}
/** Who decides leave — same people who decide other approvals. */
export const LEAVE_APPROVERS = ['owner', 'admin', 'manager']

export type LeaveSettings = { annual_days: number; sick_days: number; weekend_days: number[] }

export type LeaveRequest = {
  id: string; user_id: string; type: LeaveType; start_date: string; end_date: string
  start_half: boolean; end_half: boolean; days: number; note: string | null; attachment_path: string | null
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'; decided_by: string | null; decided_at: string | null
  decision_note: string | null; created_at: string
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
export const isIsoDate = (s: unknown): s is string =>
  typeof s === 'string' && ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))

/** Today's date in Dubai (UTC+4, no DST). */
export const todayDubai = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)

/** Every calendar day from start to end, inclusive (YYYY-MM-DD). */
export function eachDay(start: string, end: string): string[] {
  const out: string[] = []
  for (let t = Date.parse(`${start}T12:00:00Z`), last = Date.parse(`${end}T12:00:00Z`); t <= last && out.length < 400; t += 86400_000) {
    out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

/** Working days a request uses: weekends and public holidays don't count,
 *  a half day counts 0.5. `clip` limits the count to one year (balances). */
export function workingDays(
  r: { start_date: string; end_date: string; start_half?: boolean; end_half?: boolean },
  weekend: number[], holidays: Set<string>, clip?: { from: string; to: string },
) {
  const days = eachDay(r.start_date, r.end_date)
  let total = 0
  days.forEach((d, i) => {
    if (clip && (d < clip.from || d > clip.to)) return
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay()
    if (weekend.includes(dow) || holidays.has(d)) return
    const half = (i === 0 && r.start_half) || (i === days.length - 1 && days.length > 1 && r.end_half)
    total += half ? 0.5 : 1
  })
  return total
}

export const dateRangeLabel = (start: string, end: string) => {
  const f = (d: string, year = false) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })
  return start === end ? f(start, true) : `${f(start)} – ${f(end, true)}`
}
export const daysLabel = (n: number) => `${Number(n.toFixed(1)).toString()} day${n === 1 ? '' : 's'}`

