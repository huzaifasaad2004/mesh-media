import type { SupabaseClient } from '@supabase/supabase-js'
import { addDays, dubaiDateOf, dubaiStart, dubaiToday, dubaiWeekday, monthRange, shiftMonth } from '@/lib/cockpit/dates'
import { chunks, fetchAll, num } from '@/lib/cockpit/data'

/**
 * Light gamification — the numbers behind streaks, badges and the monthly
 * leaderboard. Everything is worked out from work that already happens in
 * Agency OS; nothing is entered by hand.
 *
 *  streak          consecutive working days on which every task due that
 *                  day was done on time (days with nothing due, weekends and
 *                  approved leave are skipped — they never break a streak;
 *                  today only counts once everything due today is done)
 *  on-time rate    tasks due this month (so far) done by their due date
 *  first-time      content the person submitted that the client approved
 *                  with no change requests pinned on it, out of everything
 *                  of theirs decided this month (approved, declined, or sent
 *                  back internally)
 *  fastest lead    quickest first contact on an inbound lead (ad / web
 *                  form) this month
 *  hours           time tracked this month (timers + Mesh Tracker)
 *
 * Task privacy: "Only me" (private) tasks never count — not even for their
 * owner — so a number shown to the team can never reveal one.
 *
 * `db` must be a service-role client; callers gate access first.
 */

export const CULTURE_STAFF_ROLES = ['owner', 'admin', 'manager', 'member', 'viewer']
const STREAK_LOOKBACK_DAYS = 120
export const FAST_LEAD_MIN = 15

export type PersonStats = {
  user_id: string
  name: string
  first_name: string
  avatar_url: string | null
  role: string
  streak: number
  streak_days_month: number
  best_streak_month: number
  tasks_counted: number
  tasks_on_time: number
  on_time_rate: number | null
  content_decided: number
  first_time: number
  first_time_rate: number | null
  leads_contacted: number
  leads_fast: number
  fastest_lead_min: number | null
  hours: number
  shoutouts_received: number
  shoutouts_given: number
  points: number
}

/** Plain UTC ISO without milliseconds (safe inside PostgREST filters). */
const isoAt = (day: string) => dubaiStart(day).replace(/\.\d{3}Z$/, 'Z')

/** How the month's points are made up — shown on the Culture page too. */
export const POINTS = {
  on_time_task: 10,
  first_time_content: 15,
  streak_day: 3,
  hour: 1,
  hour_cap: 200,
  fast_lead: 10,
  shoutout: 5,
}

export function pointsFor(p: Omit<PersonStats, 'points'>) {
  return p.tasks_on_time * POINTS.on_time_task
    + p.first_time * POINTS.first_time_content
    + p.streak_days_month * POINTS.streak_day
    + Math.round(Math.min(p.hours, POINTS.hour_cap)) * POINTS.hour
    + p.leads_fast * POINTS.fast_lead
    + p.shoutouts_received * POINTS.shoutout
}

type TaskRow = { assigned_to: string; due_date: string; status: string; completed_at: string | null; updated_at: string | null }

const doneDay = (t: TaskRow) => (t.status === 'done' ? dubaiDateOf(t.completed_at ?? t.updated_at ?? new Date().toISOString()) : null)
const onTime = (t: TaskRow) => {
  const d = doneDay(t)
  return !!d && d <= t.due_date
}

