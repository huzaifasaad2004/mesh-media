import { addDays } from '@/lib/taskDates'

/**
 * "My Day": the caller's open tasks that matter today, in a smart order —
 * overdue → due today → in progress → high priority. Tasks in review
 * (waiting on someone else) and later, low-stakes work stay out of it.
 * The phone app keeps the same rules in src/features/work/myday.ts.
 */
export type MyDayReason = 'overdue' | 'today' | 'in_progress' | 'priority'

export const MY_DAY_REASON_LABELS: Record<MyDayReason, string> = {
  overdue: 'Overdue',
  today: 'Due today',
  in_progress: 'In progress',
  priority: 'High priority',
}

const REASON_RANK: Record<MyDayReason, number> = { overdue: 0, today: 1, in_progress: 2, priority: 3 }
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }

type TaskLike = { status: string; priority: string; due_date: string | null; created_at?: string | null }

export function myDayReason(task: TaskLike, today: string): MyDayReason | null {
  if (task.status !== 'todo' && task.status !== 'in_progress') return null
  const due = task.due_date?.slice(0, 10) ?? null
  if (due && due < today) return 'overdue'
  if (due === today) return 'today'
  if (task.status === 'in_progress') return 'in_progress'
  // High/urgent work with no date or due within the week.
  if ((task.priority === 'high' || task.priority === 'urgent') && (!due || due <= addDays(today, 7))) return 'priority'
  return null
}

export function sortMyDay<T extends TaskLike & { reason: MyDayReason }>(tasks: T[]): T[] {
  return [...tasks].sort((a, b) =>
    REASON_RANK[a.reason] - REASON_RANK[b.reason]
    || (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2)
    || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999')
    || (a.created_at ?? '').localeCompare(b.created_at ?? ''))
}
