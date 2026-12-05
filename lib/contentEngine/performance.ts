import type { SupabaseClient } from '@supabase/supabase-js'
import { decryptCampaignToken } from '@/lib/campaignReporting'
import { DELIVERABLE_LABEL, isDeliverableType } from '@/lib/deliverables'
import { geminiJson, clip } from '@/lib/contentEngine/ai'

/**
 * "Learn what works": organic post performance for client Instagram (and,
 * where the connection allows, Facebook) accounts connected under Campaign
 * Reports. A daily job pulls each post's numbers into social_posts, matches
 * posts to content_items, and the insights below say which hooks, formats,
 * deliverable types and posting times win — plus Gemini's plain-English
 * bullets written ONLY from those numbers.
 *
 * `db` is a service-role client; callers gate access first.
 */

const VERSION = () => process.env.META_GRAPH_VERSION ?? 'v23.0'
const SYNC_DAYS = 120
export const INSIGHT_WINDOW_DAYS = 90
const num = (v: unknown) => Number(v ?? 0) || 0

type Conn = { id: string; client_id: string; provider: string; external_account_id: string; account_name: string | null; access_token_ciphertext: string | null; settings: Record<string, any> | null }

async function getJson(url: string): Promise<any> {
  const res = await fetch(url)
  const json: any = await res.json().catch(() => ({}))
  if (!res.ok || json.error) {
    const err = new Error(json.error?.message ?? `Meta request failed (${res.status})`) as Error & { code?: number }
    err.code = json.error?.code
    throw err
  }
  return json
}

