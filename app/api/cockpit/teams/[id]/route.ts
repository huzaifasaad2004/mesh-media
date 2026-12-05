import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { setTeamMembers, validTeamInput } from '@/lib/cockpit/teams'

/** Rename / recolour / change who's in a team (managers+). */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const input = validTeamInput(body, false)
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  const db = serviceRole()
  const { data: team } = await db.from('teams').select('id, name').eq('id', params.id).maybeSingle()
  if (!team) return NextResponse.json({ error: 'Team not found' }, { status: 404 })
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (input.name) patch.name = input.name
  if (input.color) patch.color = input.color
  const { error } = await db.from('teams').update(patch).eq('id', team.id)
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'A team with that name already exists' : error.message }, { status: error.code === '23505' ? 409 : 500 })
  if (input.memberIds) {
    const r = await setTeamMembers(db, team.id, input.memberIds)
    if (r.error) return NextResponse.json({ error: r.error }, { status: 500 })
  }
  await logActivity(auth.user, 'update', 'team', team.id, input.name ?? team.name).catch(() => {})
  return NextResponse.json({ ok: true })
}

/** Delete a team (its team goals go with it; people stay). */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: team } = await db.from('teams').select('id, name').eq('id', params.id).maybeSingle()
  if (!team) return NextResponse.json({ error: 'Team not found' }, { status: 404 })
  const { error } = await db.from('teams').delete().eq('id', team.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await logActivity(auth.user, 'delete', 'team', team.id, team.name).catch(() => {})
  return NextResponse.json({ ok: true })
}
