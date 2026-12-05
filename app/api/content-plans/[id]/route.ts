import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { buildGrounding, cleanTargets, loadPlan } from '@/lib/contentEngine/plan'
import { planPayload } from '@/lib/contentEngine/planPayload'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'read')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const planner = await requirePlannerFor(found.plan.client_id)
  return NextResponse.json(planPayload(found, !('res' in planner)), { headers: { 'Cache-Control': 'no-store' } })
}

// PATCH { brief?, targets?, refresh_grounding? }
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const body = await req.json().catch(() => ({}))
  const patch: Record<string, unknown> = {}
  if ('brief' in body) patch.brief = typeof body.brief === 'string' ? body.brief.trim().slice(0, 2000) || null : null
  if ('targets' in body) {
    const t = cleanTargets(body.targets)
    if (!t || !t.length) return NextResponse.json({ error: 'Quantities must be 1–80 in total' }, { status: 400 })
    patch.targets = t
  }
  if (body.refresh_grounding) patch.grounding = await buildGrounding(db, found.plan.client_id, found.plan.grounding.package_name ?? null)
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const { error } = await serviceRole(auth.user.id).from('content_plans').update(patch).eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const fresh = await loadPlan(db, params.id)
  return NextResponse.json(planPayload(fresh!, true))
}

// DELETE → archive (ideas and any tasks already created stay).
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  await serviceRole(auth.user.id).from('content_plans').update({ status: 'archived' }).eq('id', params.id)
  return NextResponse.json({ ok: true })
}
