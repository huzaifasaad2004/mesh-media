/**
 * Who can see a task. Mirrors `can_see_task_row()` in
 * supabase/migrations/20261205150000_task_privacy_security.sql — keep in sync.
 *
 *  - private  → only the person who created it ("Only me"). Not even the
 *               owner/admins/managers. Always assigned to the creator or nobody.
 *  - managers → the creator, the assignee, and owner/admin/manager.
 *  - team     → today's behaviour (whoever the normal task rules allow).
 *
 * Routes that read tasks with the service role (which skips the database
 * rules) must apply these checks themselves.
 */
export type TaskVisibility = 'private' | 'managers' | 'team'

export const TASK_VISIBILITIES: TaskVisibility[] = ['private', 'managers', 'team']

export const TASK_VISIBILITY_LABELS: Record<TaskVisibility, string> = {
  private: 'Only me',
  managers: 'Me + managers',
  team: 'Normal task',
}

export const TASK_VISIBILITY_HINTS: Record<TaskVisibility, string> = {
  private: 'A personal to-do. Nobody else can see it — not even managers.',
  managers: 'Only you, whoever it’s assigned to and the owner/admins/managers. Kept out of client reports, the office TV and Aether.',
  team: 'Usual access (assignee + owner/admins/managers). Counts toward packages and client reports.',
}

const MANAGER_ROLES = ['owner', 'admin', 'manager']

export function isTaskVisibility(value: unknown): value is TaskVisibility {
  return typeof value === 'string' && (TASK_VISIBILITIES as string[]).includes(value)
}

type TaskLike = { visibility?: string | null; created_by?: string | null; assigned_to?: string | null }

/** Can this person see the task (visibility only — normal role rules still apply on top)? */
export function canSeeTask(task: TaskLike, userId: string | null | undefined, role: string | null | undefined): boolean {
  const visibility = task.visibility ?? 'team'
  if (visibility === 'team') return true
  if (userId && (task.created_by === userId || task.assigned_to === userId)) return true
  return visibility === 'managers' && MANAGER_ROLES.includes(role ?? '')
}

/** PostgREST `.or()` filter limiting a service-role task query to what this person may see. */
export function taskVisibilityFilter(userId: string, role: string | null | undefined): string {
  const parts = ['visibility.eq.team', `created_by.eq.${userId}`, `assigned_to.eq.${userId}`]
  if (MANAGER_ROLES.includes(role ?? '')) parts.push('visibility.eq.managers')
  return parts.join(',')
}

/** Label to use anywhere a private task's title would reach other people (e.g. the admin audit log). */
export const taskAuditLabel = (task: { title?: string | null; visibility?: string | null }) =>
  task.visibility === 'private' ? 'Private task' : task.title ?? null
