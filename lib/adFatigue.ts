import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers, staffIds } from '@/lib/notify'

/**
 * Ad fatigue — after the daily ads sync, find ads (and ad sets) that are
 * tiring so someone refreshes the creative before money is wasted:
 *
 *  cpl_rising      3-day cost per lead rose 3 days in a row AND is ≥ 30 %
 *                  above the ad's own 14-day median daily cost per lead.
 *  frequency_high  People see it too often: ≥ 2.0 impressions per person per
 *                  day over the last 3 days (daily rows → average daily frequency).
 *  ctr_falling     CTR over the last 3 days ≤ 75 % of the 7 days before.
 *
 * Warn when cpl_rising, or frequency_high together with ctr_falling. Only ads
 * that spent yesterday (= still running) are checked; today is ignored (still
 * filling in). Each warning is stored once per ad per day in ad_fatigue_alerts
 * (the Ads page chip + Aether read it) and owner/admins/managers get one push
 * per ad — not again for the same ad within 3 days.
 */

const RISE_PCT = 30
const FREQ_HIGH = 2.0
const CTR_DROP = 0.75
const MIN_SPEND_3D = 30      // in the account's currency
const MIN_IMPRESSIONS_3D = 1000
const MIN_LEADS_14D = 3
const NOTIFY_CAP = 6

type Day = { spend: number; leads: number; impressions: number; reach: number; clicks: number }
type Series = {
  level: 'ad' | 'adset'; ad_account_id: string; object_id: string; object_name: string | null
  campaign_name: string | null; adset_name: string | null; currency: string; days: Map<string, Day>
}

/** Dubai day (same as lib/adsHub todayDubai — kept local to avoid an import cycle). */
const todayDubai = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)
const r2 = (n: number) => Math.round(n * 100) / 100
const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
const sumDays = (s: Series, from: string, to: string) => {
  const t: Day = { spend: 0, leads: 0, impressions: 0, reach: 0, clicks: 0 }
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const x = s.days.get(d)
    if (!x) continue
    t.spend += x.spend; t.leads += x.leads; t.impressions += x.impressions; t.reach += x.reach; t.clicks += x.clicks
  }
  return t
}

export type FatigueFinding = {
  level: 'ad' | 'adset'; ad_account_id: string; object_id: string; object_name: string | null
  campaign_name: string | null; adset_name: string | null; reasons: string[]; metrics: Record<string, number | string | null>; summary: string
}

