import type { SupabaseClient } from '@supabase/supabase-js'

export type CommentCounts = { comment_count: number; unread_comments: number }

/**
 * Adds `comment_count` and `unread_comments` (comments by others since you
 * last opened the task) to each task. `db` must be the caller's own
 * RLS-scoped client — the counting function only sees comments the caller
 * may read. Never fails the list: if counting isn't available, zeros.
 */
export async function withCommentCounts<T extends { id: string }>(db: SupabaseClient, tasks: T[]): Promise<(T & CommentCounts)[]> {
  if (!tasks.length) return []
  const { data, error } = await db.rpc('task_comment_counts')
  const counts = new Map<string, { total: number; unread: number }>()
  if (!error && Array.isArray(data)) {
    for (const row of data as { task_id: string; total: number; unread: number }[]) counts.set(row.task_id, row)
  }
  return tasks.map((task) => ({
    ...task,
    comment_count: counts.get(task.id)?.total ?? 0,
    unread_comments: counts.get(task.id)?.unread ?? 0,
  }))
}