export async function computeCultureStats(
  db: SupabaseClient,
  month: string,
  opts: { userIds?: string[] } = {},
): Promise<{ month: string; today: string; people: PersonStats[] }> {
  const today = dubaiToday()
  const { start, end } = monthRange(month)
  const monthUntil = end < today ? end : today
  const from = isoAt(start)
  const to = isoAt(`${shiftMonth(month, 1)}-01`)

  let profileQuery = db.from('profiles').select('id, full_name, email, avatar_url, role')
    .in('role', CULTURE_STAFF_ROLES).is('archived_at', null)
  if (opts.userIds?.length) profileQuery = profileQuery.in('id', opts.userIds)
  const { data: profiles, error: profErr } = await profileQuery
  if (profErr) throw new Error(profErr.message)
  const people = (profiles ?? []) as { id: string; full_name: string | null; email: string | null; avatar_url: string | null; role: string }[]
  const ids = people.map((p) => p.id)
  if (!ids.length) return { month, today, people: [] }

  // Streaks look back from today; month numbers need the whole month.
  const lower = start < addDays(today, -STREAK_LOOKBACK_DAYS) ? start : addDays(today, -STREAK_LOOKBACK_DAYS)

  const [{ data: leaveSettings }, tasks, leave, decided, rejected, leads, entries, shoutouts] = await Promise.all([
    db.from('leave_settings').select('weekend_days').eq('id', 1).maybeSingle(),
    Promise.all(chunks(ids).map((chunk) => fetchAll<TaskRow>((a, b) => db.from('tasks')
      .select('assigned_to, due_date, status, completed_at, updated_at')
      .in('assigned_to', chunk).neq('visibility', 'private')
      .gte('due_date', lower).lte('due_date', today).range(a, b)))).then((r) => r.flat()),
    db.from('leave_requests').select('user_id, start_date, end_date').eq('status', 'approved')
      .lte('start_date', today).gte('end_date', lower).limit(5000)
      .then((r) => (r.error ? [] : r.data ?? [])),
    fetchAll<any>((a, b) => db.from('content_items').select('id, created_by, status')
      .in('status', ['client_approved', 'client_declined']).gte('client_decided_at', from).lt('client_decided_at', to).range(a, b)).catch(() => [] as any[]),
    fetchAll<any>((a, b) => db.from('content_items').select('id, created_by, status')
      .eq('status', 'manager_rejected').gte('manager_decided_at', from).lt('manager_decided_at', to).range(a, b)).catch(() => [] as any[]),
    fetchAll<any>((a, b) => db.from('leads').select('first_contacted_by, created_at, first_contacted_at, external_source, created_by')
      .not('first_contacted_by', 'is', null).gte('first_contacted_at', from).lt('first_contacted_at', to).range(a, b)).catch(() => [] as any[]),
    fetchAll<any>((a, b) => db.from('time_entries').select('user_id, minutes, started_at, ended_at')
      .gte('entry_date', start).lte('entry_date', end).range(a, b)),
    fetchAll<any>((a, b) => db.from('shoutouts').select('from_user, to_user')
      .is('hidden_at', null).gte('created_at', from).lt('created_at', to).range(a, b)).catch(() => [] as any[]),
  ])

  const weekend = new Set<number>(Array.isArray(leaveSettings?.weekend_days) ? leaveSettings!.weekend_days.map(Number) : [0, 6])
  const onLeave = new Set<string>()
  for (const l of leave as any[]) {
    for (let d = l.start_date < lower ? lower : l.start_date; d <= l.end_date && d <= today; d = addDays(d, 1)) onLeave.add(`${l.user_id}|${d}`)
  }

  // Client change requests pinned on approved content → not "first time".
  const approvedIds = decided.filter((c: any) => c.status === 'client_approved').map((c: any) => c.id)
  const pinned = new Set<string>()
  for (const chunk of chunks(approvedIds)) {
    const { data } = await db.from('content_item_comments').select('content_item_id')
      .in('content_item_id', chunk).eq('author_kind', 'client').is('parent_id', null)
    for (const r of data ?? []) pinned.add(r.content_item_id)
  }

  const byPerson = new Map<string, TaskRow[]>()
  for (const t of tasks) {
    if (!t.assigned_to || !t.due_date) continue
    const list = byPerson.get(t.assigned_to) ?? []
    list.push(t)
    byPerson.set(t.assigned_to, list)
  }

  const now = Date.now()
  const out: PersonStats[] = people.map((p) => {
    const mine = byPerson.get(p.id) ?? []
    const byDay = new Map<string, TaskRow[]>()
    for (const t of mine) byDay.set(t.due_date, [...(byDay.get(t.due_date) ?? []), t])
    const workday = (d: string) => !weekend.has(dubaiWeekday(d)) && !onLeave.has(`${p.id}|${d}`)

    // Current streak, walking back from today.
    let streak = 0
    for (let d = today; d >= lower; d = addDays(d, -1)) {
      const due = byDay.get(d)
      if (!due?.length || !workday(d)) continue
      const allOk = due.every(onTime)
      if (allOk) streak++
      else if (d === today) continue // still time today
      else break
    }

    // This month: qualifying days, best run, on-time rate.
    let streakDays = 0
    let run = 0
    let best = 0
    let counted = 0
    let ok = 0
    for (let d = start; d <= monthUntil; d = addDays(d, 1)) {
      const due = byDay.get(d)
      if (!due?.length) continue
      for (const t of due) {
        if (d === today && t.status !== 'done') continue // not late yet
        counted++
        if (onTime(t)) ok++
      }
      if (!workday(d)) continue
      const allOk = due.every(onTime)
      if (allOk) { streakDays++; run++; best = Math.max(best, run) }
      else if (d !== today) run = 0
    }

    const myDecided = [...decided, ...rejected].filter((c: any) => c.created_by === p.id)
    const firstTime = myDecided.filter((c: any) => c.status === 'client_approved' && !pinned.has(c.id)).length

    // Inbound leads only (ads, web forms) — a lead someone typed in themselves
    // after a call isn't a response time.
    const myLeads = (leads as any[]).filter((l) => l.first_contacted_by === p.id && (l.external_source || !l.created_by))
    const responses = myLeads.map((l) => Math.max(0, (Date.parse(l.first_contacted_at) - Date.parse(l.created_at)) / 60000))
    const fastest = responses.length ? Math.round(Math.min(...responses) * 10) / 10 : null

    const minutes = (entries as any[]).filter((e) => e.user_id === p.id).reduce((s, e) => s + Math.min(24 * 60,
      e.started_at && !e.ended_at ? Math.max(0, Math.round((now - Date.parse(e.started_at)) / 60000)) : num(e.minutes)), 0)

    const base = {
      user_id: p.id,
      name: p.full_name || p.email || 'Team member',
      first_name: (p.full_name || p.email || 'Team member').trim().split(/\s+/)[0],
      avatar_url: p.avatar_url ?? null,
      role: p.role,
      streak,
      streak_days_month: streakDays,
      best_streak_month: best,
      tasks_counted: counted,
      tasks_on_time: ok,
      on_time_rate: counted ? Math.round((ok / counted) * 1000) / 10 : null,
      content_decided: myDecided.length,
      first_time: firstTime,
      first_time_rate: myDecided.length ? Math.round((firstTime / myDecided.length) * 1000) / 10 : null,
      leads_contacted: myLeads.length,
      leads_fast: responses.filter((m) => m <= FAST_LEAD_MIN).length,
      fastest_lead_min: fastest,
      hours: Math.round((minutes / 60) * 10) / 10,
      shoutouts_received: (shoutouts as any[]).filter((s) => s.to_user === p.id).length,
      shoutouts_given: (shoutouts as any[]).filter((s) => s.from_user === p.id).length,
    }
    return { ...base, points: pointsFor(base) }
  })

  return { month, today, people: out }
}

