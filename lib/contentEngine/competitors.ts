import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/crypto'
import { decryptCampaignToken } from '@/lib/campaignReporting'
import { geminiJson, clip, clipList } from '@/lib/contentEngine/ai'
import { addDays, dubaiToday, mondayOf } from '@/lib/taskDates'
import { notifyUsers, staffIds } from '@/lib/notify'

/**
 * Competitor watch: staff add competitors per client (Facebook page / name);
 * weekly we pull their currently running ads from Meta's Ad Library API
 * (ads_archive) with a Meta token we already store, and Gemini summarises
 * what they're pushing. When Meta says no (identity not verified, app has
 * no Ad Library access, token expired) we say exactly what the owner must
 * do instead of failing silently.
 *
 * Note: Meta's API returns commercial ads only for ads delivered in the
 * EU/UK (plus political/issue ads everywhere). UAE-only advertisers often
 * come back empty — we then link straight to the public Ad Library page.
 */

const VERSION = () => process.env.META_GRAPH_VERSION ?? 'v23.0'
export type WatchStatus = 'ok' | 'empty' | 'no_token' | 'not_authorised' | 'error'

export const OWNER_STEPS: Record<Exclude<WatchStatus, 'ok'>, string> = {
  no_token: 'No Meta login is stored yet. In Agency OS go to Ads → “Connect ad account” (or connect a client’s Meta account in Campaign Reports), then run the check again.',
  not_authorised: 'Meta blocked the Ad Library request. The owner must (1) confirm their identity at facebook.com/ID (“Confirm your identity” for ads about social issues), (2) in developers.facebook.com open the Mesh Media app and add the “Ad Library API” product, then (3) reconnect Meta in Ads so the token is fresh.',
  empty: 'Meta’s API only lists ads that ran in the EU/UK (or political ads), so UAE-only advertisers often show nothing here. Use “Open in Ad Library” to see their live UAE ads, and add what you notice to the competitor’s notes — it goes into the weekly summary.',
  error: 'Meta returned an error. Try “Check now” later; if it keeps failing, reconnect Meta in Ads.',
}

export const adLibraryLink = (c: { page_id?: string | null; name: string }) =>
  c.page_id
    ? `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=AE&view_all_page_id=${encodeURIComponent(c.page_id)}`
    : `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=AE&q=${encodeURIComponent(c.name)}&search_type=keyword_unordered`

/** The stored Meta user tokens we can try, most likely to work first. */
export async function metaTokens(db: SupabaseClient): Promise<string[]> {
  const out: string[] = []
  if (process.env.META_AD_LIBRARY_TOKEN) out.push(process.env.META_AD_LIBRARY_TOKEN)
  const { data: accounts } = await db.from('ad_accounts').select('access_token_encrypted, token_expires_at')
    .not('access_token_encrypted', 'is', null).order('created_at', { ascending: false }).limit(5)
  for (const a of (accounts ?? []) as any[]) {
    if (a.token_expires_at && Date.parse(a.token_expires_at) < Date.now()) continue
    try { out.push(decrypt(a.access_token_encrypted)) } catch { /* key rotated */ }
  }
  const { data: conns } = await db.from('campaign_connections').select('access_token_ciphertext, token_expires_at')
    .in('provider', ['meta_ads', 'instagram']).eq('status', 'active').not('access_token_ciphertext', 'is', null).limit(10)
  for (const c of (conns ?? []) as any[]) {
    if (c.token_expires_at && Date.parse(c.token_expires_at) < Date.now()) continue
    try { out.push(decryptCampaignToken(c.access_token_ciphertext)) } catch { /* ignore */ }
  }
  return Array.from(new Set(out))
}

class MetaError extends Error {
  constructor(message: string, public code: number | undefined, public subcode: number | undefined) { super(message) }
}

