import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { idempotent } from '@/lib/idempotency'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { createTasksFromPlan, loadPlan, parseTaskOptions, previewTasks } from '@/lib/contentEngine/plan'

export const maxDuration = 60

// POST { preview?: true, role_people?, people?, visibility?, make_drafts? }
// preview → the tasks that would be made (titles, due dates, who);
// otherwise creates them (task-template engine) + optional 'planned'
// calendar items. Safe to replay with an Idempotency-Key.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const body = await req.json().catch(() => ({}))
  const opts = parseTaskOptions(body ?? {})

  if (body?.preview) {
    try {
      return NextResponse.json(await previewTasks(db, found.plan, found.items, opts))
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t lay out the tasks' }, { status: 400 })
    }
  }
  return idempotent(req, auth.user.id, `content-plans:${params.id}:tasks`, async () => {
    try {
      return NextResponse.json(await createTasksFromPlan(serviceRole(auth.user.id), auth.user, found.plan, found.items, opts))
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t create the tasks' }, { status: 400 })
    }
  })
}
