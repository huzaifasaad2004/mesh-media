import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { requirePlannerFor } from '@/lib/contentEngine/access'
import { buildGrounding, cleanTargets, monthFirst, packageTargets } from '@/lib/contentEngine/plan'
import { seasonByKey } from '@/lib/contentEngine/seasons'
import { isMonth, dubaiToday } from '@/lib/taskDates'
import { logActivity } from '@/lib/activityLog'

export const maxDuration = 60

// GET ?client_id= → that client's plans (newest month first) with idea counts.
export async function GET(req: NextRequest) {
  const clientId = req.nextUrl.searchParams.get('client_id') ?? ''
  const auth = await requireStaffForClient(clientId)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: plans, error } = await db.from('content_plans').select('id, client_id, month, status, season_keys, targets, created_at, tasks_created_at')
    .eq('client_id', clientId).neq('status', 'archived').order('month', { ascending: false }).order('created_at', { ascending: false }).limit(24)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const ids = (plans ?? []).map((p: any) => p.id)
  const { data: items } = ids.length ? await db.from('content_plan_items').select('plan_id, status').in('plan_id', ids) : { data: [] as any[] }
  const counts = new Map<string, Record<string, number>>()
  for (const i of (items ?? []) as any[]) {
    const c = counts.get(i.plan_id) ?? {}
    c[i.status] = (c[i.status] ?? 0) + 1
    counts.set(i.plan_id, c)
  }
  return NextResponse.json((plans ?? []).map((p: any) => ({ ...p, month: String(p.month).slice(0, 7), counts: counts.get(p.id) ?? {} })), { headers: { 'Cache-Control': 'no-store' } })
}

// POST { client_id, month: 'YYYY-MM', brief?, season_keys?, targets? } → a new
// (empty) plan. The client then calls /generate until every idea is drafted.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const auth = await requirePlannerFor(body.client_id)
  if ('res' in auth) return auth.res
  const month = typeof body.month === 'string' ? body.month : ''
  if (!isMonth(month)) return NextResponse.json({ error: 'Choose a month' }, { status: 400 })
  if (month < dubaiToday().slice(0, 7)) return NextResponse.json({ error: 'Choose this month or a later one' }, { status: 400 })

  const db = serviceRole(auth.user.id)
  const pkg = await packageTargets(db, body.client_id, month)
  let targets = pkg.targets
  if (body.targets !== undefined && body.targets !== null) {
    const t = cleanTargets(body.targets)
    if (!t) return NextResponse.json({ error: 'Quantities must be 0–80 in total' }, { status: 400 })
    targets = t
  }
  if (!targets.length) {
    return NextResponse.json({ error: 'This client has no package for that month — set one up on the client page, or choose how many pieces to plan.' }, { status: 400 })
  }
  const seasonKeys = Array.isArray(body.season_keys) ? body.season_keys.filter((k: unknown) => typeof k === 'string' && seasonByKey(k)).slice(0, 6) : []
  const brief = typeof body.brief === 'string' ? body.brief.trim().slice(0, 2000) || null : null

  const grounding = await buildGrounding(db, body.client_id, pkg.name)
  const { data, error } = await db.from('content_plans').insert({
    client_id: body.client_id, month: monthFirst(month), status: 'draft', brief, season_keys: seasonKeys, targets, grounding, created_by: auth.user.id,
  }).select('id').single()
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Couldn’t start the plan' }, { status: 400 })
  await logActivity(auth.user, 'create', 'content_plan', data.id, `${grounding.company_name} · ${month}`)
  return NextResponse.json({ id: data.id, targets, total: targets.reduce((s, t) => s + t.quantity, 0) })
}