async function graphGet(path: string, params: Record<string, string>) {
  const url = new URL(`https://graph.facebook.com/${VERSION()}/${path}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const res = await fetch(url.toString())
  const json: any = await res.json().catch(() => ({}))
  if (!res.ok || json.error) throw new MetaError(json.error?.message ?? `Meta request failed (${res.status})`, json.error?.code, json.error?.error_subcode)
  return json
}

function classify(e: unknown): WatchStatus {
  if (!(e instanceof MetaError)) return 'error'
  if (e.code === 190 || e.code === 102) return 'no_token'
  if (e.code === 10 || e.code === 200 || e.code === 2332002 || e.code === 2332004 || /identity|permission|not authori[sz]ed|ads_archive|access the ad library/i.test(e.message)) return 'not_authorised'
  if (e.code === 100 && /ad_reached_countries|ad_type/i.test(e.message)) return 'empty'
  return 'error'
}

const FIELDS = 'id,page_id,page_name,ad_creation_time,ad_delivery_start_time,ad_delivery_stop_time,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_descriptions,ad_creative_link_captions,publisher_platforms,languages'

/** Numeric page id from what staff typed (id, URL, or @username). */
function pageRef(input: string | null | undefined): string | null {
  const v = (input ?? '').trim()
  if (!v) return null
  if (/^\d{5,}$/.test(v)) return v
  const id = v.match(/[?&]id=(\d{5,})/) ?? v.match(/view_all_page_id=(\d{5,})/) ?? v.match(/-(\d{8,})\/?$/)
  if (id) return id[1]
  const m = v.replace(/^@/, '').match(/(?:facebook\.com|fb\.com)\/(?:pg\/)?([A-Za-z0-9.\-_]+)/i)
  return m ? m[1] : /^[A-Za-z0-9.\-_]+$/.test(v.replace(/^@/, '')) ? v.replace(/^@/, '') : null
}

type Competitor = { id: string; client_id: string; name: string; facebook_page: string | null; page_id: string | null; notes: string | null }

/** Live ads for one competitor. Tries each stored token until one works. */
async function fetchAds(comp: Competitor, tokens: string[]): Promise<{ status: WatchStatus; ads: any[]; page_id: string | null; error?: string }> {
  if (!tokens.length) return { status: 'no_token', ads: [], page_id: comp.page_id }
  let last: { status: WatchStatus; error: string } = { status: 'error', error: 'No response' }
  for (const token of tokens) {
    try {
      let pageId = comp.page_id
      const ref = pageRef(comp.facebook_page)
      if (!pageId && ref && /^\d+$/.test(ref)) pageId = ref
      if (!pageId && ref) {
        try { pageId = (await graphGet(encodeURIComponent(ref), { fields: 'id,name', access_token: token })).id ?? null } catch { /* needs Page Public Metadata Access — fall back to search */ }
      }
      const base: Record<string, string> = {
        ad_reached_countries: JSON.stringify(['AE']), ad_active_status: 'ACTIVE', ad_type: 'ALL', fields: FIELDS, limit: '100', access_token: token,
      }
      let ads: any[] = []
      if (pageId) {
        ads = (await graphGet('ads_archive', { ...base, search_page_ids: JSON.stringify([pageId]) })).data ?? []
      } else {
        const found = (await graphGet('ads_archive', { ...base, search_terms: comp.name, search_type: 'KEYWORD_EXACT_PHRASE' })).data ?? []
        const name = comp.name.toLowerCase()
        ads = found.filter((a: any) => String(a.page_name ?? '').toLowerCase().includes(name))
        pageId = ads[0]?.page_id ?? null
      }
      return { status: ads.length ? 'ok' : 'empty', ads, page_id: pageId }
    } catch (e) {
      last = { status: classify(e), error: e instanceof Error ? e.message : 'Meta error' }
      if (last.status === 'empty') return { status: 'empty', ads: [], page_id: comp.page_id, error: last.error }
      // Expired / unauthorised token: try the next stored one.
    }
  }
  return { status: last.status, ads: [], page_id: comp.page_id, error: last.error }
}

/** Refresh one client's competitors' ads (no summary). */
export async function refreshCompetitorAds(db: SupabaseClient, clientId: string, tokens?: string[]) {
  const { data: comps } = await db.from('competitors').select('id, client_id, name, facebook_page, page_id, notes').eq('client_id', clientId).eq('active', true).limit(15)
  const list = (comps ?? []) as Competitor[]
  const toks = tokens ?? await metaTokens(db)
  const statuses: WatchStatus[] = []
  for (const comp of list) {
    const r = await fetchAds(comp, toks)
    statuses.push(r.status)
    const now = new Date().toISOString()
    if (r.ads.length) {
      const rows = r.ads.map((a: any) => ({
        competitor_id: comp.id, client_id: clientId, ad_archive_id: String(a.id), page_name: a.page_name ?? null,
        body: clipList(a.ad_creative_bodies, 1, 2000)[0] ?? null,
        title: clipList(a.ad_creative_link_titles, 1, 300)[0] ?? null,
        description: clipList(a.ad_creative_link_descriptions, 1, 500)[0] ?? null,
        link_caption: clipList(a.ad_creative_link_captions, 1, 200)[0] ?? null,
        snapshot_url: `https://www.facebook.com/ads/library/?id=${encodeURIComponent(String(a.id))}`,
        platforms: Array.isArray(a.publisher_platforms) ? a.publisher_platforms.slice(0, 6) : [],
        languages: Array.isArray(a.languages) ? a.languages.slice(0, 6) : [],
        started_at: a.ad_delivery_start_time ? String(a.ad_delivery_start_time).slice(0, 10) : null,
        stopped_at: a.ad_delivery_stop_time ? String(a.ad_delivery_stop_time).slice(0, 10) : null,
        last_seen_at: now,
        raw: { bodies: a.ad_creative_bodies ?? [], titles: a.ad_creative_link_titles ?? [] },
      }))
      // first_seen_at keeps its default on insert and is never overwritten.
      await db.from('competitor_ads').upsert(rows, { onConflict: 'competitor_id,ad_archive_id' })
    }
    await db.from('competitors').update({
      last_checked_at: now, last_status: r.status, last_error: r.error?.slice(0, 300) ?? null, ...(r.page_id && !comp.page_id ? { page_id: r.page_id } : {}),
    }).eq('id', comp.id)
  }
  return { competitors: list.length, statuses }
}

