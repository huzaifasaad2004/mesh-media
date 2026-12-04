import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { hasPermission } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { metaConfigured } from '@/lib/leadCapture'
import { buildAdsOverview, resolveAdsPeriod } from '@/lib/adsHub'

export const runtime = 'nodejs'

/**
 * Ads hub overview — Mesh Media's own Meta ad accounts, from the cache
 * (never calls Meta on a page view).
 * Who: owner/admin/manager, or anyone granted `finance.read` (ad spend is money).
 * CRM lead names are only included for people who can see the CRM.
 * Query: period=today|7d|30d|this_month|last_month|custom (&from=&to=), account=<id>
 */
export async function GET(req: NextRequest) {
  const auth = await requireRoles(MANAGERS, 'finance.read')
  if ('res' in auth) return auth.res
  const p = req.nextUrl.searchParams
  const range = resolveAdsPeriod(p.get('period'), p.get('from'), p.get('to'))

  const db = serviceRole()
  const manager = MANAGERS.includes(auth.role)
  const [canLeads, canFinanceWrite] = await Promise.all([
    manager ? true : hasPermission(db, auth.user.id, auth.role, 'leads.read'),
    isAdmin(auth.role) ? true : hasPermission(db, auth.user.id, auth.role, 'finance.write'),
  ])

  try {
    const overview = await buildAdsOverview(db, { from: range.from, to: range.to, accountId: p.get('account'), includeLeadNames: canLeads })
    return NextResponse.json({
      period: range.period,
      metaReady: metaConfigured(),
      can: { connect: manager, sync: manager, expenseSettings: canFinanceWrite, leads: canLeads },
      ...overview,
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load ads' }, { status: 500 })
  }
}
