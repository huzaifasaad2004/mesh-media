import { NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { withCommentCounts } from '@/lib/taskCommentCounts'
import { myDayReason, sortMyDay, type MyDayReason } from '@/lib/myDay'
import { dubaiDayStart, dubaiToday } from '@/lib/taskDates'

/**
 * My Day: your open tasks that matter today, in a smart order
 * (overdue → due today → in progress → high priority), minus anything you
 * snoozed, plus your running timer and how many you've finished today.
 * Everything runs through your own database session (row-level security).
 */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { db, user } = auth
  const today = dubaiToday()
  const mine = `assigned_to.eq.${user.id},and(created_by.eq.${user.id},assigned_to.is.null)`

  const [open, doneToday, snoozes, timer] = await Promise.all([
    db.from('tasks')
      .select('id, title, description, status, priority, due_date, assigned_to, created_by, client_id, project_id, visibility, deliverable_type, series_id, reference_url, created_at, updated_at, client:clients(company_name), project:projects(name)')
      .or(mine)
      .in('status', ['todo', 'in_progress'])
      .order('due_date', { ascending: true, nullsFirst: false })
      .limit(500),
    db.from('tasks')
      .select('id', { count: 'exact', head: true })
      .or(mine)
      .eq('status', 'done')
      .gte('updated_at', dubaiDayStart(today)),
    // Missing table (migration not applied yet) just means nothing is snoozed.
    db.from('task_snoozes').select('task_id, until').eq('user_id', user.id).gt('until', today),
    db.from('time_entries')
      .select('id, task_id, project_id, client_id, description, started_at, billable, task:tasks(title)')
      .eq('user_id', user.id)
      .not('started_at', 'is', null)
      .is('ended_at', null)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])
  if (open.error) return NextResponse.json({ error: open.error.message }, { status: 400 })

  const snoozed = new Map((snoozes.data ?? []).map((s: { task_id: string; until: string }) => [s.task_id, s.until]))
  const picked: (Record<string, any> & { reason: MyDayReason; status: string; priority: string; due_date: string | null })[] = []
  for (const task of open.data ?? []) {
    if (snoozed.has(task.id)) continue
    const reason = myDayReason(task, today)
    if (reason) picked.push({ ...task, reason })
  }
  const tasks = await withCommentCounts(db, sortMyDay(picked) as (typeof picked[number] & { id: string })[])

  return NextResponse.json({
    today,
    tasks,
    timer: timer.data ?? null,
    done_today: doneToday.count ?? 0,
    snoozed: snoozed.size,
  })
}
