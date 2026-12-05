import type { SupabaseClient } from '@supabase/supabase-js'
import { addMonths, monthLabel } from '@/lib/clientPackages'

/**
 * A client's own PAID campaign results for one month (Meta Ads + Google
 * Ads), straight from the synced campaign reporting tables. Nothing is
 * estimated or invented: every number is a sum of synced rows, and the
 * response says when the data was last synced. Organic Instagram insights
 * are left out (no spend, and their "reach" isn't ad reach).
 *
 * `db` must be a service-role client; the caller must already be gated to
 * `clientId` (requirePortalClient / requireStaffForClient).
 */

const PAID = ['meta_ads', 'google_ads']
const PROVIDER_LABEL: Record<string, string> = { meta_ads: 'Meta (Instagram & Facebook)', google_ads: 'Google Ads' }

type Totals = { spend: number; leads: number; reach: number; impressions: number; clicks: number; conversions: number; cpl: number | null; ctr: number | null }

export type AdResults = {
  client_id: string
  month: string
  month_label: string
  is_current_month: boolean
  has_data: boolean
  currency: string
  /** Spend reported in other currencies — never mixed into the total. */
  other_currency_spend: { currency: string; spend: number }[]
  totals: Totals
  previous: { label: string; totals: Totals; partial: boolean } | null
  changes: Partial<Record<keyof Totals, number | null>>
  providers: { provider: string; label: string; spend: number; leads: number }[]
  campaigns: { name: string; provider: string; spend: number; leads: number; cpl: number | null; clicks: number; impressions: number }[]
  best_ad: { name: string; campaign: string; provider: string; results: number; clicks: number; spend: number; cost_per_result: number | null; thumbnail_url: string | null } | null
  last_synced_at: string | null
  connections: { provider: string; label: string; status: string; last_synced_at: string | null }[]
}

const n = (v: unknown) => Number(v ?? 0) || 0
const dateOf = (m: string, day = 1) => `${m}-${String(day).padStart(2, '0')}`
const lastDay = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo, 0)).getUTCDate()
}

function totalsOf(rows: any[], currency: string): Totals {
  const t = rows.reduce((a, r) => ({
    spend: a.spend + ((r.currency ?? 'AED') === currency ? n(r.spend) : 0),
    leads: a.leads + n(r.leads),
    reach: a.reach + n(r.reach),
    impressions: a.impressions + n(r.impressions),
    clicks: a.clicks + n(r.clicks),
    conversions: a.conversions + n(r.conversions),
  }), { spend: 0, leads: 0, reach: 0, impressions: 0, clicks: 0, conversions: 0 })
  return { ...t, cpl: t.leads > 0 ? t.spend / t.leads : null, ctr: t.impressions > 0 ? (t.clicks / t.impressions) * 100 : null }
}

