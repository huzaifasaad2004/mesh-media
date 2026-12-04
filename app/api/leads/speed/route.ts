import { NextRequest, NextResponse } from 'next/server'
import { requireLeadsRead, serviceRole } from '@/lib/apiAuth'
import { speedStats } from '@/lib/leadSpeed'

/** Response-time stats for ad / form leads: average first-response time per
 *  owner over the last `days` (default 30, max 180). */
export async function GET(req: NextRequest) {
  const auth = await requireLeadsRead()
  if ('res' in auth) return auth.res
  const days = Math.min(180, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 30))
  const since = new Date(Date.now() - days * 86400_000).toISOString()
  const { data, error } = await serviceRole().from('leads')
    .select('id, created_at, created_by, status, assigned_to, first_contacted_at, assignee:profiles!leads_assigned_to_fkey(full_name)')
    .is('created_by', null).gte('created_at', since).limit(5000)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ days, ...speedStats(data ?? [], since) })
}
