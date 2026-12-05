import { NextResponse } from 'next/server'
import { MANAGERS, OPS_WRITE, requireRoles, requireStaff, requireTasksManage, serviceRole, type Authed, type Denied } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { loadPlan } from '@/lib/contentEngine/plan'

/**
 * Gates for the content engine. Each one first checks the role/permission,
 * then that the caller can see the client under RLS (a member only gets
 * clients assigned to them) — only then may a route use serviceRole().
 */

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)
const deny = (status: number, error: string): Denied => ({ res: NextResponse.json({ error }, { status }) })

async function seesClient(auth: Authed, clientId: unknown): Promise<Authed | Denied> {
  if (!isUuid(clientId)) return deny(400, 'Choose a client')
  const { data } = await auth.db.from('clients').select('id').eq('id', clientId).maybeSingle()
  if (!data) return deny(404, 'Client not found')
  return auth
}

/** Plans: generating ideas and turning them into tasks needs tasks.manage. */
export async function requirePlannerFor(clientId: unknown): Promise<Authed | Denied> {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth
  return seesClient(auth, clientId)
}

/** Owner / admin / manager / member who can see the client. */
export async function requireOpsFor(clientId: unknown): Promise<Authed | Denied> {
  const auth = await requireRoles(OPS_WRITE)
  if ('res' in auth) return auth
  return seesClient(auth, clientId)
}

/** Managers+ who can see the client. */
export async function requireManagerFor(clientId: unknown): Promise<Authed | Denied> {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth
  return seesClient(auth, clientId)
}

export { isUuid }

/**
 * Loads a plan for a route: staff gate FIRST (so the service role is only
 * used after a role check), then the plan, then the client-level gate —
 * 'read' = any staff who can see the client, 'plan' = tasks.manage too.
 */
export async function planFor(planId: string, mode: 'read' | 'plan') {
  const staff = await requireStaff()
  if ('res' in staff) return staff
  const found = await loadPlan(serviceRole(), planId)
  if (!found) return deny(404, 'Plan not found')
  const auth = mode === 'plan' ? await requirePlannerFor(found.plan.client_id) : await requireStaffForClient(found.plan.client_id)
  if ('res' in auth) return auth
  return { auth, found }
}
