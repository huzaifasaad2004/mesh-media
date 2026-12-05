import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers } from '@/lib/notify'
import { dubaiStart, dubaiToday } from '@/lib/cockpit/dates'
import { profileNames } from '@/lib/cockpit/data'
import { awardBadges } from '@/lib/culture/badges'
import { getCultureSettings, VALUE_TAGS } from '@/lib/culture/settings'
import { CULTURE_STAFF_ROLES } from '@/lib/culture/stats'

/**
 * Shout-outs: a short thank-you from one teammate to another. It shows on
 * everyone's home feed and sends a quiet push (no email). Owner, admins and
 * managers can always give them; everyone else when peer shout-outs are on.
 * Light limits keep it meaningful: 5 a month for peers (30 for managers),
 * and one per person per day.
 */

export const MANAGER_ROLES = ['owner', 'admin', 'manager']
const MONTHLY_LIMIT = { peer: 5, manager: 30 }

export type Shoutout = {
  id: string
  from: { id: string; name: string; avatar_url: string | null }
  to: { id: string; name: string; avatar_url: string | null }
  note: string
  value_tag: string | null
  value_label: string | null
  created_at: string
  can_remove: boolean
}

export async function listShoutouts(db: SupabaseClient, opts: { since?: string; limit?: number; viewer?: { id: string; role: string } }) {
  let q = db.from('shoutouts').select('id, from_user, to_user, note, value_tag, created_at')
    .is('hidden_at', null).order('created_at', { ascending: false }).limit(opts.limit ?? 30)
  if (opts.since) q = q.gte('created_at', opts.since)
  const { data, error } = await q
  if (error) return [] as Shoutout[]
  const rows = data ?? []
  const names = await profileNames(db, rows.flatMap((r: any) => [r.from_user, r.to_user]))
  const who = (id: string) => ({ id, name: names.get(id)?.name ?? 'Team member', avatar_url: names.get(id)?.avatar_url ?? null })
  return rows.map((r: any): Shoutout => ({
    id: r.id, from: who(r.from_user), to: who(r.to_user), note: r.note,
    value_tag: r.value_tag ?? null, value_label: r.value_tag ? VALUE_TAGS[r.value_tag] ?? null : null,
    created_at: r.created_at,
    can_remove: !!opts.viewer && (opts.viewer.id === r.from_user || MANAGER_ROLES.includes(opts.viewer.role)),
  }))
}

export async function giveShoutout(db: SupabaseClient, sender: { id: string; role: string }, body: Record<string, unknown>):
  Promise<{ ok: true; id: string } | { ok: false; status: number; error: string }> {
  const settings = await getCultureSettings(db)
  if (!settings.enabled) return { ok: false, status: 403, error: 'Shout-outs are switched off' }
  const manager = MANAGER_ROLES.includes(sender.role)
  if (!manager && !settings.peer_shoutouts) return { ok: false, status: 403, error: 'Only managers can give shout-outs right now' }

  const toUser = typeof body.to_user === 'string' ? body.to_user : ''
  const note = typeof body.note === 'string' ? body.note.replace(/\s+/g, ' ').trim() : ''
  const tag = typeof body.value_tag === 'string' && body.value_tag in VALUE_TAGS ? body.value_tag : null
  if (!toUser) return { ok: false, status: 400, error: 'Choose who the shout-out is for' }
  if (toUser === sender.id) return { ok: false, status: 400, error: 'Shout-outs are for someone else' }
  if (!note) return { ok: false, status: 400, error: 'Add a short note' }
  if (note.length > 280) return { ok: false, status: 400, error: 'Keep it under 280 characters' }

  const { data: recipient } = await db.from('profiles').select('id, full_name, email, role, archived_at').eq('id', toUser).maybeSingle()
  if (!recipient || recipient.archived_at || !CULTURE_STAFF_ROLES.includes(recipient.role)) {
    return { ok: false, status: 400, error: 'That person isn’t on the team' }
  }

  const monthStart = dubaiStart(`${dubaiToday().slice(0, 7)}-01`)
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString()
  const [{ count: monthCount }, { count: pairCount }] = await Promise.all([
    db.from('shoutouts').select('id', { count: 'exact', head: true }).eq('from_user', sender.id).gte('created_at', monthStart),
    db.from('shoutouts').select('id', { count: 'exact', head: true }).eq('from_user', sender.id).eq('to_user', toUser).gte('created_at', dayAgo),
  ])
  const limit = manager ? MONTHLY_LIMIT.manager : MONTHLY_LIMIT.peer
  if ((monthCount ?? 0) >= limit) return { ok: false, status: 429, error: `You’ve given ${limit} shout-outs this month — more next month` }
  if ((pairCount ?? 0) > 0) return { ok: false, status: 429, error: 'You already gave them a shout-out today' }

  const { data: row, error } = await db.from('shoutouts')
    .insert({ from_user: sender.id, to_user: toUser, note, value_tag: tag }).select('id').single()
  if (error || !row) return { ok: false, status: 400, error: error?.message ?? 'Couldn’t save the shout-out' }

  // Milestones: first one given; five received.
  const [{ count: given }, { count: received }] = await Promise.all([
    db.from('shoutouts').select('id', { count: 'exact', head: true }).eq('from_user', sender.id).is('hidden_at', null),
    db.from('shoutouts').select('id', { count: 'exact', head: true }).eq('to_user', toUser).is('hidden_at', null),
  ])
  const awards: { user_id: string; key: 'generous' | 'shoutouts_5' }[] = []
  if ((given ?? 0) >= 1) awards.push({ user_id: sender.id, key: 'generous' })
  if ((received ?? 0) >= 5) awards.push({ user_id: toUser, key: 'shoutouts_5' })
  await awardBadges(db, awards).catch(() => [])

  // Everyone's home feed + a push: the recipient gets their own, warmer one.
  const names = await profileNames(db, [sender.id])
  const fromName = (names.get(sender.id)?.name ?? 'A teammate').split(/\s+/)[0]
  const toName = recipient.full_name || recipient.email || 'a teammate'
  const tagLabel = tag ? ` · ${VALUE_TAGS[tag]}` : ''
  await notifyUsers(db, {
    userIds: [toUser], title: `${fromName} gave you a shout-out${tagLabel}`, body: note,
    href: '/culture?tab=shoutouts', category: 'culture', email: false,
  }).catch(() => [])
  const { data: team } = await db.from('profiles').select('id').in('role', CULTURE_STAFF_ROLES).is('archived_at', null)
  const others = (team ?? []).map((p: any) => p.id as string).filter((id) => id !== sender.id && id !== toUser)
  if (others.length) {
    await notifyUsers(db, {
      userIds: others, title: `Shout-out for ${toName.split(/\s+/)[0]}${tagLabel}`, body: `${fromName}: “${note}”`,
      href: '/culture?tab=shoutouts', category: 'culture', email: false,
    }).catch(() => [])
  }
  return { ok: true, id: row.id }
}
