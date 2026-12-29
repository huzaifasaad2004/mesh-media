import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import {
  cleanCrew, cleanShootFields, cleanShots, dubaiDateLabel, dubaiDay, dubaiTime, isManagerRole, isMissingTable, notSetUp,
  saveCrew, saveShots,
} from '@/lib/shoots'

/**
 * Shoots list + plan a new shoot (website /shoots and the phone's Shoot Day).
 * GET ?scope=upcoming (default: today onwards) | past | all, &mine=1 for only
 * shoots I'm crew on / planned. Reads run as the caller (RLS: managers and
 * viewers see every shoot, everyone else their own). Names of clients,
 * projects and crew come from the service role — only for shoots the caller
 * can already see.
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const scope = req.nextUrl.searchParams.get('scope') ?? 'upcoming'
  const mine = req.nextUrl.searchParams.get('mine') === '1'
  const todayStart = new Date(`${dubaiDay(new Date())}T00:00:00+04:00`).toISOString()

  let q = auth.db.from('shoots').select('*').limit(150)
  if (scope === 'upcoming') q = q.gte('call_at', todayStart).order('call_at', { ascending: true })
  else if (scope === 'past') q = q.lt('call_at', todayStart).order('call_at', { ascending: false })
  else q = q.order('call_at', { ascending: false })
  const { data: shoots, error } = await q
  if (error) return isMissingTable(error) ? notSetUp() : NextResponse.json({ error: error.message }, { status: 400 })
  const rows = (shoots ?? []) as any[]
  if (!rows.length) return NextResponse.json([])

  const ids = rows.map((s) => s.id)
  const admin = serviceRole()
  const clientIds = Array.from(new Set(rows.map((s) => s.client_id).filter(Boolean)))
  const projectIds = Array.from(new Set(rows.map((s) => s.project_id).filter(Boolean)))
  const [{ data: crew }, { data: shots }, { data: clients }, { data: projects }] = await Promise.all([
    admin.from('shoot_crew').select('shoot_id, user_id, role, checked_in_at, check_in_verified, person:profiles(full_name, avatar_url)').in('shoot_id', ids),
    admin.from('shoot_shots').select('shoot_id, done_at').in('shoot_id', ids),
    clientIds.length ? admin.from('clients').select('id, company_name').in('id', clientIds) : Promise.resolve({ data: [] as any[] }),
    projectIds.length ? admin.from('projects').select('id, name').in('id', projectIds) : Promise.resolve({ data: [] as any[] }),
  ])
  const clientName = new Map((clients ?? []).map((c: any) => [c.id, c.company_name]))
  const projectName = new Map((projects ?? []).map((p: any) => [p.id, p.name]))

  const out = rows.map((s) => {
    const c = (crew ?? []).filter((r: any) => r.shoot_id === s.id)
    const sh = (shots ?? []).filter((r: any) => r.shoot_id === s.id)
    return {
      ...s,
      client: s.client_id ? { id: s.client_id, company_name: clientName.get(s.client_id) ?? null } : null,
      project: s.project_id ? { id: s.project_id, name: projectName.get(s.project_id) ?? null } : null,
      crew: c.map((r: any) => ({
        user_id: r.user_id, role: r.role, checked_in_at: r.checked_in_at, check_in_verified: r.check_in_verified,
        full_name: (Array.isArray(r.person) ? r.person[0] : r.person)?.full_name ?? null,
        avatar_url: (Array.isArray(r.person) ? r.person[0] : r.person)?.avatar_url ?? null,
      })),
      shots_total: sh.length,
      shots_done: sh.filter((r: any) => !!r.done_at).length,
      is_crew: c.some((r: any) => r.user_id === auth.user.id),
    }
  })
  return NextResponse.json(mine ? out.filter((s) => s.is_crew || s.created_by === auth.user.id) : out)
}

// Body: { title, call_at, wrap_at?, client_id?, project_id?, task_id?, location_name?, address?,
//         lat?, lng?, maps_url?, gear?: string[], contacts?: [{name, role, phone}], notes?,
//         crew?: [{ user_id, role }], shots?: [{ title, notes }] }
export async function POST(req: NextRequest) {
  const auth = await requireRoles(OPS_WRITE)
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const { fields, error: invalid } = cleanShootFields(b, false)
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })
  const crew = cleanCrew(b.crew) ?? []
  const shots = cleanShots(b.shots) ?? []

  // Things the planner links must be things they can see.
  for (const [table, key] of [['clients', 'client_id'], ['projects', 'project_id'], ['tasks', 'task_id']] as const) {
    if (!fields[key]) continue
    const { data } = await auth.db.from(table).select('id').eq('id', fields[key] as string).maybeSingle()
    if (!data) return NextResponse.json({ error: `That ${table.slice(0, -1)} wasn’t found` }, { status: 400 })
  }

  const db = serviceRole(auth.user.id)
  const { data: shoot, error } = await db.from('shoots').insert({ ...fields, created_by: auth.user.id, approval: 'planning' }).select('*').single()
  if (error) return isMissingTable(error) ? notSetUp() : NextResponse.json({ error: error.message }, { status: 400 })

  try {
    const added = await saveCrew(db, shoot.id, crew)
    if (shots.length) await saveShots(db, shoot.id, shots)
    const others = added.filter((id) => id !== auth.user.id)
    if (others.length) {
      await notifyUsers(db, {
        userIds: others,
        title: `🎬 You’re on the crew: ${shoot.title}`,
        body: `${dubaiDateLabel(shoot.call_at)} · call ${dubaiTime(shoot.call_at)}${shoot.location_name ? ` · ${shoot.location_name}` : ''}`,
        href: `/shoots/${shoot.id}`, category: 'meeting', email: false,
      }).catch(() => {})
    }
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'Saved the shoot, but the crew or shot list didn’t save', id: shoot.id }, { status: 400 })
  }

  await logActivity(auth.user, 'create', 'shoot', shoot.id, shoot.title)
  return NextResponse.json({ ...shoot, can_manage: true, is_manager: isManagerRole(auth.role) })
}