export type DigestSummary = {
  headline: string
  offers: string[]
  formats: string[]
  themes: string[]
  new_this_week: string[]
  watch_out: string[]
  per_competitor: { name: string; summary: string; ads: number; new: number }[]
}

/** Gemini summary of this week's competitor activity for one client. */
export async function buildDigest(db: SupabaseClient, clientId: string) {
  const week = mondayOf(dubaiToday())
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString()
  const recentCutoff = new Date(Date.now() - 3 * 86400_000).toISOString() // seen in the latest check(s)
  const [{ data: client }, { data: comps }, { data: ads }] = await Promise.all([
    db.from('clients').select('company_name, industry').eq('id', clientId).maybeSingle(),
    db.from('competitors').select('id, name, notes, last_status').eq('client_id', clientId).eq('active', true),
    db.from('competitor_ads').select('competitor_id, body, title, description, link_caption, platforms, started_at, first_seen_at, last_seen_at')
      .eq('client_id', clientId).gte('last_seen_at', recentCutoff).order('first_seen_at', { ascending: false }).limit(200),
  ])
  const list = (comps ?? []) as any[]
  if (!list.length) return null
  const statuses = list.map((c) => c.last_status as WatchStatus | null)
  const live = (ads ?? []) as any[]
  // "New" = Meta says it started delivering this week (first sighting as a fallback).
  const weekAgoDay = weekAgo.slice(0, 10)
  const isNew = (a: any) => (a.started_at ? a.started_at >= weekAgoDay : a.first_seen_at >= weekAgo)
  const newCount = live.filter(isNew).length
  const status: WatchStatus = live.length ? 'ok'
    : statuses.includes('not_authorised') ? 'not_authorised'
      : statuses.includes('no_token') ? 'no_token'
        : statuses.every((s) => s === 'error') ? 'error' : 'empty'

  let summary: DigestSummary | null = null
  const hasNotes = list.some((c) => (c.notes ?? '').trim())
  if (live.length || hasNotes) {
    const input = list.map((c) => {
      const mine = live.filter((a) => a.competitor_id === c.id)
      return {
        name: c.name,
        staff_notes: (c.notes ?? '').slice(0, 1500) || undefined,
        live_ads: mine.length,
        new_this_week: mine.filter(isNew).length,
        ads: mine.slice(0, 25).map((a) => ({
          text: [a.title, a.body, a.description].filter(Boolean).join(' — ').slice(0, 400),
          platforms: a.platforms, running_since: a.started_at, new: isNew(a),
        })),
      }
    })
    try {
      const out = await geminiJson<Partial<DigestSummary>>({
        system: 'You are Aether, Mesh Media’s competitive analyst. Summarise what competitors are pushing in their ads this week, for a busy agency team planning their client’s content. Be specific and factual — quote offers exactly as written; never invent ads, numbers or offers. If data is thin, say so briefly.',
        prompt: `Client: ${client?.company_name ?? 'client'}${client?.industry ? ` (${client.industry})` : ''}. Competitor ads currently running in the UAE (from Meta's Ad Library) and staff notes:\n${JSON.stringify(input)}\n\nReturn: headline (one sentence); offers (concrete offers/prices/promos); formats (ad formats / platforms used where visible); themes (messages and angles); new_this_week (new creatives or campaigns that started this week); watch_out (what our client should respond to or test); per_competitor (name + one-sentence summary). Lists: max 5 short items each.`,
        schema: {
          type: 'object',
          properties: {
            headline: { type: 'string' },
            offers: { type: 'array', items: { type: 'string' } },
            formats: { type: 'array', items: { type: 'string' } },
            themes: { type: 'array', items: { type: 'string' } },
            new_this_week: { type: 'array', items: { type: 'string' } },
            watch_out: { type: 'array', items: { type: 'string' } },
            per_competitor: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, summary: { type: 'string' } }, required: ['name', 'summary'] } },
          },
          required: ['headline', 'offers', 'formats', 'themes', 'new_this_week', 'watch_out', 'per_competitor'],
        },
        temperature: 0.3,
        maxOutputTokens: 3000,
      })
      summary = {
        headline: clip(out.headline, 300),
        offers: clipList(out.offers, 5, 200), formats: clipList(out.formats, 5, 200), themes: clipList(out.themes, 5, 200),
        new_this_week: clipList(out.new_this_week, 5, 200), watch_out: clipList(out.watch_out, 5, 200),
        per_competitor: list.map((c) => {
          const s = (out.per_competitor ?? []).find((p: any) => String(p?.name ?? '').toLowerCase() === c.name.toLowerCase())
          const mine = live.filter((a) => a.competitor_id === c.id)
          return { name: c.name, summary: clip(s?.summary, 300), ads: mine.length, new: mine.filter(isNew).length }
        }),
      }
    } catch {
      summary = null
    }
  }
  const note = status === 'ok' ? null : OWNER_STEPS[status]
  const row = { client_id: clientId, week_start: week, summary: summary ?? {}, ads_count: live.length, new_count: newCount, status, note }
  await db.from('competitor_digests').upsert(row, { onConflict: 'client_id,week_start' })
  return { ...row, client_name: client?.company_name ?? 'Client' }
}

