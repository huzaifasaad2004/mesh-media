import { addDays, daysBetween, isIsoDay, isoWeekday, lastDayOfMonth, mondayOf, WEEKDAY_SHORT } from '@/lib/taskDates'

/**
 * Repeat rules for recurring tasks (`task_series`). Dates are Dubai calendar
 * days (YYYY-MM-DD); weekdays are ISO (1 = Monday … 7 = Sunday).
 *
 *   daily   — every N days (optionally only on some weekdays, e.g. Mon–Fri)
 *   weekly  — every N weeks on the chosen weekdays
 *   monthly — every N months on day D (-1 = the last day of the month)
 */
export type RepeatFreq = 'daily' | 'weekly' | 'monthly'

export type RepeatRule = {
  freq: RepeatFreq
  interval: number
  weekdays: number[]
  month_day: number | null
  starts_on: string
  ends_on: string | null
}

/** Row shape in the database (`interval_n` because `interval` is SQL-reserved). */
export type SeriesRuleRow = {
  freq: RepeatFreq
  interval_n: number
  weekdays: number[] | null
  month_day: number | null
  starts_on: string
  ends_on: string | null
}

export const ruleFromRow = (row: SeriesRuleRow): RepeatRule => ({
  freq: row.freq,
  interval: row.interval_n || 1,
  weekdays: (row.weekdays ?? []).map(Number),
  month_day: row.month_day,
  starts_on: row.starts_on,
  ends_on: row.ends_on,
})

export const ruleToRow = (rule: RepeatRule) => ({
  freq: rule.freq,
  interval_n: rule.interval,
  weekdays: rule.weekdays,
  month_day: rule.month_day,
  starts_on: rule.starts_on,
  ends_on: rule.ends_on,
})

/** How many days ahead each occurrence is created (so it shows up in lists in time). */
export const defaultLeadDays = (freq: RepeatFreq) => (freq === 'daily' ? 0 : freq === 'weekly' ? 6 : 10)

/**
 * Validates a repeat rule from a request body. Returns null for "doesn't
 * repeat" (`null`, `false`, `{ freq: 'none' }`). Throws a friendly Error.
 */
export function parseRepeat(input: unknown, fallbackStart: string): RepeatRule | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, unknown>
  if (!raw.freq || raw.freq === 'none') return null
  if (raw.freq !== 'daily' && raw.freq !== 'weekly' && raw.freq !== 'monthly') throw new Error('Choose how often it repeats')
  const freq = raw.freq as RepeatFreq
  const interval = raw.interval == null ? 1 : Number(raw.interval)
  if (!Number.isInteger(interval) || interval < 1 || interval > 52) throw new Error('Repeat every 1–52 days, weeks or months')

  const starts_on = raw.starts_on == null || raw.starts_on === '' ? fallbackStart : raw.starts_on
  if (!isIsoDay(starts_on)) throw new Error('Choose when it starts repeating')
  const ends_on = raw.ends_on == null || raw.ends_on === '' ? null : raw.ends_on
  if (ends_on !== null && (!isIsoDay(ends_on) || ends_on < starts_on)) throw new Error('The end date must be after the start date')

  let weekdays = Array.isArray(raw.weekdays) ? Array.from(new Set(raw.weekdays.map(Number))).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort() : []
  if (freq === 'weekly' && weekdays.length === 0) weekdays = [isoWeekday(starts_on)]

  let month_day: number | null = null
  if (freq === 'monthly') {
    month_day = raw.month_day == null || raw.month_day === '' ? +starts_on.slice(8, 10) : Number(raw.month_day)
    if (!Number.isInteger(month_day) || month_day === 0 || month_day < -1 || month_day > 31) throw new Error('Choose a day of the month (1–31, or last day)')
    weekdays = []
  }
  return { freq, interval, weekdays, month_day, starts_on, ends_on }
}

const monthIndex = (day: string) => +day.slice(0, 4) * 12 + (+day.slice(5, 7) - 1)

/** Is `day` an occurrence of the rule? */
export function isOccurrence(rule: RepeatRule, day: string) {
  if (day < rule.starts_on || (rule.ends_on && day > rule.ends_on)) return false
  const interval = Math.max(1, rule.interval)
  if (rule.freq === 'daily') {
    if (daysBetween(rule.starts_on, day) % interval !== 0) return false
    return rule.weekdays.length === 0 || rule.weekdays.includes(isoWeekday(day))
  }
  if (rule.freq === 'weekly') {
    const weeks = daysBetween(mondayOf(rule.starts_on), mondayOf(day)) / 7
    if (weeks % interval !== 0) return false
    const days = rule.weekdays.length ? rule.weekdays : [isoWeekday(rule.starts_on)]
    return days.includes(isoWeekday(day))
  }
  // monthly
  if ((monthIndex(day) - monthIndex(rule.starts_on)) % interval !== 0) return false
  const last = lastDayOfMonth(+day.slice(0, 4), +day.slice(5, 7))
  const target = rule.month_day === -1 ? last : rule.month_day ?? +rule.starts_on.slice(8, 10)
  return +day.slice(8, 10) === Math.min(target, last)
}

/** Every occurrence from `from` to `to`, inclusive (capped, for safety). */
export function occurrencesBetween(rule: RepeatRule, from: string, to: string, cap = 400): string[] {
  const out: string[] = []
  let d = from < rule.starts_on ? rule.starts_on : from
  const end = rule.ends_on && rule.ends_on < to ? rule.ends_on : to
  for (let i = 0; d <= end && i < 1200 && out.length < cap; d = addDays(d, 1), i++) {
    if (isOccurrence(rule, d)) out.push(d)
  }
  return out
}

/** The first occurrence strictly after `day`, or null (within ~2 years). */
export function nextOccurrenceAfter(rule: RepeatRule, day: string): string | null {
  const next = occurrencesBetween(rule, addDays(day, 1), addDays(day, 800), 1)
  return next[0] ?? null
}

const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}

/** "Every weekday", "Every 2 weeks on Mon, Thu", "Monthly on the last day". */
export function describeRepeat(rule: Pick<RepeatRule, 'freq' | 'interval' | 'weekdays' | 'month_day'>): string {
  const n = Math.max(1, rule.interval)
  const days = [...rule.weekdays].sort().map((d) => WEEKDAY_SHORT[d - 1]).join(', ')
  if (rule.freq === 'daily') {
    const weekdaysOnly = rule.weekdays.length === 5 && [1, 2, 3, 4, 5].every((d) => rule.weekdays.includes(d))
    if (n === 1) return weekdaysOnly ? 'Every weekday' : rule.weekdays.length && rule.weekdays.length < 7 ? `Every ${days}` : 'Every day'
    return `Every ${n} days${rule.weekdays.length && rule.weekdays.length < 7 ? ` (${days} only)` : ''}`
  }
  if (rule.freq === 'weekly') return `${n === 1 ? 'Weekly' : `Every ${n} weeks`}${days ? ` on ${days}` : ''}`
  const day = rule.month_day === -1 ? 'the last day' : rule.month_day ? `the ${ordinal(rule.month_day)}` : 'the same day'
  return `${n === 1 ? 'Monthly' : `Every ${n} months`} on ${day}`
}
