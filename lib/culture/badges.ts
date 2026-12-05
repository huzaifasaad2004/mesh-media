import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers } from '@/lib/notify'
import { chunks, fetchAll } from '@/lib/cockpit/data'
import type { PersonStats } from '@/lib/culture/stats'

/**
 * Milestone badges — each earned once, kept forever, celebrated with a
 * quiet push to the person who earned it (never announced to others).
 * `icon` is a lucide name on the website; the phone app maps it to its own.
 */
export const BADGES = [
  { key: 'streak_5', label: 'On a roll', description: '5 working days in a row with everything due done on time.', icon: 'flame' },
  { key: 'streak_10', label: 'Unstoppable', description: 'A 10-day on-time streak.', icon: 'flame' },
  { key: 'streak_20', label: 'Clockwork', description: 'A 20-day on-time streak.', icon: 'timer' },
  { key: 'perfect_month', label: 'Right on time', description: 'A whole month with every task on time (10 or more).', icon: 'check' },
  { key: 'first_time_10', label: 'First-time right', description: '10 pieces of content approved by the client first time.', icon: 'sparkles' },
  { key: 'lightning', label: 'Lightning', description: 'Contacted a new lead within 5 minutes.', icon: 'zap' },
  { key: 'hours_100', label: 'Centurion', description: '100 hours tracked in one month.', icon: 'clock' },
  { key: 'shoutouts_5', label: 'Team favourite', description: 'Received 5 shout-outs from the team.', icon: 'heart' },
  { key: 'generous', label: 'Generous spirit', description: 'Gave your first shout-out.', icon: 'gift' },
  { key: 'podium', label: 'On the podium', description: 'Finished a month in the top 3.', icon: 'trophy' },
] as const

export type BadgeKey = typeof BADGES[number]['key']
export const badgeByKey = (key: string) => BADGES.find((b) => b.key === key)

export type Award = { user_id: string; key: BadgeKey; detail?: string | null }

/** Badges this month's numbers have earned (monthComplete: the month is over). */
export function badgesFromStats(p: PersonStats, opts: { monthComplete: boolean }): Award[] {
  const out: Award[] = []
  const add = (key: BadgeKey, detail?: string) => out.push({ user_id: p.user_id, key, detail: detail ?? null })
  if (p.streak >= 5) add('streak_5')
  if (p.streak >= 10) add('streak_10')
  if (p.streak >= 20) add('streak_20')
  if (opts.monthComplete && p.tasks_counted >= 10 && p.tasks_on_time === p.tasks_counted) add('perfect_month')
  if (p.fastest_lead_min !== null && p.fastest_lead_min <= 5) add('lightning')
  if (p.hours >= 100) add('hours_100')
  return out
}

/** Lifetime "first-time right" counts: client-approved content with no
 *  change requests pinned on it, per person who submitted it. */
export async function lifetimeFirstTime(db: SupabaseClient): Promise<Map<string, number>> {
  const approved = await fetchAll<any>((a, b) => db.from('content_items').select('id, created_by')
    .eq('status', 'client_approved').not('created_by', 'is', null).range(a, b)).catch(() => [] as any[])
  const pinned = new Set<string>()
  for (const chunk of chunks(approved.map((c) => c.id))) {
    const { data } = await db.from('content_item_comments').select('content_item_id')
      .in('content_item_id', chunk).eq('author_kind', 'client').is('parent_id', null)
    for (const r of data ?? []) pinned.add(r.content_item_id)
  }
  const out = new Map<string, number>()
  for (const c of approved) if (!pinned.has(c.id)) out.set(c.created_by, (out.get(c.created_by) ?? 0) + 1)
  return out
}

/** Saves new badges (already-earned ones are ignored) and tells each person
 *  about theirs. Returns what was newly earned. */
export async function awardBadges(db: SupabaseClient, awards: Award[], opts: { notify?: boolean } = {}) {
  const unique = Array.from(new Map(awards.map((a) => [`${a.user_id}|${a.key}`, a])).values())
  if (!unique.length) return [] as Award[]
  const { data, error } = await db.from('culture_badges')
    .upsert(unique.map((a) => ({ user_id: a.user_id, badge_key: a.key, detail: a.detail ?? null })), { onConflict: 'user_id,badge_key', ignoreDuplicates: true })
    .select('user_id, badge_key')
  if (error) return []
  const fresh = (data ?? []).map((r: any) => unique.find((a) => a.user_id === r.user_id && a.key === r.badge_key)!).filter(Boolean)
  if (opts.notify !== false) {
    for (const a of fresh) {
      const b = badgeByKey(a.key)
      if (!b) continue
      await notifyUsers(db, {
        userIds: [a.user_id], title: `New badge: ${b.label}`, body: a.detail || b.description,
        href: '/culture', category: 'culture', email: false,
      }).catch(() => [])
    }
  }
  return fresh
}
