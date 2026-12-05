import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { canSeeTask } from '@/lib/taskVisibility'
import { taskAudience } from '@/lib/taskAudience'

/** Teammates who can be @mentioned on this task: exactly the people who can
 *  already see it (never anyone for a private task), minus you. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: task } = await db.from('tasks').select('id, assigned_to, created_by, visibility').eq('id', params.id).single()
  // Same 404 as the task itself: a task you can't see doesn't exist for you.
  if (!task || !canSeeTask(task, auth.user.id, auth.role)) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  if (auth.role === 'member' && task.assigned_to !== auth.user.id && task.created_by !== auth.user.id) {
    return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  }
  const people = await taskAudience(db, task)
  return NextResponse.json(people.filter((p) => p.id !== auth.user.id).map(({ id, full_name, role, avatar_url }) => ({ id, full_name, role, avatar_url })))
}
