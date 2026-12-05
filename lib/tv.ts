import { createHash, randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { round2 } from '@/lib/fx'
import { addDays, dubaiStart, dubaiToday } from '@/lib/cockpit/dates'
import { one, profileNames, receiptsBetween } from '@/lib/cockpit/data'
import { goalsForViewer } from '@/lib/cockpit/goals'
import type { Viewer } from '@/lib/cockpit/access'
import { DELIVERABLE_LABELS, isDeliverableType } from '@/lib/taskDeliverables'
import { looksLikeImage } from '@/lib/deliverables'
import { resolveOwnUrls } from '@/lib/ownStorage'
import type { CultureSettings } from '@/lib/culture/settings'
import { optedOutIds } from '@/lib/culture/settings'
import { computeCultureStats, podium } from '@/lib/culture/stats'
import { listShoutouts } from '@/lib/culture/shoutouts'

/**
 * Office TV (/tv). The screen has no staff login: a manager creates a secret
 * link (/tv?key=…); only the key's SHA-256 is stored, and revoking it stops
 * the screen on its next refresh. Everything here is built for a wall in the
 * office — so no lead names, phone numbers or emails, no private or
 * managers-only tasks, only client meetings (never internal ones), and no
 * money unless the owner switched "show revenue" on.
 */

export const newTvKey = () => randomBytes(24).toString('base64url')
export const hashTvKey = (key: string) => createHash('sha256').update(key).digest('hex')

export async function screenForKey(db: SupabaseClient, key: string | null | undefined) {
  if (!key || !/^[A-Za-z0-9_-]{20,100}$/.test(key)) return null
  const { data } = await db.from('tv_screens').select('id, name, last_seen_at, revoked_at').eq('token_hash', hashTvKey(key)).maybeSingle()
  if (!data || data.revoked_at) return null
  if (!data.last_seen_at || Date.now() - Date.parse(data.last_seen_at) > 5 * 60_000) {
    await db.from('tv_screens').update({ last_seen_at: new Date().toISOString() }).eq('id', data.id)
  }
  return { id: data.id as string, name: data.name as string }
}

const SOURCE_LABEL: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', google_ads: 'Google Ads', tiktok: 'TikTok', linkedin: 'LinkedIn',
  whatsapp: 'WhatsApp', website: 'Website', referral: 'Referral', event: 'Event', cold_outreach: 'Outreach',
  existing_network: 'Network', other: 'Other',
}

/** The TV can see company + team goals, never personal ones; revenue only when allowed. */
const tvViewer = (finance: boolean): Viewer => ({
  id: '00000000-0000-0000-0000-000000000000', role: 'viewer', admin: false, manager: false, staff: true,
  finance, payroll: false, leads: false, contractors: false, ads: false,
})

/** Abu Dhabi prayer times + Hijri date (free Aladhan API, same source as
 *  Celine), cached for six hours. Optional: null if it can't be reached. */
async function prayerTimes(day: string) {
  try {
    const [y, m, d] = day.split('-')
    const res = await fetch(`https://api.aladhan.com/v1/timingsByCity/${d}-${m}-${y}?city=Abu%20Dhabi&country=United%20Arab%20Emirates`, { next: { revalidate: 21600 } })
    if (!res.ok) return null
    const json: any = await res.json()
    const t = json?.data?.timings
    const h = json?.data?.date?.hijri
    if (!t) return null
    const times = Object.fromEntries(['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'].map((k) => [k, String(t[k] ?? '').slice(0, 5)]))
    return { hijri: h ? `${h.day} ${h.month?.en ?? ''} ${h.year}`.trim() : null, times }
  } catch {
    return null
  }
}

// The leaderboard is the heaviest part — a few minutes old is fine on a TV.
let starsCache: { at: number; key: string; value: { rank: number; name: string; avatar_url: string | null; display: string }[] } | null = null

