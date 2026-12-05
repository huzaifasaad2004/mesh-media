import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Culture switches (supabase/migrations/20261207130000_culture_reels.sql).
 * The owner can switch the whole thing off; until the migration is applied
 * everything reads as "on, defaults" so nothing breaks.
 */
export type CultureSettings = {
  enabled: boolean
  leaderboard_enabled: boolean
  peer_shoutouts: boolean
  tv_show_revenue: boolean
}

export const DEFAULT_CULTURE: CultureSettings = {
  enabled: true, leaderboard_enabled: true, peer_shoutouts: true, tv_show_revenue: false,
}

export async function getCultureSettings(db: SupabaseClient): Promise<CultureSettings> {
  const { data, error } = await db.from('culture_settings')
    .select('enabled, leaderboard_enabled, peer_shoutouts, tv_show_revenue').eq('id', 1).maybeSingle()
  if (error || !data) return DEFAULT_CULTURE
  return {
    enabled: data.enabled !== false,
    leaderboard_enabled: data.leaderboard_enabled !== false,
    peer_shoutouts: data.peer_shoutouts !== false,
    tv_show_revenue: data.tv_show_revenue === true,
  }
}

/** People who left the leaderboard (they still see their own numbers). */
export async function optedOutIds(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from('culture_prefs').select('user_id').eq('leaderboard_opt_out', true)
  if (error) return new Set()
  return new Set((data ?? []).map((r: any) => r.user_id as string))
}

export const VALUE_TAGS: Record<string, string> = {
  above_beyond: 'Above & beyond',
  team_player: 'Team player',
  client_hero: 'Client hero',
  creative_spark: 'Creative spark',
  fast_mover: 'Fast mover',
  detail: 'Eye for detail',
}