/* ───────────── leaderboard ───────────── */

export type BoardKey = 'points' | 'on_time' | 'first_time' | 'speed' | 'hours' | 'streak'

export const fmtMinutes = (m: number) => {
  if (m < 1) return 'under 1 min'
  if (m < 60) return `${Math.round(m)} min`
  const h = Math.floor(m / 60)
  return `${h} h${Math.round(m % 60) ? ` ${Math.round(m % 60)} min` : ''}`
}

const BOARDS: Record<BoardKey, {
  label: string
  hint: string
  eligible: (p: PersonStats) => boolean
  value: (p: PersonStats) => number
  tie?: (p: PersonStats) => number
  asc?: boolean
  display: (p: PersonStats) => string
  join: string
}> = {
  points: {
    label: 'Momentum', hint: 'Points from on-time work, first-time approvals, streaks, hours, fast replies and shout-outs.',
    eligible: (p) => p.points > 0, value: (p) => p.points, display: (p) => `${p.points.toLocaleString('en-AE')} pts`,
    join: 'Finish a task on time to get on the board.',
  },
  on_time: {
    label: 'Right on time', hint: 'Share of tasks done by their due date (5+ tasks).',
    eligible: (p) => p.tasks_counted >= 5, value: (p) => p.on_time_rate ?? 0, tie: (p) => p.tasks_on_time,
    display: (p) => `${Math.round(p.on_time_rate ?? 0)}%`, join: 'Appears after 5 tasks due this month.',
  },
  first_time: {
    label: 'First-time right', hint: 'Content approved by the client with no changes (3+ pieces).',
    eligible: (p) => p.content_decided >= 3, value: (p) => p.first_time_rate ?? 0, tie: (p) => p.first_time,
    display: (p) => `${Math.round(p.first_time_rate ?? 0)}%`, join: 'Appears after 3 pieces of content are decided.',
  },
  speed: {
    label: 'Quickest reply', hint: 'Fastest first contact on a new inbound lead.',
    eligible: (p) => p.fastest_lead_min !== null, value: (p) => p.fastest_lead_min ?? 0, asc: true, tie: (p) => -p.leads_fast,
    display: (p) => fmtMinutes(p.fastest_lead_min ?? 0), join: 'Appears once you contact a new lead.',
  },
  hours: {
    label: 'Hours tracked', hint: 'Time on timers and Mesh Tracker this month.',
    eligible: (p) => p.hours > 0, value: (p) => p.hours, display: (p) => `${Math.round(p.hours)} h`,
    join: 'Track time to appear here.',
  },
  streak: {
    label: 'Longest streak', hint: 'Working days in a row with everything due done on time.',
    eligible: (p) => p.streak > 0, value: (p) => p.streak, display: (p) => `${p.streak} ${p.streak === 1 ? 'day' : 'days'}`,
    join: 'Finish today’s tasks on time to start one.',
  },
}

