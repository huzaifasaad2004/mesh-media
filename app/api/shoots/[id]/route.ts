import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import {
  CHECKIN_RADIUS_M, cleanCrew, cleanShootFields, cleanShots, dubaiDateLabel, dubaiTime, isManagerRole, saveCrew, saveShots, shootAccess,
} from '@/lib/shoots'

const one = (v: any) => (Array.isArray(v) ? v[0] : v)

/** The call sheet: shoot + client/project/task names + crew (with check-ins)
 *  + shot list + footage count, and what the caller may do. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  const { shoot } = access

  const admin = serviceRole()
  const [crew, shots, client, project, task, footage, creator] = await Promise.all([
    admin.from('shoot_crew')
      .select('user_id, role, call_at, checked_in_at, check_in_distance_m, check_in_accuracy_m, check_in_verified, person:profiles(full_name, avatar_url, phone)')
      .eq('shoot_id', shoot.id),
    admin.from('shoot_shots').select('id, position, title, notes, kind, ref_url, done_at, done_by, by:profiles(full_name)').eq('shoot_id', shoot.id).order('position'),
    shoot.client_id ? admin.from('clients').select('id, company_name').eq('id', shoot.client_id).maybeSingle() : Promise.resolve({ data: null }),
    shoot.project_id ? admin.from('projects').select('id, name').eq('id', shoot.project_id).maybeSingle() : Promise.resolve({ data: null }),
    shoot.task_id ? admin.from('tasks').select('id, title').eq('id', shoot.task_id).maybeSingle() : Promise.resolve({ data: null }),
    admin.from('files').select('id', { count: 'exact', head: true }).eq('shoot_id', shoot.id),
    shoot.created_by ? admin.from('profiles').select('full_name').eq('id', shoot.created_by).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const approver = (shoot as any).approved_by ? (await admin.from('profiles').select('full_name').eq('id', (shoot as any).approved_by).maybeSingle()).data : null

  return NextResponse.json({
    ...shoot,
    client: client.data ?? null,
    project: project.data ?? null,
    task: task.data ?? null,
    created_by_name: (creator.data as any)?.full_name ?? null,
    approved_by_name: (approver as any)?.full_name ?? null,
    can_approve: isManagerRole(auth.role),
    crew: (crew.data ?? []).map((r: any) => ({
      user_id: r.user_id, role: r.role, call_at: r.call_at ?? null,
      full_name: one(r.person)?.full_name ?? null, avatar_url: one(r.person)?.avatar_url ?? null, phone: one(r.person)?.phone ?? null,
      checked_in_at: r.checked_in_at, check_in_distance_m: r.check_in_distance_m, check_in_accuracy_m: r.check_in_accuracy_m,
      check_in_verified: r.check_in_verified,
    })),
    shots: (shots.data ?? []).map((s: any) => ({
      id: s.id, position: s.position, title: s.title, notes: s.notes, kind: s.kind ?? 'shot', ref_url: s.ref_url ?? null, done_at: s.done_at, done_by: s.done_by, done_by_name: one(s.by)?.full_name ?? null,
    })),
    footage_count: footage.count ?? 0,
    checkin_radius_m: CHECKIN_RADIUS_M,
    can_manage: access.canManage,
    is_crew: access.isCrew,
    can_work: access.canWork,
    me: auth.user.id,
  })
}

/** Edit (managers or whoever planned it). `crew` / `shots`, when sent,
 *  replace the lists — people who stay keep their check-in, shots that stay
 *  keep their tick. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  if (!access.canManage) return NextResponse.json({ error: 'Only managers or the person who planned this shoot can change it' }, { status: 403 })

  const b = await req.json().catch(() => ({}))
  const { fields, error: invalid } = cleanShootFields(b, true)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })
  for (const [table, key] of [['clients', 'client_id'], ['projects', 'project_id'], ['tasks', 'task_id']] as const) {
    if (!fields[key] || fields[key] === (access.shoot as any)[key]) continue
    const { data } = await auth.db.from(table).select('id').eq('id', fields[key] as string).maybeSingle()
    if (!data) return NextResponse.json({ error: `That ${table.slice(0, -1)} wasn’t found` }, { status: 400 })
  }

  const db = serviceRole(auth.user.id)
  let shoot = access.shoot

  // Plan → approve → shoot. Anyone who can edit sends the brief for
  // approval; owners/admins/managers approve or ask for changes.
  const step = typeof b.approval === 'string' ? b.approval : null
  if (step) {
    if (!['planning', 'pending', 'approved', 'changes'].includes(step)) return NextResponse.json({ error: 'Unknown approval step' }, { status: 400 })
    if ((step === 'approved' || step === 'changes') && !isManagerRole(auth.role)) return NextResponse.json({ error: 'Only managers can approve a shoot brief' }, { status: 403 })
    fields.approval = step
    fields.approval_note = typeof b.approval_note === 'string' && b.approval_note.trim() ? b.approval_note.trim().slice(0, 1000) : null
    if (step === 'approved') { fields.approved_by = auth.user.id; fields.approved_at = new Date().toISOString() }
    else { fields.approved_by = null; fields.approved_at = null }
  }
  if (Object.keys(fields).length) {
    const { data, error } = await db.from('shoots').update(fields).eq('id', shoot.id).select('*').single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    shoot = data
  }
  try {
    const crew = cleanCrew(b.crew)
    if (crew) {
      const added = (await saveCrew(db, shoot.id, crew)).filter((id) => id !== auth.user.id)
      if (added.length && shoot.status === 'planned') {
        await notifyUsers(db, {
          userIds: added,
          title: `🎬 You’re on the crew: ${shoot.title}`,
          body: `${dubaiDateLabel(shoot.call_at)} · call ${dubaiTime(shoot.call_at)}${shoot.location_name ? ` · ${shoot.location_name}` : ''}`,
          href: `/shoots/${shoot.id}`, category: 'meeting', email: false,
        }).catch(() => {})
      }
    }
    const shots = cleanShots(b.shots)
    if (shots) await saveShots(db, shoot.id, shots)
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'Couldn’t save the crew or shot list' }, { status: 400 })
  }

  // The call time moved: tell the crew (not for small edits like notes).
  const moved = fields.call_at && Date.parse(fields.call_at as string) !== Date.parse(access.shoot.call_at)
  if (moved && shoot.status === 'planned') {
    const { data: crewRows } = await db.from('shoot_crew').select('user_id').eq('shoot_id', shoot.id)
    const ids = (crewRows ?? []).map((r: any) => r.user_id).filter((id: string) => id !== auth.user.id)
    if (ids.length) {
      await notifyUsers(db, {
        userIds: ids,
        title: `⏰ New call time: ${shoot.title}`,
        body: `${dubaiDateLabel(shoot.call_at)} · call ${dubaiTime(shoot.call_at)}`,
        href: `/shoots/${shoot.id}`, category: 'meeting', email: false,
      }).catch(() => {})
    }
  }

  if (step === 'pending') {
    const { data: bosses } = await db.from('profiles').select('id').in('role', ['owner', 'admin']).is('archived_at', null)
    const ids = (bosses ?? []).map((r: any) => r.id as string).filter((id) => id !== auth.user.id)
    if (ids.length) await notifyUsers(db, { userIds: ids, title: `🎬 Shoot brief to approve: ${shoot.title}`, body: `${dubaiDateLabel(shoot.call_at)} · call ${dubaiTime(shoot.call_at)} — check the shot list and references`, href: `/shoots/${shoot.id}`, category: 'approval_request', email: false }).catch(() => {})
  } else if (step === 'approved' || step === 'changes') {
    const { data: crewRows } = await db.from('shoot_crew').select('user_id').eq('shoot_id', shoot.id)
    const ids = Array.from(new Set([shoot.created_by, ...(step === 'approved' ? (crewRows ?? []).map((r: any) => r.user_id) : [])].filter((id): id is string => !!id && id !== auth.user.id)))
    if (ids.length) await notifyUsers(db, {
      userIds: ids,
      title: step === 'approved' ? `✅ Shoot brief approved: ${shoot.title}` : `✏️ Changes asked on: ${shoot.title}`,
      body: step === 'approved' ? `${dubaiDateLabel(shoot.call_at)} · call ${dubaiTime(shoot.call_at)} — the plan is locked in` : (fields.approval_note as string) || 'Open the brief to see what to change',
      href: `/shoots/${shoot.id}`, category: 'meeting', email: false,
    }).catch(() => {})
  }

  await logActivity(auth.user, 'update', 'shoot', shoot.id, shoot.title)
  return NextResponse.json({ ...shoot, can_manage: true, is_manager: isManagerRole(auth.role) })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  if (!access.canManage) return NextResponse.json({ error: 'Only managers or the person who planned this shoot can delete it' }, { status: 403 })
  // Footage already uploaded stays in Files (files.shoot_id is cleared).
  const { error } = await serviceRole(auth.user.id).from('shoots').delete().eq('id', access.shoot.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'shoot', access.shoot.id, access.shoot.title)
  return NextResponse.json({ ok: true })
}
