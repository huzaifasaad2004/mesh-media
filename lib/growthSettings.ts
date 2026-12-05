import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Agency-wide knobs for the money & growth features (one row,
 * supabase/migrations/20261207120000_money_growth.sql). Every reader falls
 * back to these defaults, so nothing breaks before the migration is applied.
 */
export type GrowthSettings = {
  target_margin: number
  referral_reward_type: 'flat' | 'percent'
  referral_reward_value: number
  referral_reward_cap: number | null
  health_alert_threshold: number
  onboarding_auto: boolean
  onboarding_auto_since: string | null
  kickoff_minutes: number
}

export const DEFAULT_GROWTH_SETTINGS: GrowthSettings = {
  target_margin: 40,
  referral_reward_type: 'flat',
  referral_reward_value: 500,
  referral_reward_cap: null,
  health_alert_threshold: 50,
  onboarding_auto: true,
  onboarding_auto_since: null,
  kickoff_minutes: 45,
}

const n = (v: unknown, d: number) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v))

export async function getGrowthSettings(db: SupabaseClient): Promise<GrowthSettings> {
  const { data, error } = await db.from('growth_settings').select('*').eq('id', 1).maybeSingle()
  if (error || !data) return { ...DEFAULT_GROWTH_SETTINGS }
  return {
    target_margin: n(data.target_margin, 40),
    referral_reward_type: data.referral_reward_type === 'percent' ? 'percent' : 'flat',
    referral_reward_value: n(data.referral_reward_value, 500),
    referral_reward_cap: data.referral_reward_cap === null ? null : n(data.referral_reward_cap, 0),
    health_alert_threshold: Math.round(n(data.health_alert_threshold, 50)),
    onboarding_auto: data.onboarding_auto !== false,
    onboarding_auto_since: data.onboarding_auto_since ?? null,
    kickoff_minutes: Math.round(n(data.kickoff_minutes, 45)),
  }
}

/** Validate a settings PATCH body → only the keys present, or an error. */
export function cleanGrowthSettings(b: Record<string, unknown>): { row: Record<string, unknown> } | { error: string } {
  const row: Record<string, unknown> = {}
  if ('target_margin' in b) {
    const v = Number(b.target_margin)
    if (!Number.isFinite(v) || v < 0 || v > 90) return { error: 'Target margin must be between 0% and 90%.' }
    row.target_margin = Math.round(v * 100) / 100
  }
  if ('referral_reward_type' in b) {
    if (b.referral_reward_type !== 'flat' && b.referral_reward_type !== 'percent') return { error: 'Reward is either a fixed amount or a percentage.' }
    row.referral_reward_type = b.referral_reward_type
  }
  if ('referral_reward_value' in b) {
    const v = Number(b.referral_reward_value)
    if (!Number.isFinite(v) || v < 0 || v > 1_000_000) return { error: 'Enter a valid reward.' }
    row.referral_reward_value = Math.round(v * 100) / 100
  }
  if ('referral_reward_cap' in b) {
    if (b.referral_reward_cap === null || b.referral_reward_cap === '') row.referral_reward_cap = null
    else {
      const v = Number(b.referral_reward_cap)
      if (!Number.isFinite(v) || v < 0) return { error: 'Enter a valid cap (or leave it empty).' }
      row.referral_reward_cap = Math.round(v * 100) / 100
    }
  }
  if ('health_alert_threshold' in b) {
    const v = Math.round(Number(b.health_alert_threshold))
    if (!Number.isFinite(v) || v < 0 || v > 100) return { error: 'Alert threshold must be 0–100.' }
    row.health_alert_threshold = v
  }
  if ('onboarding_auto' in b) {
    if (typeof b.onboarding_auto !== 'boolean') return { error: 'Auto-onboarding is on or off.' }
    row.onboarding_auto = b.onboarding_auto
  }
  if ('kickoff_minutes' in b) {
    const v = Math.round(Number(b.kickoff_minutes))
    if (!Number.isFinite(v) || v < 15 || v > 180) return { error: 'Kickoff length must be 15–180 minutes.' }
    row.kickoff_minutes = v
  }
  if ('percent' === row.referral_reward_type && 'referral_reward_value' in row && Number(row.referral_reward_value) > 100) {
    return { error: 'A percentage reward can’t be more than 100%.' }
  }
  return { row }
}

/** "AED 500" or "10% of their first invoice (up to AED 1,000)". */
export function describeReward(s: Pick<GrowthSettings, 'referral_reward_type' | 'referral_reward_value' | 'referral_reward_cap'>) {
  const aed = (v: number) => `AED ${v.toLocaleString('en-AE', { maximumFractionDigits: 2 })}`
  if (s.referral_reward_type === 'percent') {
    return `${s.referral_reward_value}% of their first invoice${s.referral_reward_cap ? ` (up to ${aed(s.referral_reward_cap)})` : ''}`
  }
  return aed(s.referral_reward_value)
}