export type BoardEntry = { rank: number; user_id: string; name: string; avatar_url: string | null; display: string; mine: boolean }
export type Board = {
  key: BoardKey
  label: string
  hint: string
  top: BoardEntry[]
  /** Only ever the viewer's own position — never anyone else's below the top 3. */
  me: { rank: number; display: string } | null
  join: string
}

/** Top 3 per board + the viewer's own position. People who opted out are
 *  left off entirely (and see no position for themselves). */
export function buildBoards(people: PersonStats[], meId: string | null, optedOut: Set<string>): Board[] {
  return (Object.keys(BOARDS) as BoardKey[]).map((key) => {
    const b = BOARDS[key]
    const ranked = people.filter((p) => !optedOut.has(p.user_id) && b.eligible(p))
      .sort((x, y) => {
        const d = b.asc ? b.value(x) - b.value(y) : b.value(y) - b.value(x)
        if (d) return d
        const t = (b.tie?.(y) ?? 0) - (b.tie?.(x) ?? 0)
        return t || x.name.localeCompare(y.name)
      })
    const better = (p: PersonStats) => ranked.filter((q) => (b.asc ? b.value(q) < b.value(p) : b.value(q) > b.value(p))).length
    const top = ranked.slice(0, 3).map((p) => ({
      rank: better(p) + 1, user_id: p.user_id, name: p.name, avatar_url: p.avatar_url, display: b.display(p), mine: p.user_id === meId,
    }))
    const meStats = meId ? ranked.find((p) => p.user_id === meId) : undefined
    return {
      key, label: b.label, hint: b.hint, top, join: b.join,
      me: meStats ? { rank: better(meStats) + 1, display: b.display(meStats) } : null,
    }
  })
}

/** The month's top 3 by points (opted-out people skipped) — TV and podium badge. */
export function podium(people: PersonStats[], optedOut: Set<string>) {
  return buildBoards(people, null, optedOut).find((b) => b.key === 'points')?.top ?? []
}
