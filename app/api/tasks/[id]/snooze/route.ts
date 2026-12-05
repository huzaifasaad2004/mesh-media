import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireStaff, serviceRole } from '@/lib/apiAuth'
import { canSeeTask } from '@/lib/taskVisibility'
import { idempotent } from '@/lib/idempotency'
import { addDays, dubaiToday, isIsoDay } from '@/lib/taskDates'

/** Your own to-do: you made it and it's yours (or nobody's). */
const isOwnTask = (task: { created_by?: string | null; assigned_to?: string | null }, userId: string) =>
  task.created_by === userId && (!task.assigned_to || task.assigned_to === userId)

async function load(id: string, userId: string, role: string) {
  const db = serviceRole()
  const { data: task } = await db.from('tasks').select('id, title, assigned_to, created_by, visibility, due_date, status').eq('id', id).single()
  if (!task || !canSeeTask(task, userId, role)) return null
  // Only work on your plate can be snoozed from your day.
  if (task.assigned_to !== userId && !isOwnTask(task, userId)) return null
  return task
}

/**
 * "Not today": hides the task from your My Day until `until` (default
 * tomorrow). For a task someone gave you, the real deadline never moves.
 * For your own to-do that's due today or overdue, its due date moves too.
 * Body: { until?: 'YYYY-MM-DD' }
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  if (!OPS_WRITE.includes(auth.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  return idempotent(req, auth.user.id, `tasks:snooze:${params.id}`, async () => {
    const body = await req.json().catch(() => ({}))
    const today = dubaiToday()
    const until = isIsoDay(body.until) && body.until > today ? body.until : addDays(today, 1)
    if (until > addDays(today, 60)) return NextResponse.json({ error: 'Snooze up to 60 days' }, { status: 400 })

    const task = await load(params.id, auth.user.id, auth.role)
    if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 })

    const db = serviceRole()
    const { error } = await db.from('task_snoozes').upsert({ user_id: auth.user.id, task_id: task.id, until }, { onConflict: 'user_id,task_id' })
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    let moved = false
    if (isOwnTask(task, auth.user.id) && task.status !== 'done' && (!task.due_date || task.due_date <= today)) {
      const { error: moveError } = await db.from('tasks').update({ due_date: until }).eq('id', task.id)
      moved = !moveError
    }
    return NextResponse.json({ task_id: task.id, until, due_date_moved: moved, previous_due_date: task.due_date })
  })
}

/** Undo a snooze ("put it back in my day"). Body: { restore_due_date?: 'YYYY-MM-DD' | null } */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const task = await load(params.id, auth.user.id, auth.role)
  if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  const db = serviceRole()
  await db.from('task_snoozes').delete().eq('user_id', auth.user.id).eq('task_id', task.id)
  const body = await req.json().catch(() => ({}))
  if (isOwnTask(task, auth.user.id) && 'restore_due_date' in body && (body.restore_due_date === null || isIsoDay(body.restore_due_date))) {
    await db.from('tasks').update({ due_date: body.restore_due_date }).eq('id', task.id)
  }
  return NextResponse.json({ success: true })
}
