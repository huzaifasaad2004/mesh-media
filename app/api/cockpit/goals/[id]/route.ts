import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { canEditGoal, GOAL_METRICS, isGoalMetric } from '@/lib/cockpit/goals'
import { logActivity } from '@/lib/activityLog'

async function load(id: string) {
  const auth = await requireStaff()
  if ('res' in auth) return { res: auth.res }
  const db = serviceRole()
  const viewer = await viewerFor(db, auth.user.id, auth.role)
  const { data: goal } = await db.from('goals').select('id, scope, team_id, user_id, metric, month').eq('id', id).maybeSingle()
  if (!goal) return { res: NextResponse.json({ error: 'Goal not found' }, { status: 404 }) }
  if (!canEditGoal(goal, viewer)) return { res: NextResponse.json({ error: 'Not allowed' }, { status: 403 }) }
  return { auth, db, goal }
}

/** Change a goal's target or note. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const r = await load(params.id)
  if ('res' in r) return r.res
  const body = await req.json().catch(() => ({}))
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (body.target !== undefined) {
    const target = Number(body.target)
    if (!(target > 0) || target > 1e9) return NextResponse.json({ error: 'Enter a target above zero' }, { status: 400 })
    patch.target = target
  }
  if (body.note !== undefined) patch.note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null
  const { error } = await r.db.from('goals').update(patch).eq('id', r.goal.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const label = isGoalMetric(r.goal.metric) ? GOAL_METRICS[r.goal.metric].label : r.goal.metric
  await logActivity(r.auth.user, 'update', 'goal', r.goal.id, `${label} · ${r.goal.scope} · ${String(r.goal.month).slice(0, 7)}`).catch(() => {})
  return NextResponse.json({ ok: true })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const r = await load(params.id)
  if ('res' in r) return r.res
  const { error } = await r.db.from('goals').delete().eq('id', r.goal.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const label = isGoalMetric(r.goal.metric) ? GOAL_METRICS[r.goal.metric].label : r.goal.metric
  await logActivity(r.auth.user, 'delete', 'goal', r.goal.id, `${label} · ${r.goal.scope} · ${String(r.goal.month).slice(0, 7)}`).catch(() => {})
  return NextResponse.json({ ok: true })
}