/** Pure check over one series (exported for testing / reuse). */
export function checkSeries(s: Series, yesterday: string): FatigueFinding | null {
  const last = s.days.get(yesterday)
  if (!last || last.spend <= 0) return null // not running any more

  // Rolling 3-day CPL for each of the last 3 days (smooths 0-lead days).
  const cpl3 = (end: string) => {
    const t = sumDays(s, addDays(end, -2), end)
    return t.spend > 0 ? t.spend / Math.max(1, t.leads) : null
  }
  const c0 = cpl3(addDays(yesterday, -2)), c1 = cpl3(addDays(yesterday, -1)), c2 = cpl3(yesterday)
  const recent = sumDays(s, addDays(yesterday, -2), yesterday)
  const prior7 = sumDays(s, addDays(yesterday, -9), addDays(yesterday, -3))
  const baseline: number[] = []
  let leads14 = 0
  for (let d = addDays(yesterday, -16); d <= addDays(yesterday, -3); d = addDays(d, 1)) {
    const x = s.days.get(d)
    if (x && x.leads > 0) { baseline.push(x.spend / x.leads); leads14 += x.leads }
  }
  const med = median(baseline)

  const reasons: string[] = []
  const rise = c2 !== null && med ? ((c2 - med) / med) * 100 : null
  if (c0 !== null && c1 !== null && c2 !== null && c0 < c1 && c1 < c2
    && recent.spend >= MIN_SPEND_3D && leads14 >= MIN_LEADS_14D && rise !== null && rise >= RISE_PCT) reasons.push('cpl_rising')

  const freq = recent.reach > 0 ? recent.impressions / recent.reach : null
  if (freq !== null && freq >= FREQ_HIGH && recent.impressions >= MIN_IMPRESSIONS_3D) reasons.push('frequency_high')

  const ctrNow = recent.impressions ? (recent.clicks / recent.impressions) * 100 : null
  const ctrBefore = prior7.impressions ? (prior7.clicks / prior7.impressions) * 100 : null
  if (ctrNow !== null && ctrBefore && recent.impressions >= MIN_IMPRESSIONS_3D && ctrNow <= ctrBefore * CTR_DROP) reasons.push('ctr_falling')

  const warn = reasons.includes('cpl_rising') || (reasons.includes('frequency_high') && reasons.includes('ctr_falling'))
  if (!warn) return null

  const cur = s.currency || 'AED'
  const bits: string[] = []
  if (reasons.includes('cpl_rising') && c2 !== null && med) bits.push(`cost per lead ${cur} ${r2(c2)} vs ${cur} ${r2(med)} usual (+${Math.round(rise!)}%), rising 3 days in a row`)
  if (reasons.includes('frequency_high') && freq !== null) bits.push(`seen ${freq.toFixed(1)}× per person per day`)
  if (reasons.includes('ctr_falling') && ctrNow !== null && ctrBefore) bits.push(`CTR ${ctrNow.toFixed(2)}% vs ${ctrBefore.toFixed(2)}% the week before`)
  return {
    level: s.level, ad_account_id: s.ad_account_id, object_id: s.object_id, object_name: s.object_name,
    campaign_name: s.campaign_name, adset_name: s.adset_name, reasons,
    metrics: {
      currency: cur, cpl_3d: c2 === null ? null : r2(c2), cpl_3d_prev: c1 === null ? null : r2(c1), cpl_3d_prev2: c0 === null ? null : r2(c0),
      cpl_median_14d: med === null ? null : r2(med), cpl_rise_pct: rise === null ? null : Math.round(rise),
      frequency_3d: freq === null ? null : r2(freq), ctr_3d: ctrNow === null ? null : r2(ctrNow), ctr_prior_7d: ctrBefore === null ? null : r2(ctrBefore),
      spend_3d: r2(recent.spend), leads_3d: recent.leads, impressions_3d: recent.impressions,
    },
    summary: bits.join('; '),
  }
}

