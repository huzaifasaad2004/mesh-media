import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/crypto'
import { graph } from '@/lib/leadCapture'
import { money, monthLabel, rateToAED, round2 } from '@/lib/fx'
import { recentFatigue } from '@/lib/adFatigue'

/**
 * Ads hub — Mesh Media's OWN Meta (Facebook / Instagram) ad accounts.
 * (Client ad accounts are separate: lib/campaignReporting.ts.)
 *
 *  Connect:  /ads → "Connect ad account" → Meta login (same Meta app and
 *            callback as CRM lead capture) → pick the ad account(s).
 *  Sync:     daily cron + "Sync now" pull ad-level daily numbers and the ads'
 *            creatives into ad_insights_daily / ad_creatives, so the page
 *            never waits on Meta.
 *  Expense:  each account's spend is recorded as ONE expense per month
 *            (`meta_ads:<act id>:<YYYY-MM>`, category "ads"), converted to
 *            AED, re-upserted daily while the month is running.
 */

export type AdAccountRow = {
  id: string; provider: 'meta'; external_id: string; name: string; currency: string
  timezone_name: string | null; business_name: string | null; access_token_encrypted: string | null
  token_expires_at: string | null; status: string; auto_expense: boolean; expense_from: string
  last_synced_at: string | null; last_error: string | null; created_at: string
}

export const ADS_SOURCE = 'meta_ads'
export const ADS_CATEGORY = 'ads'
/** First connection pulls this much history; the daily sync re-reads the last week
 *  (Meta keeps adjusting recent numbers for late conversions). */
export const INITIAL_DAYS = 90
export const DAILY_DAYS = 7

const num = (v: unknown) => Number(v ?? 0) || 0
const day = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (iso: string, n: number) => day(new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000))

/** Lead count from Meta's `actions`: prefer the all-in "lead" figure. */
function leadsFrom(actions: any[] | undefined) {
  const find = (t: string) => actions?.find((a) => a.action_type === t)
  const hit = find('lead') ?? find('onsite_conversion.lead_grouped') ?? find('offsite_conversion.fb_pixel_lead')
  return Math.round(num(hit?.value))
}

/** Follows Meta's `paging.next` links (bounded). */
async function allPages(first: any, max = 30): Promise<any[]> {
  const out: any[] = [...(first?.data ?? [])]
  let next: string | null = first?.paging?.next ?? null
  for (let i = 0; next && i < max; i++) {
    const res = await fetch(next)
    const json: any = await res.json().catch(() => ({}))
    if (!res.ok || json.error) throw new Error(json.error?.message ?? `Meta request failed (${res.status})`)
    out.push(...(json.data ?? []))
    next = json.paging?.next ?? null
  }
  return out
}

/* ───────────────────────── connect ───────────────────────── */

export type MetaAdAccount = { id: string; account_id: string; name: string; currency: string; timezone_name?: string; account_status?: number; business?: { name?: string } }

/** Ad accounts the signed-in Facebook user can read. */
export async function listMetaAdAccounts(userToken: string): Promise<MetaAdAccount[]> {
  const first = await graph('me/adaccounts', {
    fields: 'id,account_id,name,currency,timezone_name,account_status,business{name}', limit: '100', access_token: userToken,
  })
  return allPages(first, 10)
}

/** When the long-lived user token runs out (usually ~60 days). */
export async function tokenExpiry(userToken: string): Promise<string | null> {
  if (!process.env.META_APP_ID || !process.env.META_APP_SECRET) return null
  const info = await graph<{ data?: { expires_at?: number; data_access_expires_at?: number } }>('debug_token', {
    input_token: userToken, access_token: `${process.env.META_APP_ID}|${process.env.META_APP_SECRET}`,
  }).catch(() => null)
  const at = info?.data?.expires_at
  return at ? new Date(at * 1000).toISOString() : null
}

/* ───────────────────────── sync ───────────────────────── */