/** Weekly job: every client with competitors → ads → digest → one note to managers. */
export async function runCompetitorWatch(db: SupabaseClient, opts: { clientId?: string; notify?: boolean } = {}) {
  let q = db.from('competitors').select('client_id').eq('active', true)
  if (opts.clientId) q = q.eq('client_id', opts.clientId)
  const { data } = await q.limit(500)
  const clientIds = Array.from(new Set((data ?? []).map((r: any) => r.client_id as string))).slice(0, 25)
  const tokens = await metaTokens(db)
  const digests: Awaited<ReturnType<typeof buildDigest>>[] = []
  for (const id of clientIds) {
    await refreshCompetitorAds(db, id, tokens)
    digests.push(await buildDigest(db, id))
  }
  const done = digests.filter((d): d is NonNullable<typeof d> => !!d)
  if (opts.notify !== false && done.length) {
    const managers = await staffIds(db, ['owner', 'admin', 'manager'])
    const lines = done.map((d) => `${d.client_name}: ${(d.summary as DigestSummary)?.headline || (d.status === 'ok' ? `${d.ads_count} live ads` : 'no ads visible via the API')}`)
    const blocked = done.find((d) => d.status === 'not_authorised' || d.status === 'no_token')
    await notifyUsers(db, {
      userIds: managers,
      title: blocked && !done.some((d) => d.status === 'ok') ? 'Competitor watch needs Meta access' : `Competitor watch — ${done.reduce((s, d) => s + d.new_count, 0)} new ads this week`,
      body: (blocked && !done.some((d) => d.status === 'ok') ? OWNER_STEPS[blocked.status as 'not_authorised' | 'no_token'] : lines.join(' · ')).slice(0, 500),
      href: '/studio/competitors',
      category: 'content_review',
      email: false,
    }).catch(() => {})
  }
  return { clients: clientIds.length, digests: done.map((d) => ({ client: d.client_name, status: d.status, ads: d.ads_count, new: d.new_count })) }
}

export const lastWeek = () => addDays(mondayOf(dubaiToday()), -7)