/** Runs the check for every connected account and records / notifies new warnings. */
export async function detectAdFatigue(db: SupabaseClient, opts: { notify?: boolean } = {}) {
  const today = todayDubai()
  const yesterday = addDays(today, -1)
  const from = addDays(yesterday, -16)
  const rows: any[] = []
  for (let page = 0; page < 30; page++) {
    const { data, error } = await db.from('ad_insights_daily')
      .select('ad_account_id, date, campaign_name, adset_id, adset_name, ad_id, ad_name, currency, spend, impressions, reach, clicks, leads')
      .gte('date', from).lte('date', yesterday).order('date').range(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }

  const series = new Map<string, Series>()
  const add = (key: string, init: () => Series, r: any) => {
    if (!series.has(key)) series.set(key, init())
    const s = series.get(key)!
    const d = s.days.get(r.date) ?? { spend: 0, leads: 0, impressions: 0, reach: 0, clicks: 0 }
    d.spend += Number(r.spend) || 0; d.leads += Number(r.leads) || 0; d.impressions += Number(r.impressions) || 0
    d.reach += Number(r.reach) || 0; d.clicks += Number(r.clicks) || 0
    s.days.set(r.date, d)
  }
  for (const r of rows) {
    add(`ad:${r.ad_account_id}:${r.ad_id}`, () => ({
      level: 'ad', ad_account_id: r.ad_account_id, object_id: String(r.ad_id), object_name: r.ad_name ?? null,
      campaign_name: r.campaign_name ?? null, adset_name: r.adset_name ?? null, currency: r.currency ?? 'AED', days: new Map(),
    }), r)
    if (r.adset_id) add(`adset:${r.ad_account_id}:${r.adset_id}`, () => ({
      level: 'adset', ad_account_id: r.ad_account_id, object_id: String(r.adset_id), object_name: r.adset_name ?? null,
      campaign_name: r.campaign_name ?? null, adset_name: r.adset_name ?? null, currency: r.currency ?? 'AED', days: new Map(),
    }), r)
  }

  const findings = Array.from(series.values()).map((s) => checkSeries(s, yesterday)).filter((f): f is FatigueFinding => !!f)
  if (!findings.length) return { checked: series.size, warnings: 0, notified: 0 }

  const { data: inserted, error } = await db.from('ad_fatigue_alerts')
    .upsert(findings.map((f) => ({ ...f, detected_on: today })), { onConflict: 'ad_account_id,level,object_id,detected_on', ignoreDuplicates: true })
    .select('id, level, ad_account_id, object_id, object_name, campaign_name, adset_name, summary, metrics')
  if (error) throw new Error(error.message)

  let notified = 0
  if (opts.notify !== false && inserted?.length) {
    // Not the same ad again within 3 days; an ad set only if none of its ads warned.
    const { data: recentlyNotified } = await db.from('ad_fatigue_alerts').select('level, object_id')
      .gte('detected_on', addDays(today, -3)).lt('detected_on', today).not('notified_at', 'is', null)
    const seen = new Set((recentlyNotified ?? []).map((r) => `${r.level}:${r.object_id}`))
    const adsetsWithAds = new Set(findings.filter((f) => f.level === 'ad').map((f) => `${f.ad_account_id}:${f.adset_name}`))
    const toSend = inserted.filter((a) => !seen.has(`${a.level}:${a.object_id}`)
      && (a.level === 'ad' || !adsetsWithAds.has(`${a.ad_account_id}:${a.adset_name}`)))
    if (toSend.length) {
      const people = await staffIds(db, ['owner', 'admin', 'manager'])
      for (const a of toSend.slice(0, NOTIFY_CAP)) {
        const what = a.level === 'ad' ? a.object_name ?? 'an ad' : `ad set ${a.object_name ?? ''}`.trim()
        await notifyUsers(db, {
          userIds: people, title: `Refresh the creative for ${what}`,
          body: [a.campaign_name, a.summary].filter(Boolean).join(' · '),
          href: '/ads', category: 'critical_alert', email: false,
        }).catch(() => {})
      }
      if (toSend.length > NOTIFY_CAP) {
        await notifyUsers(db, {
          userIds: people, title: `${toSend.length - NOTIFY_CAP} more ads are tiring`,
          body: 'Open Ads to see which creatives need refreshing.', href: '/ads', category: 'critical_alert', email: false,
        }).catch(() => {})
      }
      await db.from('ad_fatigue_alerts').update({ notified_at: new Date().toISOString() }).in('id', toSend.map((a) => a.id))
      notified = toSend.length
    }
  }
  return { checked: series.size, warnings: findings.length, notified }
}

/** Open warnings from the last 3 days, newest first (Ads page + Aether). */
export async function recentFatigue(db: SupabaseClient, accountIds?: string[]) {
  let q = db.from('ad_fatigue_alerts')
    .select('id, ad_account_id, level, object_id, object_name, campaign_name, adset_name, detected_on, reasons, metrics, summary')
    .eq('status', 'open').gte('detected_on', addDays(todayDubai(), -2)).order('detected_on', { ascending: false })
  if (accountIds) q = q.in('ad_account_id', accountIds.length ? accountIds : ['00000000-0000-0000-0000-000000000000'])
  const { data, error } = await q
  if (error) return [] // table not there yet (before the sales-speed migration)
  // Newest per object only.
  const seen = new Set<string>()
  return (data ?? []).filter((a) => {
    const k = `${a.level}:${a.object_id}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
