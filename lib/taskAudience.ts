import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Who can see a task — the only people who may be @mentioned on it or be
 * notified about its comments. Mirrors the database rules:
 *   • tasks read scoped (phase25): owner/admin/manager/viewer see team tasks,
 *     a member only sees tasks assigned to them (or that they created);
 *   • can_see_task_row (20261205150000): private = creator only,
 *     managers = creator + assignee + owner/admin/manager.
 * So a private task has nobody to mention, and a member is never pulled
 * into a task they can't open. `db` must be the service role (other
 * people's profiles aren't readable under RLS), used after a role gate.
 */
export type AudiencePerson = { id: string; full_name: string | null; email: string | null; role: string; avatar_url: string | null }

type TaskLike = { visibility?: string | null; created_by?: string | null; assigned_to?: string | null }

const MANAGERS = ['owner', 'admin', 'manager']
const STAFF = ['owner', 'admin', 'manager', 'member', 'viewer']

export function personCanSeeTask(task: TaskLike, person: { id: string; role: string }) {
  if (!STAFF.includes(person.role)) return false
  const involved = person.id === task.created_by || person.id === task.assigned_to
  const visibility = task.visibility ?? 'team'
  if (visibility === 'private') return person.id === task.created_by
  if (visibility === 'managers') return involved || MANAGERS.includes(person.role)
  return involved || MANAGERS.includes(person.role) || person.role === 'viewer'
}

export async function taskAudience(db: SupabaseClient, task: TaskLike): Promise<AudiencePerson[]> {
  const { data } = await db
    .from('profiles')
    .select('id, full_name, email, role, avatar_url')
    .in('role', STAFF)
    .is('archived_at', null)
    .order('full_name')
  return ((data ?? []) as AudiencePerson[])
    .filter((p) => !(p.email ?? '').startsWith('hello+app-'))
    .filter((p) => personCanSeeTask(task, p))
}
