/** Shared formatting for the owner cockpit screens (AED, Dubai dates). */

export const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }

export const aed = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `AED ${Number(n).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const aedShort = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—'
  const a = Math.abs(n)
  if (a >= 1_000_000) return `AED ${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (a >= 10_000) return `AED ${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `AED ${Math.round(n).toLocaleString('en-AE')}`
}

export const pct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n.toFixed(Math.abs(n) >= 10 ? 0 : 1)}%`)

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export const dubaiTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })

export const dayLabel = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

export const monthLabel = (ym: string, long = true) =>
  new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' })

export const shiftMonth = (ym: string, n: number) =>
  new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7)

export const sinceLabel = (iso: string | null) => {
  if (!iso) return ''
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return `${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}

/** Goal values: money, hours, or a plain count. */
export const goalValue = (n: number, unit: string) =>
  unit === 'AED' ? aedShort(n) : unit === 'h' ? `${Math.round(n * 10) / 10} h` : Math.round(n).toLocaleString('en-AE')

export const PACE: Record<string, { label: string; color: string; bg: string }> = {
  done: { label: 'Hit', color: '#4F7A4A', bg: 'bg-green-50 text-green-700' },
  ahead: { label: 'Ahead', color: '#4F7A4A', bg: 'bg-green-50 text-green-700' },
  on_track: { label: 'On track', color: '#C79A5B', bg: 'bg-orange-50 text-orange-700' },
  behind: { label: 'Behind', color: '#B23A2E', bg: 'bg-red-50 text-red-700' },
  missed: { label: 'Missed', color: '#9C9384', bg: 'bg-gray-100 text-gray-600' },
  upcoming: { label: 'Not started', color: '#9C9384', bg: 'bg-gray-100 text-gray-600' },
}

/** Profit-per-client labels. */
export const PROFIT_KIND: Record<'maker' | 'thin' | 'drain' | 'idle', { label: string; cls: string }> = {
  maker: { label: 'Money maker', cls: 'bg-green-50 text-green-700' },
  thin: { label: 'Thin margin', cls: 'bg-orange-50 text-orange-700' },
  drain: { label: 'Drain', cls: 'bg-red-50 text-red-700' },
  idle: { label: 'Quiet', cls: 'bg-gray-100 text-gray-600' },
}
