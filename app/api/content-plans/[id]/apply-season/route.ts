import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { applySeason, loadPlan } from '@/lib/contentEngine/plan'
import { seasonByKey } from '@/lib/contentEngine/seasons'
import { planPayload } from '@/lib/contentEngine/planPayload'

export const maxDuration = 120

// POST { season_key } → one tap: re-angles up to a third of the untouched
// ideas for that occasion (approved / edited ideas are never touched).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const body = await req.json().catch(() => ({}))
  if (!seasonByKey(String(body.season_key ?? ''))) return NextResponse.json({ error: 'Choose an occasion' }, { status: 400 })
  try {
    const { replaced } = await applySeason(serviceRole(auth.user.id), found.plan, found.items, body.season_key)
    const fresh = await loadPlan(db, params.id)
    return NextResponse.json({ replaced, ...planPayload(fresh!, true) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t apply it' }, { status: 502 })
  }
}
