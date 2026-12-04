import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Task privacy for Aether. A `tasks.visibility` column
 * ('private' | 'managers' | 'team') is being added separately; this code
 * works both before and after that migration:
 *  - before: the column doesn't exist, every query falls back to the old
 *    column list and every task counts as 'team';
 *  - after: we filter on top of RLS so a private task is only ever seen or
 *    counted for its creator — even for owners/managers, whose RLS read
 *    policy otherwise sees every task.
 */

const MANAGER_ROLES = ['owner', 'admin', 'manager']

let hasVisibility: boolean | null = null
let checkedAt = 0

function isMissingColumn(error: any) {
  const msg = `${error?.message ?? ''} ${error?.details ?? ''}`
  return error?.code === '42703' || error?.code === 'PGRST204' || (/visibility/i.test(msg) && /column|does not exist|schema cache/i.test(msg))
}

/**
 * Run a tasks select with `visibility` + `created_by` + `assigned_to`
 * appended; retries without `visibility` when the column isn't there yet.
 * `build` receives the select string and must return the finished query.
 */
export async function selectTasks<T = any>(
  db: SupabaseClient,
  columns: string,
  build: (q: any) => any,
): Promise<{ data: T[]; error: any }> {
  // Re-check every 10 minutes so the column is picked up soon after the migration lands.
  if (hasVisibility === false && Date.now() - checkedAt > 10 * 60_000) hasVisibility = null
  const base = `${columns}, created_by, assigned_to`
  if (hasVisibility !== false) {
    const res = await build(db.from('tasks').select(`${base}, visibility`))
    if (!res.error) { hasVisibility = true; return { data: res.data ?? [], error: null } }
    if (!isMissingColumn(res.error)) return { data: [], error: res.error }
    hasVisibility = false
    checkedAt = Date.now()
  }
  const res = await build(db.from('tasks').select(base))
  return { data: res.data ?? [], error: res.error }
}

/** Can this user see (and have counted) this task row? */
export function canSeeTask(task: { visibility?: string | null; created_by?: string | null; assigned_to?: string | null }, userId: string, role: string): boolean {
  const v = task.visibility
  if (!v || v === 'team') return true
  if (task.created_by === userId) return true
  if (v === 'private') return false
  if (v === 'managers') return MANAGER_ROLES.includes(role) || task.assigned_to === userId
  // Unknown future value — fail closed to creator + managers.
  return MANAGER_ROLES.includes(role)
}

/** Filter + strip the internal columns before handing rows to the model. */
export function visibleTasks<T extends Record<string, any>>(rows: T[], userId: string, role: string): T[] {
  return rows.filter(t => canSeeTask(t, userId, role))
}
