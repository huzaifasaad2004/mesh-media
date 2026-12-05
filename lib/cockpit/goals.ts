import type { SupabaseClient } from '@supabase/supabase-js'
import { round2 } from '@/lib/fx'
import { daysInMonth, dubaiStart, dubaiToday, monthRange, shiftMonth } from '@/lib/cockpit/dates'
import { fetchAll, num, profileNames, receiptsBetween } from '@/lib/cockpit/data'
import type { Viewer } from '@/lib/cockpit/access'

/**
 * Monthly goals for the company, teams and people, with live progress.
 *
 *  revenue     payments received this month, ex-VAT (company only)
 *  leads       leads created this month (a person's = assigned to them, or
 *              added by them when unassigned)
 *  videos      tasks finished this month with deliverable short/long video
 *  tasks_done  tasks finished this month
 *  hours       time logged this month (incl. Mesh Tracker)
 *
 * Task privacy: "Only me" tasks never count towards anything someone else
 * can see — they only count on your OWN personal goal, and only when you're
 * the one looking.
 */

export type GoalMetric = 'revenue' | 'leads' | 'videos' | 'tasks_done' | 'hours'
export type GoalScope = 'company' | 'team' | 'person'

export const GOAL_METRICS: Record<GoalMetric, { label: string; unit: 'AED' | 'h' | ''; scopes: GoalScope[] }> = {
  revenue: { label: 'Revenue', unit: 'AED', scopes: ['company'] },
  leads: { label: 'New leads', unit: '', scopes: ['company', 'team', 'person'] },
  videos: { label: 'Videos delivered', unit: '', scopes: ['company', 'team', 'person'] },
  tasks_done: { label: 'Tasks done', unit: '', scopes: ['company', 'team', 'person'] },
  hours: { label: 'Hours tracked', unit: 'h', scopes: ['company', 'team', 'person'] },
}
export const isGoalMetric = (v: unknown): v is GoalMetric => typeof v === 'string' && v in GOAL_METRICS
export const isGoalScope = (v: unknown): v is GoalScope => v === 'company' || v === 'team' || v === 'person'

export const VIDEO_TYPES = ['short_video', 'long_video']

export type Team = { id: string; name: string; color: string; members: { id: string; name: string; avatar_url: string | null }[] }

export type GoalView = {
  id: string
  scope: GoalScope
  team_id: string | null
  team_name: string | null
  team_color: string | null
  user_id: string | null
  user_name: string | null
  metric: GoalMetric
  label: string
  unit: 'AED' | 'h' | ''
  month: string
  target: number
  actual: number
  progress: number
  expected: number | null
  pace: 'done' | 'ahead' | 'on_track' | 'behind' | 'missed' | 'upcoming'
  note: string | null
  can_edit: boolean
  mine: boolean
}

