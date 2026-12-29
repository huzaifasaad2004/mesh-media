import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { busyFor, dubaiDate, freeSlots, loadSettings, openWindows } from '@/lib/availability'

export const dynamic = 'force-dynamic'

// Team availability for staff: ?people=a,b&from=YYYY-MM-DD&days=7&minutes=60
// → per-day open hours, each person's busy blocks (times only, no details),
//   the start times when everyone is free, and whose Google calendar is linked.
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const sp = req.nextUrl.searchParams
  const people = (sp.get('people') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 8)
  if (!people.length) return NextResponse.json({ error: 'Pick at least one person' }, { status: 400 })
  const days = Math.max(1, Math.min(14, Number(sp.get('days')) || 7))
  const minutes = Math.max(15, Math.min(720, Number(sp.get('minutes')) || 60))
  const fromParam = sp.get('from')
  const from = fromParam && /^\d{4}-\d{2}-\d{2}$/.test(fromParam) ? fromParam : dubaiDate(Date.now())

  const db = serviceRole()
  const settings = await loadSettings(db)
  // Staff planning ignores the client notice period.
  const s = { ...settings, min_notice_hours: 0 }
  const dates = Array.from({ length: days }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10))
  const start = Date.parse(`${from}T00:00:00Z`) - 4 * 3600000
  const end = start + days * 86400000
  const [{ busy, linked }, free] = await Promise.all([
    busyFor(db, people, start, end),
    freeSlots(db, { people, minutes, fromDate: from, days, settings: s }),
  ])
  return NextResponse.json({
    settings,
    days: dates.map((date) => ({
      date,
      open: openWindows(date, settings).map((w) => ({ start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() })),
      free: free.days.find((d) => d.date === date)?.slots ?? [],
    })),
    busy: Object.fromEntries(Object.entries(busy).map(([p, list]) => [p, list.map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() }))])),
    linked,
  })
}