export async function tvPayload(db: SupabaseClient, settings: CultureSettings) {
  const today = dubaiToday()
  const month = today.slice(0, 7)
  const dayStart = dubaiStart(today)
  const weekStart = dubaiStart(addDays(today, -6))
  const now = new Date()
  const culture = settings.enabled

  const [
    leadsToday, leadsWeek, latestLead, doneToday, approvedToday, meetings, shoots, trackerStatus, timers,
    goals, shoutouts, revenue, prayer,
  ] = await Promise.all([
    db.from('leads').select('id', { count: 'exact', head: true }).gte('created_at', dayStart),
    db.from('leads').select('id', { count: 'exact', head: true }).gte('created_at', weekStart),
    db.from('leads').select('source, external_source, ad_details, created_at, assigned_to, first_contacted_at').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('tasks').select('deliverable_type, client:clients(company_name)').eq('status', 'done').eq('visibility', 'team').gte('completed_at', dayStart).limit(500),
    db.from('content_items').select('id, title, thumbnail_url, file_url, media_type, platform, client_decided_at, client:clients(company_name)')
      .eq('status', 'client_approved').gte('client_decided_at', dayStart).order('client_decided_at', { ascending: false }).limit(8),
    db.from('meetings').select('title, start_time, end_time, client:clients(company_name)').eq('status', 'scheduled').not('client_id', 'is', null)
      .gte('end_time', now.toISOString()).lte('start_time', dubaiStart(addDays(today, 4))).order('start_time', { ascending: true }).limit(8),
    db.from('tasks').select('due_date, status, client:clients(company_name)').eq('deliverable_type', 'photo_shoot').eq('visibility', 'team').neq('status', 'done')
      .gte('due_date', today).lte('due_date', addDays(today, 7)).order('due_date', { ascending: true }).limit(8),
    db.from('tracker_status').select('user_id, last_seen_at, tracking'),
    db.from('time_entries').select('user_id, started_at').not('started_at', 'is', null).is('ended_at', null),
    goalsForViewer(db, tvViewer(settings.tv_show_revenue), month).then((g) => g.goals.filter((x) => x.scope !== 'person')).catch(() => []),
    culture ? listShoutouts(db, { since: new Date(Date.now() - 30 * 86400_000).toISOString(), limit: 6 }) : Promise.resolve([]),
    settings.tv_show_revenue ? receiptsBetween(db, `${month}-01`, today).then((r) => round2(r.reduce((s, x) => s + x.net, 0))).catch(() => null) : Promise.resolve(null),
    prayerTimes(today),
  ])

  // Latest lead — where it came from and how fast we answered; never who it is.
  const l = latestLead.data as any
  const lead = l ? {
    source: SOURCE_LABEL[l.source] ?? 'Other',
    campaign: (l.ad_details?.campaign_name ?? l.ad_details?.form_name ?? null) as string | null,
    at: l.created_at as string,
    owner: l.assigned_to ? ((await profileNames(db, [l.assigned_to])).get(l.assigned_to)?.name ?? '').split(/\s+/)[0] || null : null,
    response_min: l.first_contacted_at ? Math.max(0, Math.round((Date.parse(l.first_contacted_at) - Date.parse(l.created_at)) / 60000)) : null,
  } : null

  // Today's deliveries (team-visible tasks only) and client approvals.
  const doneRows = (doneToday.data ?? []) as any[]
  const byType = new Map<string, number>()
  for (const t of doneRows) if (isDeliverableType(t.deliverable_type)) byType.set(t.deliverable_type, (byType.get(t.deliverable_type) ?? 0) + 1)
  const approvals = (approvedToday.data ?? []) as any[]
  const thumbs = await resolveOwnUrls(db, approvals.map((a) => a.thumbnail_url || (looksLikeImage(a.file_url) ? a.file_url : null)).filter(Boolean), 6 * 3600)

  // Who's working: tracker seen in the last 3 minutes, or a timer running (< 16 h).
  const nowMs = Date.now()
  const working = new Map<string, string | null>()
  for (const t of (timers.data ?? []) as any[]) if (nowMs - Date.parse(t.started_at) < 16 * 3600_000) working.set(t.user_id, t.started_at)
  for (const s of (trackerStatus.data ?? []) as any[]) {
    if (s.tracking && nowMs - Date.parse(s.last_seen_at) < 3 * 60_000 && !working.has(s.user_id)) working.set(s.user_id, null)
  }
  const workingNames = await profileNames(db, Array.from(working.keys()))

  // Stars of the month (top 3 by points; opted-out people never appear).
  let stars: { rank: number; name: string; avatar_url: string | null; display: string }[] = []
  if (culture && settings.leaderboard_enabled) {
    const key = `${month}`
    if (starsCache && starsCache.key === key && nowMs - starsCache.at < 5 * 60_000) stars = starsCache.value
    else {
      const [{ people }, optedOut] = await Promise.all([computeCultureStats(db, month), optedOutIds(db)])
      stars = podium(people, optedOut).map((e) => ({ rank: e.rank, name: e.name, avatar_url: e.avatar_url, display: e.display }))
      starsCache = { at: nowMs, key, value: stars }
    }
  }

  const agenda = [
    ...((meetings.data ?? []) as any[]).map((m) => ({ kind: 'meeting' as const, title: m.title as string, client: one<any>(m.client)?.company_name ?? null, at: m.start_time as string, day: null as string | null })),
    ...((shoots.data ?? []) as any[]).map((s) => ({ kind: 'shoot' as const, title: 'Photo shoot', client: one<any>(s.client)?.company_name ?? null, at: null as string | null, day: s.due_date as string })),
  ].sort((a, b) => (a.at ?? `${a.day}T09:00:00+04:00`).localeCompare(b.at ?? `${b.day}T09:00:00+04:00`)).slice(0, 8)

  return {
    generated_at: now.toISOString(),
    today,
    culture_enabled: culture,
    show_revenue: settings.tv_show_revenue,
    prayer,
    leads: { today: leadsToday.count ?? 0, week: leadsWeek.count ?? 0, latest: lead },
    deliveries: {
      done_today: doneRows.length,
      by_type: Array.from(byType.entries()).map(([k, n]) => ({ label: DELIVERABLE_LABELS[k as keyof typeof DELIVERABLE_LABELS], count: n })).sort((a, b) => b.count - a.count),
      clients: Array.from(new Set(doneRows.map((t) => one<any>(t.client)?.company_name).filter(Boolean))).slice(0, 6) as string[],
      approvals: approvals.map((a) => {
        const src = a.thumbnail_url || (looksLikeImage(a.file_url) ? a.file_url : null)
        return { id: a.id as string, title: a.title as string, client: one<any>(a.client)?.company_name ?? null, platform: a.platform ?? null, thumb: src ? thumbs.get(src)?.url ?? null : null }
      }),
    },
    goals: goals.map((g) => ({
      id: g.id, scope: g.scope, label: g.label, team_name: g.team_name, team_color: g.team_color,
      unit: g.unit, actual: g.actual, target: g.target, progress: g.progress, pace: g.pace,
    })),
    working: Array.from(working.entries()).map(([id, since]) => ({
      name: (workingNames.get(id)?.name ?? 'Team member').split(/\s+/)[0], avatar_url: workingNames.get(id)?.avatar_url ?? null, since,
    })).sort((a, b) => a.name.localeCompare(b.name)),
    shoutouts: shoutouts.map((s) => ({ from: s.from.name.split(/\s+/)[0], to: s.to.name, to_avatar: s.to.avatar_url, note: s.note, tag: s.value_label, at: s.created_at })),
    stars,
    agenda,
    revenue: revenue === null ? null : { collected_month: revenue },
  }
}

export type TvPayload = Awaited<ReturnType<typeof tvPayload>>
