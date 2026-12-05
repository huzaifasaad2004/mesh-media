import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { notifyUsers } from '@/lib/notify'
import { addDays, dubaiToday, shiftMonth } from '@/lib/cockpit/dates'
import { monthLabel, monthRange } from '@/lib/clientPackages'
import { getCultureSettings, optedOutIds } from '@/lib/culture/settings'
import { computeCultureStats, podium } from '@/lib/culture/stats'
import { awardBadges, badgesFromStats, lifetimeFirstTime, type Award } from '@/lib/culture/badges'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * Daily at 09:15 Dubai (05:15 UTC).
 *   • Culture on: award milestone badges earned so far (streaks, Lightning,
 *     Centurion, First-time right) — each person told quietly, once.
 *   • First days of a new month (once per month, deduped in cockpit_runs):
 *       – last month's "Right on time" badges and the top 3 podium, with a
 *         short congratulations to those three only (never a ranking for
 *         anyone else);
 *       – "Recap reels ready to generate": a task + notification for
 *         managers listing the clients with delivered work last month.
 * A signed-in manager can run it by hand; it is safe to re-run.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const today = dubaiToday()
  const month = today.slice(0, 7)
  const prev = shiftMonth(month, -1)
  const result: Record<string, unknown> = { day: today }

  try {
    const settings = await getCultureSettings(db)
    if (settings.enabled) {
      const { people } = await computeCultureStats(db, month)
      const awards: Award[] = people.flatMap((p) => badgesFromStats(p, { monthComplete: false }))
      const lifetime = await lifetimeFirstTime(db)
      for (const [userId, n] of Array.from(lifetime.entries())) {
        if (n >= 10 && people.some((p) => p.user_id === userId)) awards.push({ user_id: userId, key: 'first_time_10' })
      }
      result.badges = (await awardBadges(db, awards)).length
    }

    // The month just ended — run once, on the 1st (or the next two days if a run was missed).
    if (Number(today.slice(8, 10)) <= 3) {
      if (settings.enabled && await claim(db, 'culture-month', prev)) {
        const [{ people: last }, optedOut] = await Promise.all([computeCultureStats(db, prev), optedOutIds(db)])
        const awards: Award[] = last.flatMap((p) => badgesFromStats(p, { monthComplete: true }))
        await awardBadges(db, awards)
        if (settings.leaderboard_enabled) {
          const top = podium(last, optedOut)
          for (const e of top) {
            await notifyUsers(db, {
              userIds: [e.user_id], title: `You finished #${e.rank} for ${monthLabel(prev)}`,
              body: `${e.display} — lovely work. Thank you.`, href: '/culture?tab=leaderboard', category: 'culture', email: false,
            }).catch(() => [])
          }
          await awardBadges(db, top.map((e) => ({ user_id: e.user_id, key: 'podium' as const, detail: `#${e.rank} in ${monthLabel(prev)}` })), { notify: false })
          result.podium = top.length
        }
      }
      if (await claim(db, 'recap-reels', prev)) result.recaps = await recapReminder(db, prev, today)
    }
    return NextResponse.json({ success: true, ...result })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}

/** First caller wins (job + key unique) — a retried cron never repeats. */
async function claim(db: SupabaseClient, job: string, key: string) {
  const { data } = await db.from('cockpit_runs').upsert({ job, run_key: key }, { onConflict: 'job,run_key', ignoreDuplicates: true }).select('job')
  return !!data?.length
}

/** "Recap reels ready to generate" for last month: clients with approved
 *  content or delivered (team-visible) work. */
async function recapReminder(db: SupabaseClient, month: string, today: string) {
  const { from, to } = monthRange(month)
  const [content, tasks] = await Promise.all([
    db.from('content_items').select('client_id').eq('status', 'client_approved').gte('client_decided_at', from).lt('client_decided_at', to).limit(5000),
    db.from('tasks').select('client_id').eq('status', 'done').eq('visibility', 'team').not('deliverable_type', 'is', null)
      .not('client_id', 'is', null).gte('completed_at', from).lt('completed_at', to).limit(5000),
  ])
  const ids = Array.from(new Set([...(content.data ?? []), ...(tasks.data ?? [])].map((r: any) => r.client_id).filter(Boolean)))
  if (!ids.length) return { clients: 0 }
  const { data: clients } = await db.from('clients').select('id, company_name').in('id', ids.slice(0, 300)).order('company_name')
  const names = (clients ?? []).map((c: any) => c.company_name as string)
  if (!names.length) return { clients: 0 }

  const label = monthLabel(month)
  const href = `/recap-reels?month=${month}`
  const { data: managers } = await db.from('profiles').select('id, role').in('role', ['owner', 'admin', 'manager']).is('archived_at', null)
  const owner = (managers ?? []).find((m: any) => m.role === 'owner') ?? (managers ?? [])[0]

  const { data: task } = await db.from('tasks').insert({
    title: `Generate ${label} recap reels (${names.length} ${names.length === 1 ? 'client' : 'clients'})`,
    description: `Month-end recap reels are ready to generate for:\n${names.map((n) => `• ${n}`).join('\n')}\n\nOpen Recap Reels (${href}), click “Generate recap reel” for each client, review, then “Share with client”.`,
    status: 'todo', priority: 'medium', due_date: addDays(today, 3),
    visibility: 'managers', assigned_to: owner?.id ?? null, created_by: owner?.id ?? null,
  }).select('id').single()

  await notifyUsers(db, {
    userIds: (managers ?? []).map((m: any) => m.id),
    title: `Recap reels ready to generate — ${label}`,
    body: `${names.length} ${names.length === 1 ? 'client' : 'clients'}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` +${names.length - 6} more` : ''}`,
    href, category: 'task_assignment', email: false,
    ...(task?.id ? { entityType: 'task' as const, entityId: task.id } : {}),
  }).catch(() => [])
  return { clients: names.length, task: task?.id ?? null }
}
