import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { generateNext, loadPlan, remainingByType } from '@/lib/contentEngine/plan'

export const maxDuration = 120

// POST → drafts the next chunk of ideas (≤ 14). Call again while
// `remaining_total` > 0 — the UI shows "Drafted 28 of 42…".
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  if (found.plan.status === 'archived') return NextResponse.json({ error: 'This plan was archived' }, { status: 400 })
  try {
    const added = await generateNext(serviceRole(auth.user.id), found.plan, found.items)
    const items = [...found.items, ...added]
    const remaining = remainingByType(found.plan, items)
    return NextResponse.json({ added, remaining, remaining_total: remaining.reduce((s, r) => s + r.remaining, 0) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Aether couldn’t draft ideas right now' }, { status: 502 })
  }
}
