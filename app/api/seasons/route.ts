import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { CATEGORY_LABEL, SEASONS, seasonDates, seasonFit, seasonsForMonth, upcomingSeasons } from '@/lib/contentEngine/seasons'
import { isMonth } from '@/lib/taskDates'

// GET                 → what's coming up in the next 6 weeks (+ prep windows
//                       already open), each with the clients it suits best
// GET ?days=90        → a longer look-ahead
// GET ?month=YYYY-MM  → occasions touching that month
// GET ?all=1          → the full calendar
// Clients come from the caller's RLS client (members: their clients only).
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const sp = req.nextUrl.searchParams
  const month = sp.get('month')
  const days = Math.min(Math.max(Number(sp.get('days')) || 42, 7), 400)

  const list = sp.get('all') ? SEASONS.map((s) => ({ ...s, dates_label: seasonDates(s) }))
    : month && isMonth(month) ? seasonsForMonth(month).map((s) => ({ ...s, dates_label: seasonDates(s) }))
      : upcomingSeasons({ days })

  const { data: clients } = await auth.db.from('clients').select('id, company_name, industry, status').in('status', ['active', 'onboarding']).order('company_name').limit(200)
  const out = list.map((s) => {
    const fits = (clients ?? []).map((c: any) => ({ id: c.id, name: c.company_name, fit: seasonFit(s, c.industry) })).filter((c) => c.fit > 0)
    const strong = fits.filter((c) => c.fit === 2)
    return {
      ...s,
      category_label: CATEGORY_LABEL[s.category],
      clients: (strong.length ? strong : s.industries.length ? [] : fits).slice(0, 30).map(({ id, name }) => ({ id, name })),
      all_clients: !s.industries.length,
    }
  })
  return NextResponse.json({ seasons: out, clients: (clients ?? []).map((c: any) => ({ id: c.id, name: c.company_name })) }, { headers: { 'Cache-Control': 'private, max-age=300' } })
}