const graphUrl = (path: string, params: Record<string, string>) => {
  const url = new URL(`https://graph.facebook.com/${VERSION()}/${path.replace(/^\//, '')}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return url.toString()
}

/** IG media_type / product type → our deliverable vocabulary. */
export function igFormat(mediaType?: string | null, productType?: string | null): string {
  const p = (productType ?? '').toUpperCase()
  const m = (mediaType ?? '').toUpperCase()
  if (p === 'STORY') return 'story'
  if (p === 'REELS') return 'short_video'
  if (m === 'CAROUSEL_ALBUM') return 'carousel'
  if (m === 'VIDEO') return 'short_video'
  if (m === 'IMAGE') return 'static_post'
  return 'other'
}

/* ───────────────────────── Instagram ───────────────────────── */

async function igPostInsights(mediaId: string, token: string, format: string): Promise<Record<string, number>> {
  // Metric names changed over API versions ("plays"/"impressions" → "views").
  // Ask for the modern set; on error fall back to a set every type supports.
  const sets = format === 'story'
    ? ['reach,views,replies,shares,total_interactions', 'reach,replies']
    : ['reach,views,likes,comments,saved,shares,total_interactions', 'reach,saved,shares', 'reach']
  for (const metric of sets) {
    try {
      const json = await getJson(graphUrl(`${mediaId}/insights`, { metric, access_token: token }))
      const out: Record<string, number> = {}
      for (const m of json.data ?? []) out[m.name] = num(m.values?.[0]?.value ?? m.total_value?.value)
      return out
    } catch {
      continue
    }
  }
  return {}
}

async function syncInstagram(db: SupabaseClient, conn: Conn): Promise<number> {
  const token = decryptCampaignToken(conn.access_token_ciphertext!)
  const since = Date.now() - SYNC_DAYS * 86400_000
  const fields = 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url,media_url'
  let url: string | null = graphUrl(`${conn.external_account_id}/media`, { fields, limit: '50', access_token: token })
  const media: any[] = []
  for (let page = 0; url && page < 4; page++) {
    const json: any = await getJson(url)
    const rows: any[] = json.data ?? []
    media.push(...rows)
    if (!rows.length || Date.parse(rows[rows.length - 1].timestamp) < since) break
    url = json.paging?.next ?? null
  }
  const recent = media.filter((m) => Date.parse(m.timestamp) >= since)

  // Re-read numbers for posts from the last 30 days (they're still moving)
  // and for anything we haven't stored yet; older posts keep their numbers.
  const { data: existing } = await db.from('social_posts').select('external_id, synced_at, posted_at').eq('provider', 'instagram').in('external_id', recent.map((m) => String(m.id)))
  const known = new Map((existing ?? []).map((r: any) => [r.external_id, r]))
  const fresh = Date.now() - 30 * 86400_000

  const rows: any[] = []
  for (const m of recent) {
    const prev: any = known.get(String(m.id))
    if (prev && Date.parse(prev.posted_at) < fresh && Date.parse(prev.synced_at) > Date.now() - 7 * 86400_000) continue
    const format = igFormat(m.media_type, m.media_product_type)
    const ins = await igPostInsights(String(m.id), token, format)
    const likes = ins.likes ?? num(m.like_count)
    const comments = ins.comments ?? num(m.comments_count)
    const saves = ins.saved ?? 0
    const shares = ins.shares ?? 0
    rows.push({
      client_id: conn.client_id, connection_id: conn.id, provider: 'instagram', external_id: String(m.id),
      permalink: m.permalink ?? null, caption: m.caption ? String(m.caption).slice(0, 4000) : null,
      media_type: m.media_type ?? null, media_product_type: m.media_product_type ?? null, format,
      thumbnail_url: m.thumbnail_url ?? (m.media_type === 'IMAGE' || m.media_type === 'CAROUSEL_ALBUM' ? m.media_url ?? null : null),
      posted_at: new Date(m.timestamp).toISOString(),
      reach: ins.reach ?? 0, views: ins.views ?? 0, likes, comments, saves, shares,
      interactions: ins.total_interactions ?? likes + comments + saves + shares,
      raw: { insights: ins }, synced_at: new Date().toISOString(),
    })
  }
  for (let i = 0; i < rows.length; i += 100) {
    const { error } = await db.from('social_posts').upsert(rows.slice(i, i + 100), { onConflict: 'provider,external_id' })
    if (error) throw new Error(error.message)
  }
  return rows.length
}

/* ───────────────────────── Facebook ───────────────────────── */

/**
 * Facebook page posts need the page's own token and the
 * pages_read_engagement permission. The Campaign Reports Instagram login
 * asks for pages_show_list only, so this usually reports "needs permission"
 * — returned as a note, never thrown.
 */
async function syncFacebook(db: SupabaseClient, conn: Conn): Promise<{ count: number; note?: string }> {
  const userToken = decryptCampaignToken(conn.access_token_ciphertext!)
  let pages: any[] = []
  try {
    pages = (await getJson(graphUrl('me/accounts', { fields: 'id,name,access_token,instagram_business_account', limit: '100', access_token: userToken }))).data ?? []
  } catch (e) {
    return { count: 0, note: e instanceof Error ? e.message : 'Couldn’t list Facebook pages' }
  }
  const page = pages.find((p) => p.instagram_business_account?.id === conn.external_account_id) ?? (conn.settings?.facebook_page_id ? pages.find((p) => p.id === conn.settings?.facebook_page_id) : null)
  if (!page?.access_token) return { count: 0, note: 'No Facebook page linked to this Instagram account was found.' }

  let posts: any[] = []
  try {
    const sinceSec = Math.floor((Date.now() - SYNC_DAYS * 86400_000) / 1000)
    posts = (await getJson(graphUrl(`${page.id}/posts`, {
      fields: 'id,message,created_time,permalink_url,full_picture,status_type,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
      since: String(sinceSec), limit: '50', access_token: page.access_token,
    }))).data ?? []
  } catch (e) {
    return { count: 0, note: `Facebook posts need the “pages_read_engagement” permission (${e instanceof Error ? e.message : 'not allowed'}).` }
  }

  const rows: any[] = []
  for (const p of posts) {
    let reach = 0
    try {
      const ins = await getJson(graphUrl(`${p.id}/insights`, { metric: 'post_impressions_unique', access_token: page.access_token }))
      reach = num(ins.data?.[0]?.values?.[0]?.value)
    } catch { /* reach needs read_insights — keep 0 */ }
    const likes = num(p.reactions?.summary?.total_count)
    const comments = num(p.comments?.summary?.total_count)
    const shares = num(p.shares?.count)
    const st = String(p.status_type ?? '')
    rows.push({
      client_id: conn.client_id, connection_id: conn.id, provider: 'facebook', external_id: String(p.id),
      permalink: p.permalink_url ?? null, caption: p.message ? String(p.message).slice(0, 4000) : null,
      media_type: st || null, media_product_type: null,
      format: /video/.test(st) ? 'short_video' : /photo/.test(st) ? 'static_post' : 'other',
      thumbnail_url: p.full_picture ?? null, posted_at: new Date(p.created_time).toISOString(),
      reach, views: 0, likes, comments, saves: 0, shares, interactions: likes + comments + shares,
      raw: {}, synced_at: new Date().toISOString(),
    })
  }
  if (rows.length) {
    const { error } = await db.from('social_posts').upsert(rows, { onConflict: 'provider,external_id' })
    if (error) throw new Error(error.message)
  }
  return { count: rows.length }
}

/* ───────────────────────── matching ───────────────────────── */

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[#@][\w.]+/g, '').replace(/[^a-z0-9؀-ۿ\s]/g, ' ').replace(/\s+/g, ' ').trim()
const words = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length > 2))
function jaccard(a: string, b: string) {
  const A = words(a), B = words(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  A.forEach((w) => { if (B.has(w)) inter++ })
  return inter / (A.size + B.size - inter)
}
const normUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase()

/** Links unmatched posts to the client's content items: permalink → caption → date. */
export async function matchPosts(db: SupabaseClient, clientId: string): Promise<number> {
  const [{ data: posts }, { data: items }] = await Promise.all([
    db.from('social_posts').select('id, permalink, caption, posted_at, provider').eq('client_id', clientId).is('content_item_id', null).order('posted_at', { ascending: false }).limit(300),
    db.from('content_items').select('id, title, description, file_url, media_urls, scheduled_for, platform, status')
      .eq('client_id', clientId).in('status', ['client_approved', 'pending_client']).order('created_at', { ascending: false }).limit(600),
  ])
  if (!posts?.length || !items?.length) return 0
  const { data: taken } = await db.from('social_posts').select('content_item_id').eq('client_id', clientId).not('content_item_id', 'is', null)
  const used = new Set((taken ?? []).map((r: any) => r.content_item_id))
  let matched = 0

  for (const p of posts as any[]) {
    const pool = (items as any[]).filter((i) => !used.has(i.id) && (!i.platform || i.platform === p.provider))
    let hit: any = null
    let method: 'permalink' | 'caption' | 'date' | null = null
    if (p.permalink) {
      const link = normUrl(p.permalink)
      hit = pool.find((i) => [i.file_url, ...(Array.isArray(i.media_urls) ? i.media_urls : [])].some((u: unknown) => typeof u === 'string' && normUrl(u) === link))
      if (hit) method = 'permalink'
    }
    if (!hit && p.caption && norm(p.caption).length > 15) {
      let best = 0
      for (const i of pool) {
        const text = i.description || i.title
        if (!text) continue
        const a = norm(p.caption), b = norm(text)
        const score = a.slice(0, 60) && (b.includes(a.slice(0, 60)) || a.includes(b.slice(0, 60))) ? 1 : jaccard(p.caption, text)
        if (score > best) { best = score; hit = i }
      }
      if (best >= 0.55) method = 'caption'
      else hit = null
    }
    if (!hit) {
      const t = Date.parse(p.posted_at)
      const near = pool.filter((i) => i.scheduled_for && Math.abs(Date.parse(i.scheduled_for) - t) <= 36 * 3600_000 && i.status === 'client_approved')
      if (near.length === 1) { hit = near[0]; method = 'date' }
    }
    if (hit && method) {
      await db.from('social_posts').update({ content_item_id: hit.id, match_method: method }).eq('id', p.id)
      used.add(hit.id)
      matched++
    }
  }
  return matched
}

/* ───────────────────────── sync entry points ───────────────────────── */

export type SyncResult = { client_id: string; account: string | null; posts: number; matched: number; error?: string; note?: string }

/** Pull posts for every connected Instagram account (or one client's). */
export async function syncOrganicPosts(db: SupabaseClient, opts: { clientId?: string; maxConnections?: number } = {}): Promise<SyncResult[]> {
  let q = db.from('campaign_connections')
    .select('id, client_id, provider, external_account_id, account_name, access_token_ciphertext, settings')
    .eq('provider', 'instagram').eq('status', 'active').not('access_token_ciphertext', 'is', null)
  if (opts.clientId) q = q.eq('client_id', opts.clientId)
  const { data } = await q.limit(opts.maxConnections ?? 40)
  const out: SyncResult[] = []
  for (const conn of (data ?? []) as Conn[]) {
    try {
      const ig = await syncInstagram(db, conn)
      const fb = await syncFacebook(db, conn).catch((e) => ({ count: 0, note: e instanceof Error ? e.message : 'Facebook skipped' }))
      const matched = await matchPosts(db, conn.client_id)
      out.push({ client_id: conn.client_id, account: conn.account_name, posts: ig + fb.count, matched, note: fb.note })
    } catch (e) {
      out.push({ client_id: conn.client_id, account: conn.account_name, posts: 0, matched: 0, error: e instanceof Error ? e.message : 'Sync failed' })
    }
  }
  return out
}

/* ───────────────────────── insights ───────────────────────── */

type Post = {
  id: string; provider: string; permalink: string | null; caption: string | null; format: string | null; thumbnail_url: string | null
  posted_at: string; reach: number; views: number; likes: number; comments: number; saves: number; shares: number; interactions: number
  content_item_id: string | null; deliverable_type?: string | null
}

export type Group = { key: string; label: string; posts: number; avg_reach: number; avg_views: number; avg_engagement_rate: number; score: number }
export type InsightStats = {
  window_days: number
  posts: number
  totals: { reach: number; views: number; engagements: number }
  median: { reach: number; engagement_rate: number }
  formats: Group[]
  deliverables: Group[]
  hooks: Group[]
  weekdays: Group[]
  hours: Group[]
  caption_length: Group[]
  best_slot: { weekday: string; hour: string } | null
  top_posts: { id: string; hook: string; format: string; reach: number; views: number; engagement_rate: number; permalink: string | null; thumbnail_url: string | null; posted_at: string; score: number }[]
  low_posts: { hook: string; format: string; reach: number; engagement_rate: number; permalink: string | null }[]
  providers: string[]
}

export type Bullet = { text: string; kind: 'win' | 'avoid' | 'try' }
export type ClientInsights = { client_id: string; stats: InsightStats | null; bullets: Bullet[]; headline: string | null; posts_count: number; generated_at: string | null; connected: boolean; small_sample: boolean }

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const median = (xs: number[]) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const engagements = (p: Post) => p.likes + p.comments + p.saves + p.shares
const rate = (p: Post) => (p.reach > 0 ? engagements(p) / p.reach : 0)
const round = (n: number, dp = 1) => Math.round(n * 10 ** dp) / 10 ** dp

/** First line / sentence of a caption = the hook. */
export const hookOf = (caption: string | null) => {
  const line = (caption ?? '').split('\n')[0].trim()
  const sentence = line.match(/^(.+?[.!?])(\s|$)/)
  return (sentence ? sentence[1] : line).slice(0, 140)
}

export function hookStyle(caption: string | null): string {
  const h = hookOf(caption)
  if (!h) return 'no_caption'
  if (/\?\s*$/.test(h) || /^(what|why|how|who|when|where|did|do|are|is|can|would)\b/i.test(h)) return h.toLowerCase().startsWith('how') ? 'how_to' : 'question'
  if (/^\d|\b(top|\d+)\s+(ways|tips|reasons|things|places|ideas)\b/i.test(h)) return 'list_number'
  if (/^pov\b/i.test(h)) return 'pov'
  if (/^["“'‘]/.test(h)) return 'quote'
  if (/^(?:[☀-➿]|[\ud83c-\ud83e][\udc00-\udfff])/.test(h)) return 'emoji_led'
  if (/(new|launch|introducing|now open|coming soon|just dropped)/i.test(h)) return 'announcement'
  if (/(%|off|sale|offer|deal|aed|free)/i.test(h)) return 'offer'
  return 'statement'
}
const HOOK_LABEL: Record<string, string> = {
  question: 'Question hooks', how_to: '“How to…” hooks', list_number: 'Numbers / lists', pov: 'POV hooks', quote: 'Quote-led',
  emoji_led: 'Emoji-led', announcement: 'Announcements', offer: 'Offer-led', statement: 'Plain statements', no_caption: 'No caption',
}
const FORMAT_LABEL = (k: string) => (isDeliverableType(k) ? DELIVERABLE_LABEL[k].many.replace(/^./, (c) => c.toUpperCase()) : 'Other')

function group(posts: Post[], keyOf: (p: Post) => string | null, labelOf: (k: string) => string, medReach: number, medRate: number): Group[] {
  const map = new Map<string, Post[]>()
  for (const p of posts) {
    const k = keyOf(p)
    if (!k) continue
    map.set(k, [...(map.get(k) ?? []), p])
  }
  return Array.from(map.entries()).map(([key, ps]) => {
    const avgReach = ps.reduce((s, p) => s + p.reach, 0) / ps.length
    const avgRate = ps.reduce((s, p) => s + rate(p), 0) / ps.length
    // Score 1.0 = a typical post for this account.
    const score = (medReach ? avgReach / medReach : 0) * 0.5 + (medRate ? avgRate / medRate : 0) * 0.5
    return { key, label: labelOf(key), posts: ps.length, avg_reach: Math.round(avgReach), avg_views: Math.round(ps.reduce((s, p) => s + p.views, 0) / ps.length), avg_engagement_rate: round(avgRate * 100, 2), score: round(score, 2) }
  }).sort((a, b) => b.score - a.score)
}

const dubaiParts = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 4 * 3600_000)
  return { weekday: d.getUTCDay(), hour: d.getUTCHours() }
}
const hourBucket = (h: number) => (h < 6 ? '00–06' : h < 10 ? '06–10' : h < 13 ? '10–13' : h < 16 ? '13–16' : h < 19 ? '16–19' : h < 22 ? '19–22' : '22–24')

export function computeStats(posts: Post[], windowDays = INSIGHT_WINDOW_DAYS): InsightStats {
  const feed = posts.filter((p) => p.format !== 'story' || p.reach > 0)
  const medReach = median(feed.map((p) => p.reach))
  const medRate = median(feed.map(rate))
  const score = (p: Post) => (medReach ? p.reach / medReach : 0) * 0.5 + (medRate ? rate(p) / medRate : 0) * 0.5
  const ranked = [...feed].sort((a, b) => score(b) - score(a))
  const weekdays = group(feed, (p) => String(dubaiParts(p.posted_at).weekday), (k) => WEEKDAYS[Number(k)], medReach, medRate)
  const hours = group(feed, (p) => hourBucket(dubaiParts(p.posted_at).hour), (k) => k, medReach, medRate)
  const bestDay = weekdays.find((g) => g.posts >= 2)
  const bestHour = hours.find((g) => g.posts >= 2)
  return {
    window_days: windowDays,
    posts: feed.length,
    totals: { reach: feed.reduce((s, p) => s + p.reach, 0), views: feed.reduce((s, p) => s + p.views, 0), engagements: feed.reduce((s, p) => s + engagements(p), 0) },
    median: { reach: Math.round(medReach), engagement_rate: round(medRate * 100, 2) },
    formats: group(feed, (p) => p.format ?? 'other', FORMAT_LABEL, medReach, medRate),
    deliverables: group(feed, (p) => p.deliverable_type ?? null, FORMAT_LABEL, medReach, medRate),
    hooks: group(feed, (p) => hookStyle(p.caption), (k) => HOOK_LABEL[k] ?? k, medReach, medRate),
    weekdays,
    hours,
    caption_length: group(feed, (p) => { const n = (p.caption ?? '').length; return n < 80 ? 'short' : n < 300 ? 'medium' : 'long' }, (k) => ({ short: 'Short captions (<80 chars)', medium: 'Medium captions', long: 'Long captions (300+)' }[k] ?? k), medReach, medRate),
    best_slot: bestDay && bestHour ? { weekday: bestDay.label, hour: bestHour.label } : null,
    top_posts: ranked.slice(0, 6).map((p) => ({ id: p.id, hook: hookOf(p.caption) || '(no caption)', format: p.format ?? 'other', reach: p.reach, views: p.views, engagement_rate: round(rate(p) * 100, 2), permalink: p.permalink, thumbnail_url: p.thumbnail_url, posted_at: p.posted_at, score: round(score(p), 2) })),
    low_posts: ranked.slice(-3).reverse().filter((p) => ranked.length > 6).map((p) => ({ hook: hookOf(p.caption) || '(no caption)', format: p.format ?? 'other', reach: p.reach, engagement_rate: round(rate(p) * 100, 2), permalink: p.permalink })),
    providers: Array.from(new Set(feed.map((p) => p.provider))),
  }
}

async function writeBullets(stats: InsightStats, companyName: string): Promise<{ headline: string; bullets: Bullet[] }> {
  const compact = {
    posts: stats.posts, window_days: stats.window_days, median: stats.median, best_slot: stats.best_slot,
    formats: stats.formats.map((g) => ({ label: g.label, posts: g.posts, avg_reach: g.avg_reach, er: g.avg_engagement_rate, score: g.score })),
    deliverables: stats.deliverables.map((g) => ({ label: g.label, posts: g.posts, avg_reach: g.avg_reach, er: g.avg_engagement_rate, score: g.score })),
    hooks: stats.hooks.map((g) => ({ label: g.label, posts: g.posts, avg_reach: g.avg_reach, er: g.avg_engagement_rate, score: g.score })),
    weekdays: stats.weekdays.map((g) => ({ label: g.label, posts: g.posts, score: g.score })),
    hours_dubai: stats.hours.map((g) => ({ label: g.label, posts: g.posts, score: g.score })),
    caption_length: stats.caption_length.map((g) => ({ label: g.label, posts: g.posts, score: g.score })),
    top_posts: stats.top_posts.map((p) => ({ hook: p.hook, format: p.format, reach: p.reach, er: p.engagement_rate })),
    weakest_posts: stats.low_posts,
  }
  const out = await geminiJson<{ headline?: string; bullets?: { text?: string; kind?: string }[] }>({
    system: 'You are Aether, Mesh Media’s content analyst. Write short, honest, plain-English findings for a busy agency team. Use ONLY the numbers given. Mention sample sizes when a group has fewer than 4 posts and say the signal is weak. Never invent numbers or causes. Score 1.0 = a typical post for this account (2.0 = twice as good). "er" = engagement rate in %.',
    prompt: `Organic social posts for ${companyName}, last ${stats.window_days} days (times are Dubai time):\n${JSON.stringify(compact)}\n\nReturn a one-sentence headline and 4–6 bullets. kind: "win" (what to do more of), "avoid" (what underperforms) or "try" (a concrete test for next month). Each bullet under 30 words and cites a number.`,
    schema: {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        bullets: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['win', 'avoid', 'try'] } }, required: ['text', 'kind'] } },
      },
      required: ['headline', 'bullets'],
    },
    temperature: 0.3,
    maxOutputTokens: 2048,
  })
  return {
    headline: clip(out.headline, 240),
    bullets: (out.bullets ?? []).map((b) => ({ text: clip(b.text, 300), kind: (['win', 'avoid', 'try'].includes(b.kind ?? '') ? b.kind : 'try') as Bullet['kind'] })).filter((b) => b.text).slice(0, 6),
  }
}

/** Numbers (+ cached / fresh Gemini bullets) for one client. */
export async function getClientInsights(db: SupabaseClient, clientId: string, opts: { regenerate?: boolean; maxAgeHours?: number } = {}): Promise<ClientInsights> {
  const since = new Date(Date.now() - INSIGHT_WINDOW_DAYS * 86400_000).toISOString()
  const [{ data: rawPosts }, { data: cached }, { count: connections }, { data: client }] = await Promise.all([
    db.from('social_posts').select('id, provider, permalink, caption, format, thumbnail_url, posted_at, reach, views, likes, comments, saves, shares, interactions, content_item_id')
      .eq('client_id', clientId).gte('posted_at', since).order('posted_at', { ascending: false }).limit(500),
    db.from('content_insights').select('*').eq('client_id', clientId).maybeSingle(),
    db.from('campaign_connections').select('id', { count: 'exact', head: true }).eq('client_id', clientId).eq('provider', 'instagram'),
    db.from('clients').select('company_name').eq('id', clientId).maybeSingle(),
  ])
  const posts = ((rawPosts ?? []) as any[]).map((p) => ({ ...p, reach: num(p.reach), views: num(p.views), likes: num(p.likes), comments: num(p.comments), saves: num(p.saves), shares: num(p.shares), interactions: num(p.interactions) })) as Post[]

  // Deliverable type comes from the matched content item.
  const itemIds = posts.map((p) => p.content_item_id).filter((id): id is string => !!id)
  if (itemIds.length) {
    const { data: items } = await db.from('content_items').select('id, deliverable_type').in('id', itemIds)
    const typeOf = new Map((items ?? []).map((i: any) => [i.id, i.deliverable_type]))
    for (const p of posts) if (p.content_item_id) p.deliverable_type = typeOf.get(p.content_item_id) ?? null
  }

  const connected = (connections ?? 0) > 0
  if (!posts.length) {
    return { client_id: clientId, stats: null, bullets: [], headline: null, posts_count: 0, generated_at: null, connected, small_sample: true }
  }
  const stats = computeStats(posts)
  const maxAge = (opts.maxAgeHours ?? 72) * 3600_000
  const fresh = cached && cached.posts_count === stats.posts && Date.now() - Date.parse(cached.generated_at) < maxAge
  let bullets: Bullet[] = (cached?.bullets as Bullet[] | undefined) ?? []
  let headline: string | null = (cached?.stats as any)?.headline ?? null
  let generatedAt: string | null = cached?.generated_at ?? null

  if (opts.regenerate || !fresh || !bullets.length) {
    if (stats.posts >= 3) {
      try {
        const out = await writeBullets(stats, client?.company_name ?? 'this client')
        bullets = out.bullets
        headline = out.headline
      } catch {
        // Keep the last bullets (or none) — the numbers still show.
      }
    } else {
      bullets = []
      headline = null
    }
    generatedAt = new Date().toISOString()
    await db.from('content_insights').upsert({
      client_id: clientId, stats: { ...stats, headline }, bullets, posts_count: stats.posts, window_days: INSIGHT_WINDOW_DAYS, generated_at: generatedAt,
    }, { onConflict: 'client_id' })
  }
  return { client_id: clientId, stats, bullets, headline, posts_count: stats.posts, generated_at: generatedAt, connected, small_sample: stats.posts < 8 }
}

/** Short text block for Aether's planner / chat. */
export function insightsPromptBlock(ins: ClientInsights | null): string {
  if (!ins?.stats || !ins.stats.posts) return 'No organic post data yet for this client.'
  const s = ins.stats
  const top = (gs: Group[]) => gs.filter((g) => g.posts >= 2).slice(0, 3).map((g) => `${g.label} (score ${g.score}, ${g.posts} posts)`).join('; ') || 'not enough data'
  return [
    `Based on ${s.posts} posts in the last ${s.window_days} days${ins.small_sample ? ' (small sample — treat as weak signals)' : ''}:`,
    ins.headline ? `Headline: ${ins.headline}` : '',
    ...ins.bullets.map((b) => `- (${b.kind}) ${b.text}`),
    `Best formats: ${top(s.formats)}`,
    `Best hook styles: ${top(s.hooks)}`,
    s.best_slot ? `Best posting slot (Dubai): ${s.best_slot.weekday}, ${s.best_slot.hour}` : '',
    `Top hooks that worked: ${s.top_posts.slice(0, 4).map((p) => `“${p.hook}”`).join(' | ')}`,
  ].filter(Boolean).join('\n')
}

/** Suggested posting time (HH:MM, Dubai) from the best hour bucket. */
export function bestPostTime(ins: ClientInsights | null): string {
  const bucket = ins?.stats?.hours.find((g) => g.posts >= 2)?.key
  const map: Record<string, string> = { '00–06': '22:30', '06–10': '08:30', '10–13': '12:00', '13–16': '14:30', '16–19': '18:00', '19–22': '20:00', '22–24': '22:30' }
  return (bucket && map[bucket]) || '19:00'
}
