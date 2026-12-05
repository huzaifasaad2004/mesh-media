import { NextRequest, NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { OPS_WRITE, requireTasksManage, requireUser, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { canSeeTask } from '@/lib/taskVisibility'
import type { Role } from '@/lib/roles'
import { normalizeDeliverableType } from '@/lib/taskDeliverables'
import { addDays, dubaiToday } from '@/lib/taskDates'
import { describeRepeat, occurrencesBetween, parseRepeat, ruleFromRow, ruleToRow } from '@/lib/recurrence'
import { generateSeries, SERIES_COLUMNS, untouchedFutureOccurrences, type SeriesRow } from '@/lib/taskSeries'

const PRIORITIES = ['low', 'medium', 'high', 'urgent']

type Gate = { user: User; role: Role; isManager: boolean }

async function gate(): Promise<Gate | { res: NextResponse }> {
  const auth = await requireUser()
  if ('res' in auth) return auth
  const managesAuth = await requireTasksManage()
  return { user: auth.user, role: auth.role, isManager: !('res' in managesAuth) }
}

async function loadSeries(id: string, g: Gate) {
  const db = serviceRole()
  const { data } = await db.from('task_series').select(SERIES_COLUMNS).eq('id', id).maybeSingle()
  const series = data as SeriesRow | null
  if (!series || !canSeeTask(series, g.user.id, g.role)) return null
  const mayEdit = series.created_by === g.user.id || (g.isManager && series.visibility !== 'private')
  const maySee = mayEdit || series.assigned_to === g.user.id || ['owner', 'admin', 'manager', 'viewer'].includes(g.role)
  return maySee ? { series, mayEdit } : null
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const g = await gate()
  if ('res' in g) return g.res
  const found = await loadSeries(params.id, g)
  if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { series, mayEdit } = found
  const today = dubaiToday()
  const rule = ruleFromRow(series)
  const db = serviceRole()
  const { count } = await db.from('tasks').select('id', { count: 'exact', head: true }).eq('series_id', series.id).neq('status', 'done')
  return NextResponse.json({
    ...series,
    summary: describeRepeat(rule),
    upcoming: series.active ? occurrencesBetween(rule, today, addDays(today, 400), 4) : [],
    open_occurrences: count ?? 0,
    can_edit: mayEdit,
    is_template: !!series.template_input,
  })
}

/**
 * Change a repeating task. Body: any of { repeat, title, description,
 * assigned_to, priority, deliverable_type, ends_on, active }. Upcoming
 * copies nobody has started yet (To do, no comments, no time) follow the
 * change; ones already in progress are left alone.
 */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await gate()
  if ('res' in g) return g.res
  if (!g.isManager && !OPS_WRITE.includes(g.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const found = await loadSeries(params.id, g)
  if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!found.mayEdit) return NextResponse.json({ error: 'Only the person who set this up or a manager can change it' }, { status: 403 })
  const { series } = found
  const body = await req.json().catch(() => ({}))
  const today = dubaiToday()
  const db = serviceRole()

  const content: Record<string, unknown> = {}
  if (!series.template_input) {
    if ('title' in body) {
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 250) : ''
      if (!title) return NextResponse.json({ error: 'Give it a title' }, { status: 400 })
      content.title = title
    }
    if ('description' in body) content.description = typeof body.description === 'string' ? body.description.trim() || null : null
    if ('priority' in body) {
      if (!PRIORITIES.includes(body.priority)) return NextResponse.json({ error: 'Choose a priority' }, { status: 400 })
      content.priority = body.priority
    }
    if ('deliverable_type' in body) {
      try {
        content.deliverable_type = normalizeDeliverableType(body.deliverable_type)
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid deliverable type' }, { status: 400 })
      }
    }
    if ('assigned_to' in body) {
      const to = typeof body.assigned_to === 'string' && body.assigned_to ? body.assigned_to : null
      if (!g.isManager && to && to !== g.user.id) return NextResponse.json({ error: 'You can only assign your own tasks to yourself' }, { status: 403 })
      if (series.visibility === 'private' && to && to !== series.created_by) return NextResponse.json({ error: '“Only me” tasks can only be assigned to the person who made them' }, { status: 400 })
      if (to) {
        const { data: person } = await db.from('profiles').select('id').eq('id', to).is('archived_at', null).neq('role', 'client').maybeSingle()
        if (!person) return NextResponse.json({ error: 'Choose someone on the team' }, { status: 400 })
      }
      content.assigned_to = to
    }
  }

  const patch: Record<string, unknown> = { ...content }
  let ruleChanged = false
  if ('repeat' in body) {
    try {
      const rule = parseRepeat(body.repeat, series.starts_on)
      if (!rule) return NextResponse.json({ error: 'To stop repeating, use “Stop repeating”' }, { status: 400 })
      const before = ruleToRow(ruleFromRow(series))
      const after = ruleToRow(rule)
      ruleChanged = JSON.stringify(before) !== JSON.stringify(after)
      Object.assign(patch, after)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid repeat rule' }, { status: 400 })
    }
  } else if ('ends_on' in body) {
    const ends = typeof body.ends_on === 'string' && body.ends_on ? body.ends_on : null
    if (ends && ends < series.starts_on) return NextResponse.json({ error: 'The end date must be after the start date' }, { status: 400 })
    patch.ends_on = ends
    ruleChanged = ends !== series.ends_on
  }
  const resuming = body.active === true && !series.active
  if (typeof body.active === 'boolean') patch.active = body.active

  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })

  // Upcoming, untouched copies follow the change.
  let removed = 0
  if (ruleChanged || resuming) {
    const stale = await untouchedFutureOccurrences(db, series.id, today)
    if (stale.length) {
      await db.from('tasks').delete().in('id', stale)
      removed = stale.length
    }
    patch.generated_through = today
  } else if (Object.keys(content).length) {
    const future = await untouchedFutureOccurrences(db, series.id, today)
    if (future.length) await db.from('tasks').update(content).in('id', future)
  }

  const { data: updated, error } = await db.from('task_series').update(patch).eq('id', series.id).select(SERIES_COLUMNS).single()
  if (error || !updated) return NextResponse.json({ error: error?.message ?? 'Couldn’t save' }, { status: 400 })
  let created = 0
  if ((ruleChanged || resuming) && (updated as SeriesRow).active) {
    created = (await generateSeries(db, updated as SeriesRow, today, { from: addDays(today, 1), quiet: true })).created.length
  }
  await logActivity(g.user, 'update', 'task_series', series.id, series.visibility === 'private' ? 'Private recurring task' : updated.title)
  return NextResponse.json({ ...updated, summary: describeRepeat(ruleFromRow(updated as SeriesRow)), removed, created })
}

/** Stop repeating. `?remove_future=1` also removes upcoming copies nobody has started. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const g = await gate()
  if ('res' in g) return g.res
  const found = await loadSeries(params.id, g)
  if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!found.mayEdit) return NextResponse.json({ error: 'Only the person who set this up or a manager can stop it' }, { status: 403 })
  const db = serviceRole()
  const { error } = await db.from('task_series').update({ active: false }).eq('id', found.series.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  let removed = 0
  if (req.nextUrl.searchParams.get('remove_future') === '1') {
    const stale = await untouchedFutureOccurrences(db, found.series.id, dubaiToday())
    if (stale.length) {
      await db.from('tasks').delete().in('id', stale)
      removed = stale.length
    }
  }
  await logActivity(g.user, 'stop', 'task_series', found.series.id, found.series.visibility === 'private' ? 'Private recurring task' : found.series.title)
  return NextResponse.json({ success: true, removed })
}
