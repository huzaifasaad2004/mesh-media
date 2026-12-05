/**
 * Calendar maths on YYYY-MM-DD strings in the agency's timezone (Dubai).
 * Working days are Monday–Friday (the UAE weekend is Saturday + Sunday).
 */

/** Today's date in Dubai, YYYY-MM-DD. */
export const dubaiToday = (now: Date = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })

/** Dubai calendar day of an instant. */
export const dubaiDayOf = (iso: string | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })

/** Midnight at the start of a Dubai day, as an ISO instant (for timestamptz filters). */
export const dubaiDayStart = (day: string) => `${day}T00:00:00+04:00`

const toUtc = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10))
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export const isIsoDay = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(toUtc(value)) && fromUtc(toUtc(value)) === value

export function addDays(day: string, n: number) {
  return fromUtc(toUtc(day) + n * 86_400_000)
}

/** Whole days from a to b. */
export function daysBetween(a: string, b: string) {
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000)
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export function isoWeekday(day: string) {
  const d = new Date(toUtc(day)).getUTCDay()
  return d === 0 ? 7 : d
}

export const isWorkingDay = (day: string) => isoWeekday(day) <= 5

/** The day itself if it's a working day, otherwise the following Monday. */
export function nextWorkingDay(day: string) {
  let d = day
  while (!isWorkingDay(d)) d = addDays(d, 1)
  return d
}

/** Monday of the week containing `day`. */
export const mondayOf = (day: string) => addDays(day, 1 - isoWeekday(day))

/** Working days (Mon–Fri) from start to end, inclusive. */
export function workingDaysBetween(start: string, end: string) {
  const out: string[] = []
  for (let d = start, i = 0; d <= end && i < 800; d = addDays(d, 1), i++) {
    if (isWorkingDay(d)) out.push(d)
  }
  return out
}

export const lastDayOfMonth = (year: number, month1: number) => new Date(Date.UTC(year, month1, 0)).getUTCDate()

/** 'YYYY-MM' → first and last day of that month. */
export function monthRange(month: string) {
  const year = +month.slice(0, 4)
  const m = +month.slice(5, 7)
  const start = `${month}-01`
  const end = `${month}-${String(lastDayOfMonth(year, m)).padStart(2, '0')}`
  return { start, end }
}

export const isMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)

/** "December 2026" */
export const monthLabel = (month: string) =>
  new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 15)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