async function fetchInsights(account: AdAccountRow, token: string, since: string, until: string) {
  const rows: any[] = []
  // ≤ 30-day windows keep Meta from timing out on ad-level daily breakdowns.
  for (let start = since; start <= until; start = addDays(start, 30)) {
    const end = addDays(start, 29) < until ? addDays(start, 29) : until
    const first = await graph(`${account.external_id}/insights`, {
      level: 'ad', time_increment: '1', limit: '500', access_token: token,
      time_range: JSON.stringify({ since: start, until: end }),
      fields: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,spend,impressions,reach,clicks,inline_link_clicks,actions,account_currency',
    })
    rows.push(...await allPages(first))
  }
  return rows.map((r) => ({
    ad_account_id: account.id, date: r.date_start,
    campaign_id: r.campaign_id ?? null, campaign_name: r.campaign_name ?? null,
    adset_id: r.adset_id ?? null, adset_name: r.adset_name ?? null,
    ad_id: String(r.ad_id), ad_name: r.ad_name ?? null,
    currency: r.account_currency || account.currency || 'AED',
    spend: round2(num(r.spend)), impressions: Math.round(num(r.impressions)), reach: Math.round(num(r.reach)),
    clicks: Math.round(num(r.clicks)), link_clicks: Math.round(num(r.inline_link_clicks)), leads: leadsFrom(r.actions),
    synced_at: new Date().toISOString(),
  }))
}

/** The ads' creative: picture/video, headline, text, button, post link. */
async function fetchCreatives(account: AdAccountRow, token: string, adIds: Set<string>) {
  const params: Record<string, string> = {
    limit: '100', access_token: token,
    fields: 'id,name,effective_status,campaign_id,campaign{name},adset_id,adset{name},creative{id,title,body,image_url,thumbnail_url,video_id,call_to_action_type,object_story_spec,asset_feed_spec,instagram_permalink_url,effective_object_story_id,link_url}',
  }
  // Bigger thumbnails if Meta accepts the size hint; plain request otherwise.
  const first = await graph(`${account.external_id}/ads`, { ...params, thumbnail_width: '720', thumbnail_height: '720' })
    .catch(() => graph(`${account.external_id}/ads`, params))
  const ads = await allPages(first, 15)
  const out: any[] = []
  for (const ad of ads) {
    // Keep ads that ran in the synced window, plus anything live right now.
    if (!adIds.has(String(ad.id)) && ad.effective_status !== 'ACTIVE') continue
    const c = ad.creative ?? {}
    const oss = c.object_story_spec ?? {}
    const link = oss.link_data ?? {}
    const video = oss.video_data ?? {}
    const feed = c.asset_feed_spec ?? {}
    const child = link.child_attachments?.[0] ?? {}
    const videoId = c.video_id ?? video.video_id ?? feed.videos?.[0]?.video_id ?? null
    let videoUrl: string | null = null
    let videoPicture: string | null = null
    if (videoId) {
      const v = await graph<{ source?: string; picture?: string }>(String(videoId), { fields: 'source,picture', access_token: token }).catch(() => null)
      videoUrl = v?.source ?? null
      videoPicture = v?.picture ?? null
    }
    const story = c.effective_object_story_id ? String(c.effective_object_story_id).split('_') : null
    out.push({
      ad_account_id: account.id, ad_id: String(ad.id), ad_name: ad.name ?? null, status: ad.effective_status ?? null,
      campaign_id: ad.campaign_id ?? null, campaign_name: ad.campaign?.name ?? null,
      adset_id: ad.adset_id ?? null, adset_name: ad.adset?.name ?? null, creative_id: c.id ?? null,
      title: c.title ?? link.name ?? video.title ?? child.name ?? feed.titles?.[0]?.text ?? null,
      body: c.body ?? link.message ?? video.message ?? feed.bodies?.[0]?.text ?? null,
      call_to_action: c.call_to_action_type ?? link.call_to_action?.type ?? video.call_to_action?.type ?? null,
      image_url: c.image_url ?? link.picture ?? child.picture ?? video.image_url ?? feed.images?.[0]?.url ?? videoPicture ?? null,
      thumbnail_url: c.thumbnail_url ?? videoPicture ?? null,
      video_id: videoId ? String(videoId) : null, video_url: videoUrl,
      link_url: c.link_url ?? link.link ?? video.call_to_action?.value?.link ?? null,
      permalink_url: c.instagram_permalink_url ?? (story?.length === 2 ? `https://www.facebook.com/${story[0]}/posts/${story[1]}` : null),
      updated_at: new Date().toISOString(),
    })
  }
  return out
}

/**
 * Pulls numbers (last `days` days) and creatives for one account into the
 * cache, then refreshes its monthly ad-spend expenses.
 */