/** First non-empty image URL a sync may have stored for an ad. */
function thumbnailOf(creative: any): string | null {
  if (!creative || typeof creative !== 'object') return null
  for (const k of ['thumbnail_url', 'thumbnailUrl', 'image_url', 'imageUrl', 'picture']) {
    const v = creative[k]
    if (typeof v === 'string' && /^https:\/\//i.test(v)) return v
  }
  return null
}

export async function getClientAdResults(db: SupabaseClient, clientId: string, month: string): Promise<AdResults> {
  const nowDay = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })
  const isCurrent = nowDay.slice(0, 7) === month
  const start = dateOf(month)
  const end = isCurrent ? nowDay : dateOf(month, lastDay(month))

  // Month-over-month: a month still in progress is compared with the SAME
  // days of the previous month, never a partial month vs a full one.
  const prevMonth = addMonths(month, -1)
  const prevEndDay = isCurrent ? Math.min(Number(nowDay.slice(8, 10)), lastDay(prevMonth)) : lastDay(prevMonth)
  const prevStart = dateOf(prevMonth)
  const prevEnd = dateOf(prevMonth, prevEndDay)

  const cols = 'provider, external_campaign_id, campaign_name, metric_date, currency, impressions, reach, clicks, leads, conversions, spend, synced_at'
  const [cur, prev, ads, conns] = await Promise.all([
    db.from('campaign_metrics_daily').select(cols).eq('client_id', clientId).in('provider', PAID).gte('metric_date', start).lte('metric_date', end).limit(20000),
    db.from('campaign_metrics_daily').select(cols).eq('client_id', clientId).in('provider', PAID).gte('metric_date', prevStart).lte('metric_date', prevEnd).limit(20000),
    db.from('campaign_ad_metrics_daily').select('provider, external_ad_id, ad_name, campaign_name, currency, clicks, conversions, spend, creative')
      .eq('client_id', clientId).in('provider', PAID).gte('metric_date', start).lte('metric_date', end).limit(20000),
    db.from('campaign_connections').select('provider, status, last_synced_at').eq('client_id', clientId).in('provider', PAID),
  ])
  if (cur.error) throw new Error(cur.error.message)
  const rows = cur.data ?? []
  const prevRows = prev.error ? [] : prev.data ?? []

  // Main currency = the one with the most spend (AED for almost everyone).
  const spendByCurrency = new Map<string, number>()
  for (const r of rows as any[]) spendByCurrency.set(r.currency ?? 'AED', (spendByCurrency.get(r.currency ?? 'AED') ?? 0) + n(r.spend))
  const currency = Array.from(spendByCurrency.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'AED'
  const other = Array.from(spendByCurrency.entries()).filter(([c, s]) => c !== currency && s > 0).map(([c, s]) => ({ currency: c, spend: s }))

  const totals = totalsOf(rows, currency)
  const prevTotals = totalsOf(prevRows, currency)
  const hasPrev = prevRows.length > 0
  const change = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : ((a - b) / b) * 100)
  const changes: AdResults['changes'] = hasPrev
    ? Object.fromEntries((Object.keys(totals) as (keyof Totals)[]).map((k) => [k, change(totals[k], prevTotals[k])]))
    : {}

  const group = <K extends string>(keyOf: (r: any) => K) => {
    const m = new Map<K, any[]>()
    for (const r of rows as any[]) m.set(keyOf(r), [...(m.get(keyOf(r)) ?? []), r])
    return m
  }
  const providers = Array.from(group((r) => r.provider as string).entries()).map(([provider, rs]) => {
    const t = totalsOf(rs, currency)
    return { provider, label: PROVIDER_LABEL[provider] ?? provider, spend: t.spend, leads: t.leads }
  }).sort((a, b) => b.spend - a.spend)
  const campaigns = Array.from(group((r) => `${r.provider}:${r.external_campaign_id}` as string).values()).map((rs) => {
    const t = totalsOf(rs, currency)
    return { name: rs[rs.length - 1].campaign_name as string, provider: rs[0].provider as string, spend: t.spend, leads: t.leads, cpl: t.cpl, clicks: t.clicks, impressions: t.impressions }
  }).sort((a, b) => b.spend - a.spend).slice(0, 8)

  // Best ad: most results (leads or purchases, as the ad platform reports
  // them), then cheapest per result, then most clicks. Needs ≥1 result or
  // ≥1 click — otherwise there's no honest "best".
  const byAd = new Map<string, any>()
  for (const r of (ads.error ? [] : ads.data ?? []) as any[]) {
    const key = `${r.provider}:${r.external_ad_id}`
    const a = byAd.get(key) ?? { name: r.ad_name || 'Untitled ad', campaign: r.campaign_name, provider: r.provider, results: 0, clicks: 0, spend: 0, thumbnail_url: null }
    a.results += n(r.conversions); a.clicks += n(r.clicks)
    if ((r.currency ?? 'AED') === currency) a.spend += n(r.spend)
    a.thumbnail_url = a.thumbnail_url ?? thumbnailOf(r.creative)
    byAd.set(key, a)
  }
  const ranked = Array.from(byAd.values()).filter((a) => a.results > 0 || a.clicks > 0).sort((a, b) =>
    b.results - a.results
    || (a.results && b.results ? a.spend / a.results - b.spend / b.results : 0)
    || b.clicks - a.clicks)
  const best = ranked[0] ? { ...ranked[0], cost_per_result: ranked[0].results > 0 ? ranked[0].spend / ranked[0].results : null } : null

  const connections = (conns.error ? [] : conns.data ?? []).map((c: any) => ({
    provider: c.provider, label: PROVIDER_LABEL[c.provider] ?? c.provider, status: c.status, last_synced_at: c.last_synced_at,
  }))
  const syncTimes = [
    ...connections.map((c) => c.last_synced_at),
    ...(rows as any[]).map((r) => r.synced_at),
  ].filter(Boolean) as string[]
  const lastSynced = syncTimes.sort()[syncTimes.length - 1] ?? null

  const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return {
    client_id: clientId,
    month,
    month_label: monthLabel(month),
    is_current_month: isCurrent,
    has_data: rows.length > 0,
    currency,
    other_currency_spend: other,
    totals,
    previous: hasPrev ? { label: isCurrent ? `${short(prevStart)}–${short(prevEnd)}` : monthLabel(prevMonth), totals: prevTotals, partial: isCurrent } : null,
    changes,
    providers,
    campaigns,
    best_ad: best,
    last_synced_at: lastSynced,
    connections,
  }
}
