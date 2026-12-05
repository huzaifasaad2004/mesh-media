import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { viewerFor } from '@/lib/cockpit/access'
import { dubaiToday, isMonth, shiftMonth } from '@/lib/cockpit/dates'
import { GOAL_METRICS, canEditGoal, goalsForViewer, isGoalMetric, isGoalScope } from '@/lib/cockpit/goals'
import { logActivity } from '@/lib/activityLog'

export const dynamic = 'force-dynamic'

const STAFF_ROLES = ['owner', 'admin', 'manager', 'member', 'viewer']

/** Goals for a month (?month=YYYY-MM, default this month) with live progress:
 *  company + teams for everyone (revenue only with finance access), personal
 *  goals for their owner and managers. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const raw = req.nextUrl.searchParams.get('month')
  const month = isMonth(raw) ? raw : dubaiToday().slice(0, 7)
  const db = serviceRole()
  try {
    const viewer = await viewerFor(db, auth.user.id, auth.role)
    const { goals, teams, myTeamId } = await goalsForViewer(db, viewer, month)
    // Managers pick whose personal goal to set.
    const people = viewer.manager
      ? ((await db.from('profiles').select('id, full_name, email, avatar_url, role').in('role', STAFF_ROLES).is('archived_at', null).order('full_name')).data ?? [])
        .map((p: any) => ({ id: p.id, name: p.full_name || p.email, avatar_url: p.avatar_url ?? null, role: p.role }))
      : []
    const metrics = Object.entries(GOAL_METRICS)
      .filter(([k]) => k !== 'revenue' || viewer.finance)
      .map(([key, m]) => ({ key, label: m.label, unit: m.unit, scopes: m.scopes }))
    return NextResponse.json({
      month, today: dubaiToday(), me: viewer.id, my_team_id: myTeamId,
      can: { manage: viewer.manager, finance: viewer.finance },
      metrics, teams, people, goals,
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load goals' }, { status: 500 })
  }
}

/** Set a goal (creates it, or updates the target if that goal exists), or
 *  `{ copy_from: 'YYYY-MM', month }` to copy last month's goals you may edit. */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const db = serviceRole()
  const viewer = await viewerFor(db, auth.user.id, auth.role)

  const month = isMonth(body.month) ? body.month : null
  if (!month) return NextResponse.json({ error: 'Pick a month' }, { status: 400 })
  if (month < shiftMonth(dubaiToday().slice(0, 7), -1)) return NextResponse.json({ error: 'Past months can’t be changed' }, { status: 400 })

  if (body.copy_from !== undefined) {
    if (!isMonth(body.copy_from)) return NextResponse.json({ error: 'Pick a month to copy from' }, { status: 400 })
    const [{ data: from }, { data: existing }] = await Promise.all([
      db.from('goals').select('scope, team_id, user_id, metric, target, note').eq('month', `${body.copy_from}-01`),
      db.from('goals').select('scope, team_id, user_id, metric').eq('month', `${month}-01`),
    ])
    const key = (g: any) => `${g.scope}:${g.team_id ?? ''}:${g.user_id ?? ''}:${g.metric}`
    const have = new Set((existing ?? []).map(key))
    const rows = (from ?? []).filter((g: any) => canEditGoal(g, viewer) && !have.has(key(g)))
      .map((g: any) => ({ ...g, month: `${month}-01`, created_by: viewer.id }))
    if (rows.length) {
      const { error } = await db.from('goals').insert(rows)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ copied: rows.length })
  }

  const scope = body.scope
  const metric = body.metric
  const target = Number(body.target)
  if (!isGoalScope(scope) || !isGoalMetric(metric)) return NextResponse.json({ error: 'Pick what the goal is for' }, { status: 400 })
  if (!GOAL_METRICS[metric].scopes.includes(scope)) return NextResponse.json({ error: `${GOAL_METRICS[metric].label} goals are company-wide only` }, { status: 400 })
  if (!(target > 0) || target > 1e9) return NextResponse.json({ error: 'Enter a target above zero' }, { status: 400 })

  const teamId = scope === 'team' ? String(body.team_id ?? '') : null
  // Personal goals: managers may set anyone's; everyone else only their own.
  const userId = scope === 'person' ? String(body.user_id ?? viewer.id) : null
  const goal = { scope, team_id: teamId, user_id: userId, metric }
  if (!canEditGoal(goal, viewer)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  if (teamId) {
    const { data: team } = await db.from('teams').select('id').eq('id', teamId).maybeSingle()
    if (!team) return NextResponse.json({ error: 'Team not found' }, { status: 400 })
  }
  if (userId) {
    const { data: person } = await db.from('profiles').select('id, role, archived_at').eq('id', userId).maybeSingle()
    if (!person || !STAFF_ROLES.includes(person.role) || person.archived_at) return NextResponse.json({ error: 'Person not found' }, { status: 400 })
  }

  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null
  let q = db.from('goals').select('id').eq('scope', scope).eq('metric', metric).eq('month', `${month}-01`)
  q = teamId ? q.eq('team_id', teamId) : q.is('team_id', null)
  q = userId ? q.eq('user_id', userId) : q.is('user_id', null)
  const { data: existing } = await q.maybeSingle()

  const result = existing
    ? await db.from('goals').update({ target, note, updated_at: new Date().toISOString() }).eq('id', existing.id).select('id').single()
    : await db.from('goals').insert({ ...goal, month: `${month}-01`, target, note, created_by: viewer.id }).select('id').single()
  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 500 })
  await logActivity(auth.user, existing ? 'update' : 'create', 'goal', result.data.id, `${GOAL_METRICS[metric].label} · ${scope} · ${month}`).catch(() => {})
  return NextResponse.json({ id: result.data.id, updated: !!existing })
}