export async function syncAdAccount(db: SupabaseClient, account: AdAccountRow, days = DAILY_DAYS, userId: string | null = null) {
  if (!account.access_token_encrypted) throw new Error('This ad account needs reconnecting')
  const token = decrypt(account.access_token_encrypted)
  const until = todayDubai()
  const since = addDays(until, -(days - 1))
  try {
    const info = await graph<{ name?: string; currency?: string; timezone_name?: string }>(account.external_id, {
      fields: 'name,currency,timezone_name', access_token: token,
    })
    const insights = await fetchInsights(account, token, since, until)
    // Replace the window in one go (an ad whose spend Meta later zeroes out
    // shouldn't linger) — only after everything was fetched successfully.
    await db.from('ad_insights_daily').delete().eq('ad_account_id', account.id).gte('date', since).lte('date', until)
    for (let i = 0; i < insights.length; i += 500) {
      const { error } = await db.from('ad_insights_daily').upsert(insights.slice(i, i + 500), { onConflict: 'ad_account_id,ad_id,date' })
      if (error) throw new Error(error.message)
    }

    const adIds = new Set(insights.map((r) => r.ad_id))
    const creatives = await fetchCreatives(account, token, adIds).catch((e) => {
      console.error('Ad creatives sync failed', e instanceof Error ? e.message : e)
      return [] as any[]
    })
    for (let i = 0; i < creatives.length; i += 200) {
      await db.from('ad_creatives').upsert(creatives.slice(i, i + 200), { onConflict: 'ad_account_id,ad_id' })
    }

    await db.from('ad_accounts').update({
      name: info.name ?? account.name, currency: info.currency ?? account.currency, timezone_name: info.timezone_name ?? account.timezone_name,
      status: 'active', last_error: null, last_synced_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', account.id)

    // Every month the window touches (a 90-day first sync spans 3–4).
    const months: string[] = []
    for (let m = since.slice(0, 7); m <= until.slice(0, 7); m = addDays(`${m}-28`, 7).slice(0, 7)) months.push(m)
    const expenses = await upsertAdSpendExpenses(db, { ...account, currency: info.currency ?? account.currency }, months, userId)
    return { rows: insights.length, ads: creatives.length, expenses }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Sync failed'
    await db.from('ad_accounts').update({ status: 'error', last_error: message, last_synced_at: new Date().toISOString() }).eq('id', account.id)
    throw e
  }
}

/** One expense per account per month = that month's spend in AED. */
export async function upsertAdSpendExpenses(db: SupabaseClient, account: AdAccountRow, months: string[], userId: string | null = null) {
  const done: { month: string; amount: number; status: string }[] = []
  if (!account.auto_expense) return done
  const today = todayDubai()
  for (const month of [...months].sort()) {
    // Months before `expense_from` were booked by hand — never add them twice.
    if (month < String(account.expense_from).slice(0, 7)) continue
    const start = `${month}-01`
    const end = day(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)))
    const rows = await fetchAll<{ spend: number; currency: string }>((a, b) => db.from('ad_insights_daily').select('spend, currency')
      .eq('ad_account_id', account.id).gte('date', start).lte('date', end).range(a, b))
    const original = round2(rows.reduce((s, r) => s + num(r.spend), 0))
    const key = `${ADS_SOURCE}:${account.external_id}:${month}`
    if (original <= 0) { done.push({ month, amount: 0, status: 'no spend' }); continue }

    const currency = String(rows[0]?.currency || account.currency || 'AED').toUpperCase()
    const fx = await rateToAED(db, currency)
    const amount = round2(original * fx.rate)
    const converted = currency === 'AED' ? '' : ` · ${money(original, currency)} @ ${fx.rate.toFixed(4)}`
    const { data: existing } = await db.from('expenses').select('id').eq('source_key', key).maybeSingle()
    const { error: upsertError } = await db.from('expenses').upsert({
      source: ADS_SOURCE, source_key: key, category: ADS_CATEGORY,
      description: `Advertising — Meta Ads · ${account.name} · ${monthLabel(month)}${converted}`,
      amount, date: end < today ? end : today,
      original_amount: original, original_currency: currency,
      fx_rate: fx.rate, fx_source: fx.source, fx_date: fx.date, ad_account_id: account.id,
      ...(existing ? {} : { created_by: userId }),
    }, { onConflict: 'source_key' })
    if (upsertError) throw new Error(upsertError.message)
    done.push({ month, amount, status: existing ? 'updated' : 'created' })
  }
  return done
}