export async function loadTeams(db: SupabaseClient): Promise<Team[]> {
  const [{ data: teams, error }, { data: members }] = await Promise.all([
    db.from('teams').select('id, name, color').order('name'),
    db.from('team_members').select('team_id, user_id'),
  ])
  if (error) throw new Error(error.message)
  const names = await profileNames(db, (members ?? []).map((m: any) => m.user_id))
  return (teams ?? []).map((t: any) => ({
    id: t.id, name: t.name, color: t.color,
    members: (members ?? []).filter((m: any) => m.team_id === t.id)
      .map((m: any) => ({ id: m.user_id, name: names.get(m.user_id)?.name ?? 'Team member', avatar_url: names.get(m.user_id)?.avatar_url ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }))
}

export function canSeeGoal(g: { scope: string; user_id: string | null; metric: string }, v: Viewer) {
  if (!v.staff) return false
  if (g.metric === 'revenue' && !v.finance) return false
  if (g.scope === 'person') return g.user_id === v.id || v.manager
  return true
}

export function canEditGoal(g: { scope: string; user_id: string | null; metric: string }, v: Viewer) {
  if (!v.staff) return false
  if (g.metric === 'revenue' && !v.finance) return false
  return v.manager || (g.scope === 'person' && g.user_id === v.id)
}

type TaskRow = { assigned_to: string | null; created_by: string | null; visibility: string | null; deliverable_type: string | null }

/** Everything the month's goals are measured on. */
async function monthFacts(db: SupabaseClient, month: string, needRevenue: boolean) {
  const { start, end } = monthRange(month)
  const from = dubaiStart(start)
  const to = dubaiStart(`${shiftMonth(month, 1)}-01`)
  const taskCols = 'assigned_to, created_by, visibility, deliverable_type'
  const [revenue, leads, doneNew, doneOld, entries] = await Promise.all([
    needRevenue ? receiptsBetween(db, start, end).then((r) => round2(r.reduce((s, x) => s + x.net, 0))) : Promise.resolve(0),
    fetchAll<any>((a, b) => db.from('leads').select('assigned_to, created_by').gte('created_at', from).lt('created_at', to).range(a, b)),
    fetchAll<TaskRow>((a, b) => db.from('tasks').select(taskCols).eq('status', 'done').gte('completed_at', from).lt('completed_at', to).range(a, b)),
    // Done before completed_at existed: fall back to the last update.
    fetchAll<TaskRow>((a, b) => db.from('tasks').select(taskCols).eq('status', 'done').is('completed_at', null).gte('updated_at', from).lt('updated_at', to).range(a, b)),
    fetchAll<any>((a, b) => db.from('time_entries').select('user_id, minutes, started_at, ended_at').gte('entry_date', start).lte('entry_date', end).range(a, b)),
  ])
  const now = Date.now()
  return {
    revenue,
    leads: leads.map((l) => (l.assigned_to ?? l.created_by ?? null) as string | null),
    tasks: [...doneNew, ...doneOld],
    hours: entries.map((e) => ({
      user: e.user_id as string,
      minutes: Math.min(24 * 60, e.started_at && !e.ended_at ? Math.max(0, Math.round((now - Date.parse(e.started_at)) / 60000)) : num(e.minutes)),
    })),
  }
}

/** Goals for a month that this person may see, with progress. */
export async function goalsForViewer(db: SupabaseClient, v: Viewer, month: string): Promise<{ goals: GoalView[]; teams: Team[]; myTeamId: string | null }> {
  const [teams, { data: rows, error }] = await Promise.all([
    loadTeams(db),
    db.from('goals').select('id, scope, team_id, user_id, metric, month, target, note').eq('month', `${month}-01`),
  ])
  if (error) throw new Error(error.message)
  const visible = (rows ?? []).filter((g: any) => canSeeGoal(g, v))
  const myTeamId = teams.find((t) => t.members.some((m) => m.id === v.id))?.id ?? null
  if (!visible.length) return { goals: [], teams, myTeamId }

  const facts = await monthFacts(db, month, visible.some((g: any) => g.metric === 'revenue'))
  const personNames = await profileNames(db, visible.map((g: any) => g.user_id))
  const teamById = new Map(teams.map((t) => [t.id, t]))

  const today = dubaiToday()
  const current = today.slice(0, 7) === month
  const days = daysInMonth(month)
  const elapsed = current ? Number(today.slice(8, 10)) / days : month < today.slice(0, 7) ? 1 : 0

  const goals = visible.map((g: any): GoalView => {
    const metric = g.metric as GoalMetric
    const team = g.team_id ? teamById.get(g.team_id) : undefined
    const members = g.scope === 'team' ? new Set((team?.members ?? []).map((m) => m.id)) : null
    const inScope = (userId: string | null) =>
      g.scope === 'company' ? true : g.scope === 'team' ? !!userId && members!.has(userId) : userId === g.user_id
    // Private tasks: only on your own personal goal, seen by you.
    const ownView = g.scope === 'person' && g.user_id === v.id
    const taskCounts = (t: TaskRow) => t.visibility !== 'private' || (ownView && t.created_by === v.id)

    let actual = 0
    if (metric === 'revenue') actual = facts.revenue
    else if (metric === 'leads') actual = facts.leads.filter(inScope).length
    else if (metric === 'tasks_done') actual = facts.tasks.filter((t) => inScope(t.assigned_to) && taskCounts(t)).length
    else if (metric === 'videos') actual = facts.tasks.filter((t) => inScope(t.assigned_to) && taskCounts(t) && VIDEO_TYPES.includes(t.deliverable_type ?? '')).length
    else if (metric === 'hours') actual = Math.round((facts.hours.filter((h) => inScope(h.user)).reduce((s, h) => s + h.minutes, 0) / 60) * 10) / 10

    const target = num(g.target)
    const progress = target > 0 ? actual / target : 0
    const expected = current ? Math.round(target * elapsed * 10) / 10 : null
    let pace: GoalView['pace']
    if (actual >= target) pace = 'done'
    else if (month > today.slice(0, 7)) pace = 'upcoming'
    else if (!current) pace = 'missed'
    else if (actual >= target * elapsed * 1.1) pace = 'ahead'
    else if (actual >= target * elapsed * 0.85) pace = 'on_track'
    else pace = 'behind'

    return {
      id: g.id, scope: g.scope, team_id: g.team_id ?? null, team_name: team?.name ?? null, team_color: team?.color ?? null,
      user_id: g.user_id ?? null, user_name: g.user_id ? personNames.get(g.user_id)?.name ?? 'Team member' : null,
      metric, label: GOAL_METRICS[metric].label, unit: GOAL_METRICS[metric].unit, month,
      target, actual, progress: Math.round(progress * 1000) / 1000, expected, pace, note: g.note ?? null,
      can_edit: canEditGoal(g, v),
      mine: g.scope === 'company' || (g.scope === 'team' && g.team_id === myTeamId) || (g.scope === 'person' && g.user_id === v.id),
    }
  })

  const order = { company: 0, team: 1, person: 2 }
  const metricOrder: GoalMetric[] = ['revenue', 'leads', 'videos', 'tasks_done', 'hours']
  goals.sort((a, b) => order[a.scope] - order[b.scope]
    || (a.team_name ?? a.user_name ?? '').localeCompare(b.team_name ?? b.user_name ?? '')
    || metricOrder.indexOf(a.metric) - metricOrder.indexOf(b.metric))
  return { goals, teams, myTeamId }
}
