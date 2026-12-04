import type { SupabaseClient } from '@supabase/supabase-js'

/** Client ids a non-admin staff member actually works with (assigned tasks or
 *  project membership) — the same scoping /api/requests GET uses. */
export async function workingClientIds(db: SupabaseClient, userId: string): Promise<Set<string>> {
  const [{ data: assignedTasks }, { data: memberProjects }] = await Promise.all([
    db.from('tasks').select('client_id').eq('assigned_to', userId).not('client_id', 'is', null),
    db.from('project_members').select('project:projects(client_id)').eq('user_id', userId),
  ])
  const ids = new Set<string>()
  for (const t of assignedTasks ?? []) if (t.client_id) ids.add(t.client_id)
  for (const p of memberProjects ?? []) {
    const project = (p as { project?: { client_id?: string | null } | { client_id?: string | null }[] | null }).project
    const clientId = Array.isArray(project) ? project[0]?.client_id : project?.client_id
    if (clientId) ids.add(clientId)
  }
  return ids
}

export const CLIENT_REQUEST_STATUSES = ['open', 'in_progress', 'resolved', 'closed']
