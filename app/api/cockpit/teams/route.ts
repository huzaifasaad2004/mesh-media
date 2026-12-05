import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { loadTeams } from '@/lib/cockpit/goals'
import { logActivity } from '@/lib/activityLog'
import { setTeamMembers, validTeamInput } from '@/lib/cockpit/teams'

export const dynamic = 'force-dynamic'

/** Teams with their members (everyone on staff can see them). */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  try {
    const [teams, { data: people }] = await Promise.all([
      loadTeams(db),
      db.from('profiles').select('id, full_name, email, avatar_url, role').in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null).order('full_name'),
    ])
    return NextResponse.json({
      can_manage: MANAGERS.includes(auth.role),
      teams,
      people: (people ?? []).map((p: any) => ({ id: p.id, name: p.full_name || p.email, avatar_url: p.avatar_url ?? null, role: p.role })),
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load teams' }, { status: 500 })
  }
}

/** New team (managers+): { name, color?, member_ids? }. A person is in one team at a time. */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const input = validTeamInput(body, true)
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  const db = serviceRole()
  const { data, error } = await db.from('teams').insert({ name: input.name, color: input.color ?? '#6E1318', created_by: auth.user.id }).select('id').single()
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'A team with that name already exists' : error.message }, { status: error.code === '23505' ? 409 : 500 })
  if (input.memberIds) {
    const r = await setTeamMembers(db, data.id, input.memberIds)
    if (r.error) return NextResponse.json({ error: r.error }, { status: 500 })
  }
  await logActivity(auth.user, 'create', 'team', data.id, input.name).catch(() => {})
  return NextResponse.json({ id: data.id })
}