/* ───────────────────────── overview (what /ads shows) ───────────────────────── */

export type AdsPeriod = 'today' | '7d' | '30d' | 'this_month' | 'last_month' | 'custom'
export const ADS_PERIODS: AdsPeriod[] = ['today', '7d', '30d', 'this_month', 'last_month', 'custom']

/** Dates in Dubai time (the agency's day). */
export const todayDubai = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)

export function resolveAdsPeriod(period: string | null, from?: string | null, to?: string | null): { period: AdsPeriod; from: string; to: string } {
  const today = todayDubai()
  const valid = (d?: string | null) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d)
  switch (period) {
    case 'today': return { period, from: today, to: today }
    case '7d': return { period, from: addDays(today, -6), to: today }
    case 'this_month': return { period, from: `${today.slice(0, 8)}01`, to: today }
    case 'last_month': {
      const end = addDays(`${today.slice(0, 8)}01`, -1)
      return { period, from: `${end.slice(0, 8)}01`, to: end }
    }
    case 'custom':
      if (valid(from) && valid(to)) {
        const [a, b] = from! <= to! ? [from!, to!] : [to!, from!]
        // Cap at ~13 months so one request can't pull years of rows.
        return { period, from: a < addDays(b, -400) ? addDays(b, -400) : a, to: b }
      }
      return { period: '30d', from: addDays(today, -29), to: today }
    default: return { period: '30d', from: addDays(today, -29), to: today }
  }
}

type Metrics = { spend: number; leads: number; impressions: number; clicks: number; link_clicks: number }
const zero = (): Metrics => ({ spend: 0, leads: 0, impressions: 0, clicks: 0, link_clicks: 0 })
const add = (m: Metrics, r: Metrics) => { m.spend += r.spend; m.leads += r.leads; m.impressions += r.impressions; m.clicks += r.clicks; m.link_clicks += r.link_clicks }
const finish = (m: Metrics) => ({
  spend: round2(m.spend), leads: m.leads, impressions: m.impressions, clicks: m.clicks, link_clicks: m.link_clicks,
  cpl: m.leads ? round2(m.spend / m.leads) : null,
  ctr: m.impressions ? Math.round((m.clicks / m.impressions) * 10000) / 100 : 0,
  cpc: m.clicks ? round2(m.spend / m.clicks) : null,
})

