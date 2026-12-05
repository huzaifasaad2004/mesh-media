/**
 * Reads a spoken / typed time log — "log 2 hours on the Moise reel",
 * "1h30 yesterday for Al Noor", "an hour and a half on the website" — into
 * minutes, a Dubai day and the words that name the work ("moise reel").
 * Pure string work; the matching against real tasks / projects / clients
 * happens in app/api/time/parse (lib/ai/fuzzy.ts).
 */

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty five': 45, fortyfive: 45, sixty: 60, ninety: 90,
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

export type ParsedLog = {
  minutes: number | null
  /** YYYY-MM-DD in Dubai. */
  entry_date: string
  /** The words left over that name the work, e.g. "moise reel". */
  query: string
  billable: boolean | null
}

export const dubaiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })

function addDays(day: string, n: number) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

const LEADING = /^(?:hey\s+siri[,\s]*|ok(?:ay)?\s+|please\s+|can you\s+|could you\s+)*(?:(?:i\s+)?(?:log|logged|add|added|track|tracked|record|recorded|put|book|booked|spent|spend|worked|work)\b\s*)?(?:me\s+)?/
const TIMER_LEADING = /^(?:hey\s+siri[,\s]*|ok(?:ay)?\s+|please\s+)*(?:start|begin|run|resume)\s+(?:a\s+|the\s+|my\s+)?(?:timer|clock|tracking)?\s*(?:on|for|with)?\s*/

/** Normalise number words and fractions so one regex can read them. */
function numerals(s: string) {
  let t = ` ${s} `
  t = t.replace(/\b(an?|one)\s+hour\s+and\s+a\s+half\b/g, '90 minutes')
  t = t.replace(/\bforty\s+five\b/g, '45')
  for (const [w, n] of Object.entries(NUMBER_WORDS)) t = t.replace(new RegExp(`\\b${w}\\b`, 'g'), String(n))
  t = t.replace(/\b(\d+(?:\.\d+)?)\s+and\s+a\s+half\s+hours?\b/g, (_, n) => `${Number(n) + 0.5} hours`)
  t = t.replace(/\b(\d+(?:\.\d+)?)\s+and\s+a\s+quarter\s+hours?\b/g, (_, n) => `${Number(n) + 0.25} hours`)
  t = t.replace(/\b(\d+(?:\.\d+)?)\s+and\s+three\s+quarters?\s+(?:of\s+an?\s+)?hours?\b/g, (_, n) => `${Number(n) + 0.75} hours`)
  t = t.replace(/\bhalf\s+an?\s+hour\b|\bhalf\s+hour\b|\ba\s+half\s+hour\b/g, '30 minutes')
  t = t.replace(/\bthree\s+quarters\s+of\s+an?\s+hour\b/g, '45 minutes')
  t = t.replace(/\b(?:a\s+)?quarter\s+of\s+an?\s+hour\b|\ba\s+quarter\s+hour\b/g, '15 minutes')
  t = t.replace(/\b(?:a\s+)?couple\s+(?:of\s+)?hours\b/g, '2 hours')
  t = t.replace(/\b(?:an|a)\s+hour\b/g, '1 hour')
  return t
}

export function parseTimeLog(input: string, mode: 'log' | 'timer' = 'log', today = dubaiToday()): ParsedLog {
  let s = (input ?? '').toLowerCase().replace(/[“”"']/g, '').replace(/[,;]+/g, ' ').replace(/[.!?]+$/g, '').replace(/\s+/g, ' ').trim()
  s = s.replace(mode === 'timer' ? TIMER_LEADING : LEADING, '').trim()
  s = numerals(s)

  // Billable flags.
  let billable: boolean | null = null
  if (/\b(non[-\s]?billable|not\s+billable|unbillable|internal)\b/.test(s)) {
    billable = false
    s = s.replace(/\b(non[-\s]?billable|not\s+billable|unbillable|internal)\b/g, ' ')
  } else if (/\bbillable\b/.test(s)) {
    billable = true
    s = s.replace(/\bbillable\b/g, ' ')
  }

  // Duration.
  let minutes: number | null = null
  const take = (re: RegExp, toMinutes: (m: RegExpExecArray) => number) => {
    if (minutes !== null) return
    const m = re.exec(s)
    if (!m) return
    const v = toMinutes(m)
    if (Number.isFinite(v) && v > 0) {
      minutes = Math.round(v)
      s = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim()
    }
  }
  if (mode === 'log') {
    take(/\b(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b\s*(?:and\s+)?(?:(\d+)\s*(?:m|min|mins|minute|minutes)\b)?/, (m) => Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0))
    take(/\b(\d+)h(\d{1,2})\b/, (m) => Number(m[1]) * 60 + Number(m[2]))
    take(/\b(\d+)\s*(?:m|min|mins|minute|minutes)\b/, (m) => Number(m[1]))
    take(/\b(\d{1,2}):(\d{2})\b/, (m) => Number(m[1]) * 60 + Number(m[2]))
    if (minutes !== null && (minutes < 1 || minutes > 24 * 60)) minutes = null
  }

  // Day.
  let day = today
  const dayWord = (re: RegExp, value: () => string) => {
    if (re.test(s)) {
      day = value()
      s = s.replace(re, ' ')
    }
  }
  dayWord(/\b(?:the\s+)?day\s+before\s+yesterday\b/, () => addDays(today, -2))
  dayWord(/\byesterday\b/, () => addDays(today, -1))
  dayWord(/\b(?:today|this\s+(?:morning|afternoon|evening))\b/, () => today)
  const wd = /\b(?:on\s+|last\s+|this\s+past\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(s)
  if (wd) {
    const [y, m, d] = today.split('-').map(Number)
    const todayDow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
    const back = (todayDow - WEEKDAYS.indexOf(wd[1]) + 7) % 7
    day = addDays(today, -back)
    s = s.replace(wd[0], ' ')
  }
  const isoDay = /\b(20\d\d-\d\d-\d\d)\b/.exec(s)
  if (isoDay) {
    day = isoDay[1]
    s = s.replace(isoDay[0], ' ')
  }
  // Never in the future; never more than 60 days back.
  if (day > today || day < addDays(today, -60)) day = today

  // What's left names the work.
  const query = s
    .replace(/\b(?:of\s+)?(?:time|work|working)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:on|for|to|at|in|into|against|with|the|a|an|my|our|doing|working|work)\s+)+/, '')
    .replace(/\s+(?:on|for|to|at|in|the)$/, '')
    .replace(/\s+(?:please|thanks|thank you)$/, '')
    .trim()

  return { minutes, entry_date: day, query, billable }
}
