import { NextResponse } from 'next/server'
import { requireFinanceRead, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { suggestPrices } from '@/lib/smartPricing'

export const dynamic = 'force-dynamic'

/** POST { lines: [{ description, quantity }], quote_id? } → price suggestions
 *  per line from similar accepted work. finance.read only; team cost only for
 *  payroll viewers (same rule as the profit report). */
export async function POST(req: Request) {
  const auth = await requireFinanceRead()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const lines = Array.isArray(body?.lines) ? body.lines.filter((l: any) => typeof l?.description === 'string' && l.description.trim()) : []
  if (!lines.length) return NextResponse.json({ error: 'Add a line description first.' }, { status: 400 })
  const db = serviceRole()
  try {
    const viewer = await viewerFor(db, auth.user.id, auth.role)
    const result = await suggestPrices(db, viewer, lines, { excludeQuoteId: typeof body.quote_id === 'string' ? body.quote_id : undefined })
    return NextResponse.json(result)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not price these lines' }, { status: 500 })
  }
}