/** Supabase returns at most 1000 rows per request — page through. */
async function fetchAll<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = []
  for (let page = 0; page < 50; page++) {
    const { data, error } = await query(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

const PUBLIC_ACCOUNT_FIELDS = 'id, provider, external_id, name, currency, timezone_name, business_name, token_expires_at, status, auto_expense, expense_from, last_synced_at, last_error, created_at'

export async function buildAdsOverview(db: SupabaseClient, opts: { from: string; to: string; accountId?: string | null; includeLeadNames: boolean }) {
  const { from, to } = opts
  const { data: accountRows, error: accErr } = await db.from('ad_accounts').select(PUBLIC_ACCOUNT_FIELDS).order('created_at')
  if (accErr) throw new Error(accErr.message)
  const accounts = (accountRows ?? []) as Omit<AdAccountRow, 'access_token_encrypted'>[]
  const chosen = opts.accountId ? accounts.filter((a) => a.id === opts.accountId) : accounts
  const ids = chosen.map((a) => a.id)

  // Equal-length window just before, for "vs previous period".
  const length = Math.round((Date.parse(to) - Date.parse(from)) / 86400_000) + 1
  const prevTo = addDays(from, -1)
  const prevFrom = addDays(from, -length)

  type Row = Metrics & { ad_account_id: string; date: string; campaign_id: string | null; campaign_name: string | null; ad_id: string; ad_name: string | null; currency: string }
  const select = 'ad_account_id, date, campaign_id, campaign_name, ad_id, ad_name, currency, spend, impressions, clicks, link_clicks, leads'
  const [rows, prevRows] = ids.length
    ? await Promise.all([
      fetchAll<Row>((a, b) => db.from('ad_insights_daily').select(select).in('ad_account_id', ids).gte('date', from).lte('date', to).order('date').range(a, b)),
      fetchAll<Row>((a, b) => db.from('ad_insights_daily').select('ad_account_id, currency, spend, impressions, clicks, link_clicks, leads').in('ad_account_id', ids).gte('date', prevFrom).lte('date', prevTo).range(a, b) as any),
    ])
    : [[], []]

  // Everything in AED (account currency converted at today's rate).
  const rates: Record<string, number> = {}
  const fxUsed: { currency: string; rate: number; source: string; date: string }[] = []
  for (const cur of Array.from(new Set([...rows, ...prevRows].map((r) => (r.currency || 'AED').toUpperCase())))) {
    const fx = await rateToAED(db, cur)
    rates[cur] = fx.rate
    if (cur !== 'AED') fxUsed.push({ currency: cur, ...fx })
  }
  const toMetrics = (r: Row): Metrics => ({
    spend: num(r.spend) * (rates[(r.currency || 'AED').toUpperCase()] ?? 1),
    leads: num(r.leads), impressions: num(r.impressions), clicks: num(r.clicks), link_clicks: num(r.link_clicks),
  })

  const totals = zero()
  const prev = zero()
  const byDay = new Map<string, Metrics>()
  const byCampaign = new Map<string, { id: string; name: string; m: Metrics; ads: Map<string, { id: string; name: string; m: Metrics }> }>()
  for (const r of rows) {
    const m = toMetrics(r)
    add(totals, m)
    if (!byDay.has(r.date)) byDay.set(r.date, zero())
    add(byDay.get(r.date)!, m)
    const cid = r.campaign_id ?? 'none'
    if (!byCampaign.has(cid)) byCampaign.set(cid, { id: cid, name: r.campaign_name ?? 'Campaign', m: zero(), ads: new Map() })
    const c = byCampaign.get(cid)!
    add(c.m, m)
    if (!c.ads.has(r.ad_id)) c.ads.set(r.ad_id, { id: r.ad_id, name: r.ad_name ?? 'Ad', m: zero() })
    add(c.ads.get(r.ad_id)!.m, m)
  }
  for (const r of prevRows) add(prev, toMetrics(r))

  const daily: (ReturnType<typeof finish> & { date: string })[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) daily.push({ date: d, ...finish(byDay.get(d) ?? zero()) })

  // Creatives for every ad that spent in the period.
  const adIds = Array.from(new Set(rows.map((r) => r.ad_id)))
  const creatives = new Map<string, any>()
  for (let i = 0; i < adIds.length; i += 200) {
    const { data } = await db.from('ad_creatives')
      .select('ad_id, ad_name, status, title, body, call_to_action, image_url, thumbnail_url, video_id, video_url, link_url, permalink_url, adset_name')
      .in('ad_account_id', ids).in('ad_id', adIds.slice(i, i + 200))
    for (const c of data ?? []) creatives.set(c.ad_id, c)
  }

  // CRM leads that came from Facebook / Instagram in the period.
  const fromTs = `${from}T00:00:00+04:00`
  const toTs = `${to}T23:59:59.999+04:00`
  // `quality` arrives with the sales-speed migration; read it when it's there.
  const leadSelect = 'id, company_name, contact_name, source, status, created_at, ad_details'
  const leadsQuery = (cols: string) => fetchAll<any>((a, b) => db.from('leads')
    .select(cols)
    .in('source', ['facebook', 'instagram']).gte('created_at', fromTs).lte('created_at', toTs)
    .order('created_at', { ascending: false }).range(a, b))
  const leads = await leadsQuery(`${leadSelect}, quality`).catch(() => leadsQuery(leadSelect))

  // Lead quality (Good / Bad / Spam tags from the CRM) per ad and campaign.
  type Q = { n: number; good: number; bad: number; spam: number }
  const q0 = (): Q => ({ n: 0, good: 0, bad: 0, spam: 0 })
  const tally = (m: Map<string, Q>, k: string, quality: string | null | undefined) => {
    if (!m.has(k)) m.set(k, q0())
    const t = m.get(k)!
    t.n++
    if (quality === 'good' || quality === 'bad' || quality === 'spam') t[quality]++
  }
  const leadsByAd = new Map<string, Q>()
  const leadsByCampaignName = new Map<string, Q>()
  for (const l of leads) {
    const adId = l.ad_details?.ad_id ? String(l.ad_details.ad_id) : null
    if (adId) tally(leadsByAd, adId, l.quality)
    else if (l.ad_details?.campaign_name) tally(leadsByCampaignName, l.ad_details.campaign_name, l.quality)
  }
  const qualityOf = (t: Q, spend: number) => {
    const rated = t.good + t.bad + t.spam
    return {
      quality: { good: t.good, bad: t.bad, spam: t.spam, rated },
      good_rate: rated ? Math.round((t.good / rated) * 1000) / 10 : null,
      cost_per_good: t.good ? round2(spend / t.good) : null,
    }
  }
  const fatigue = await recentFatigue(db, ids)
  const fatigueByAd = new Map(fatigue.filter((f) => f.level === 'ad').map((f) => [f.object_id, f]))

  const campaigns = Array.from(byCampaign.values()).map((c) => {
    const campaignQ = q0()
    const ads = Array.from(c.ads.values()).map((a) => {
      const t = leadsByAd.get(a.id) ?? q0()
      campaignQ.n += t.n; campaignQ.good += t.good; campaignQ.bad += t.bad; campaignQ.spam += t.spam
      const crm = t.n
      const f = finish(a.m)
      return {
        id: a.id, name: a.name, ...f, crm_leads: crm, crm_cpl: crm ? round2(f.spend / crm) : null, ...qualityOf(t, f.spend),
        creative: creatives.get(a.id) ?? null, fatigue: fatigueByAd.get(a.id) ?? null,
      }
    }).sort((x, y) => y.spend - x.spend)
    const byName = leadsByCampaignName.get(c.name)
    if (byName) { campaignQ.n += byName.n; campaignQ.good += byName.good; campaignQ.bad += byName.bad; campaignQ.spam += byName.spam }
    const crm = campaignQ.n
    const f = finish(c.m)
    return { id: c.id, name: c.name, ...f, crm_leads: crm, crm_cpl: crm ? round2(f.spend / crm) : null, ...qualityOf(campaignQ, f.spend), ads }
  }).sort((x, y) => y.spend - x.spend)

  const total = finish(totals)
  const previous = finish(prev)
  const change = (a: number | null, b: number | null) => (a === null || b === null || !b ? null : Math.round(((a - b) / b) * 1000) / 10)
  const crmTotal = leads.length
  const allQ = q0()
  for (const l of leads) {
    allQ.n++
    if (l.quality === 'good' || l.quality === 'bad' || l.quality === 'spam') allQ[l.quality as 'good' | 'bad' | 'spam']++
  }
  return {
    range: { from, to, days: length, previous: { from: prevFrom, to: prevTo } },
    currency: 'AED',
    fx: fxUsed,
    accounts,
    totals: { ...total, crm_leads: crmTotal, crm_cpl: crmTotal ? round2(total.spend / crmTotal) : null, ...qualityOf(allQ, total.spend) },
    fatigue,
    previous,
    changes: {
      spend: change(total.spend, previous.spend), leads: change(total.leads, previous.leads),
      cpl: change(total.cpl, previous.cpl), impressions: change(total.impressions, previous.impressions),
      clicks: change(total.clicks, previous.clicks), ctr: change(total.ctr, previous.ctr),
    },
    daily,
    campaigns,
    crm: {
      total: crmTotal,
      from_ads: leads.filter((l) => l.ad_details?.ad_id || l.ad_details?.campaign_name).length,
      won: leads.filter((l) => l.status === 'won').length,
      by_campaign: Object.entries(leads.reduce<Record<string, { count: number; good: number; bad: number; spam: number }>>((acc, l) => {
        const k = l.ad_details?.campaign_name || (l.ad_details?.organic ? 'Organic (no ad)' : 'Unknown campaign')
        acc[k] = acc[k] ?? { count: 0, good: 0, bad: 0, spam: 0 }
        acc[k].count++
        if (l.quality === 'good' || l.quality === 'bad' || l.quality === 'spam') acc[k][l.quality as 'good' | 'bad' | 'spam']++
        return acc
      }, {})).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.count - a.count),
      recent: opts.includeLeadNames
        ? leads.slice(0, 25).map((l) => ({
          id: l.id, name: l.contact_name || l.company_name, company: l.company_name, source: l.source, status: l.status,
          created_at: l.created_at, campaign_name: l.ad_details?.campaign_name ?? null, ad_name: l.ad_details?.ad_name ?? null, ad_id: l.ad_details?.ad_id ?? null,
          quality: l.quality ?? null,
        }))
        : [],
    },
  }
}
