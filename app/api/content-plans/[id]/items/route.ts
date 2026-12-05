import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { loadPlan } from '@/lib/contentEngine/plan'

// POST { action: 'approve_all' | 'discard_proposed' | 'restore_discarded' }
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const { action } = await req.json().catch(() => ({}))
  const map: Record<string, [string, string]> = {
    approve_all: ['proposed', 'approved'],
    discard_proposed: ['proposed', 'discarded'],
    restore_discarded: ['discarded', 'proposed'],
  }
  const step = map[String(action)]
  if (!step) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const { data, error } = await serviceRole(auth.user.id).from('content_plan_items').update({ status: step[1] }).eq('plan_id', params.id).eq('status', step[0]).select('id')
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ changed: data?.length ?? 0 })
}
