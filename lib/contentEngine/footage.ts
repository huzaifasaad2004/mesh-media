import type { SupabaseClient } from '@supabase/supabase-js'
import { generateEmbedding, toVectorLiteral } from '@/lib/ai/embeddings'
import { geminiJson, clip, clipList } from '@/lib/contentEngine/ai'
import { ownStorageRef, protectedFileUrl } from '@/lib/ownStorage'
import { serviceRole } from '@/lib/apiAuth'

/**
 * "Find footage": every image / video in Files (project-files bucket) and
 * the main media of each content item is described by Gemini vision
 * (scene, place, time of day, shot type, people, brand) and embedded, so
 * staff can type "the Moise store at night, drone shot" and get matches.
 *
 * Tagging runs in small batches (free-tier friendly): the daily cron
 * backfills, and opening Find footage nudges a few more along. Search runs
 * on the CALLER's RLS client, so results only include media they could
 * already open (files / content_items policies apply via media_tags RLS).
 */

const BUCKET = 'project-files'
const MAX_BYTES = 18 * 1024 * 1024 // Gemini inline limit is 20 MB per request
const IMAGE_MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' }
const VIDEO_MIME: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp' }
export const MEDIA_EXTS = [...Object.keys(IMAGE_MIME), ...Object.keys(VIDEO_MIME)]

const extOf = (s: string | null | undefined) => (s ?? '').split(/[?#]/)[0].split('.').pop()?.toLowerCase() ?? ''
const kindOfExt = (ext: string): 'image' | 'video' | null => (IMAGE_MIME[ext] ? 'image' : VIDEO_MIME[ext] ? 'video' : null)

/** Link for a file in the (private) project-files bucket — opens via the /api/storage gatekeeper. */
export const publicFileUrl = (path: string) => protectedFileUrl(BUCKET, path)

/** Only fetch plain public https media — never internal / IP-literal hosts. */
function safeRemote(url: string) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:') return false
    const h = u.hostname.toLowerCase()
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^[\d.]+$/.test(h) || h.includes(':')) return false
    if (/(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$|dropbox\.com$|wetransfer\.com$/.test(h)) return false
    return true
  } catch {
    return false
  }
}

async function fetchMedia(url: string): Promise<{ data: string; mime: string } | { skip: string }> {
  // Our own storage (private buckets): sign it server-side instead of fetching the gatekeeper.
  const own = ownStorageRef(url)
  if (own) {
    const { data } = await serviceRole().storage.from(own.bucket).createSignedUrl(own.path, 300)
    if (!data?.signedUrl) return { skip: 'File not found in storage' }
    url = data.signedUrl
  }
  if (!safeRemote(url)) return { skip: 'Not a direct media link (Drive / private link) — can’t look inside it' }
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) return { skip: `Couldn’t download it (HTTP ${res.status})` }
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len && len > MAX_BYTES) return { skip: 'Too large to analyse (over 18 MB)' }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.byteLength > MAX_BYTES) return { skip: 'Too large to analyse (over 18 MB)' }
  const ext = extOf(url)
  const mime = type.startsWith('image/') || type.startsWith('video/') ? (type === 'image/jpg' ? 'image/jpeg' : type) : IMAGE_MIME[ext] ?? VIDEO_MIME[ext] ?? ''
  if (!mime || (!Object.values(IMAGE_MIME).includes(mime) && !Object.values(VIDEO_MIME).includes(mime) && mime !== 'video/mov')) return { skip: `Unsupported type (${type || ext || 'unknown'})` }
  return { data: buf.toString('base64'), mime: mime === 'video/mov' ? 'video/quicktime' : mime }
}

type Tags = { description: string; scene: string; place: string; time_of_day: string; shot_type: string; people: string; brand: string; tags: string[] }

async function describe(media: { data: string; mime: string }, ctx: { kind: 'image' | 'video'; name: string; client: string | null }): Promise<Tags> {
  const out = await geminiJson<Partial<Tags>>({
    system: 'You catalogue footage for a creative agency in the UAE so the team can find it later by describing it in their own words. Be concrete and factual about what is visible; do not guess names of people. Recognise well-known UAE landmarks and areas when clearly visible (e.g. Burj Khalifa, Dubai Marina, Louvre Abu Dhabi, Corniche, desert dunes).',
    prompt: `Describe this ${ctx.kind}. File name: "${ctx.name}".${ctx.client ? ` It belongs to the client "${ctx.client}" — note their brand / store / products if visible.` : ''}
Fields:
- description: 1–2 sentences, what a person searching would say.
- scene: the setting in a few words (e.g. "retail store interior", "rooftop terrace", "desert", "office meeting").
- place: recognisable place / landmark / city if clear, else "".
- time_of_day: one of day, night, golden hour, sunrise, sunset, blue hour, indoor, unknown.
- shot_type: e.g. drone / aerial, wide, medium, close-up, macro, POV, top-down, handheld, tracking, timelapse, slow-motion, talking head, product shot, flat lay, portrait.
- people: who is visible (count, rough description, what they do) or "none".
- brand: visible brand names, logos, store names or products, else "".
- tags: 8–15 lowercase search keywords (objects, mood, colours, activities, camera move).`,
    media: [{ mime_type: media.mime, data: media.data }],
    schema: {
      type: 'object',
      properties: {
        description: { type: 'string' }, scene: { type: 'string' }, place: { type: 'string' },
        time_of_day: { type: 'string', enum: ['day', 'night', 'golden hour', 'sunrise', 'sunset', 'blue hour', 'indoor', 'unknown'] },
        shot_type: { type: 'string' }, people: { type: 'string' }, brand: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['description', 'scene', 'time_of_day', 'shot_type', 'people', 'tags'],
    },
    temperature: 0.2,
    maxOutputTokens: 1024,
  })
  return {
    description: clip(out.description, 600),
    scene: clip(out.scene, 120),
    place: clip(out.place, 120),
    time_of_day: clip(out.time_of_day, 30) || 'unknown',
    shot_type: clip(out.shot_type, 80),
    people: clip(out.people, 200),
    brand: clip(out.brand, 200),
    tags: clipList(out.tags, 15, 40).map((t) => t.toLowerCase()),
  }
}

type Candidate =
  | { source: 'file'; id: string; name: string; url: string | null; skip?: string; kind: 'image' | 'video' | null; client_id: string | null; project_id: string | null; thumbnail_url: string | null }
  | { source: 'content_item'; id: string; name: string; url: string | null; skip?: string; kind: 'image' | 'video' | null; client_id: string | null; project_id: string | null; thumbnail_url: string | null }

/** Untagged media, newest first. */
async function candidates(db: SupabaseClient, limit: number, clientId?: string | null): Promise<Candidate[]> {
  const out: Candidate[] = []

  // Files: page through newest files, skip ones already in media_tags.
  for (let page = 0; page < 6 && out.length < limit; page++) {
    let q = db.from('files').select('id, name, storage_path, drive_url, file_type, client_id, project_id')
      .order('created_at', { ascending: false }).range(page * 300, page * 300 + 299)
    if (clientId) q = q.eq('client_id', clientId)
    const { data: files } = await q
    if (!files?.length) break
    const media = files.filter((f: any) => {
      const ext = (f.file_type || extOf(f.storage_path) || extOf(f.name) || '').toLowerCase()
      return MEDIA_EXTS.includes(ext) || (f.drive_url && MEDIA_EXTS.includes(extOf(f.name)))
    })
    if (!media.length) continue
    const { data: done } = await db.from('media_tags').select('file_id').in('file_id', media.map((f: any) => f.id))
    const seen = new Set((done ?? []).map((r: any) => r.file_id))
    for (const f of media as any[]) {
      if (seen.has(f.id) || out.length >= limit) continue
      const ext = (f.file_type || extOf(f.storage_path) || extOf(f.name)).toLowerCase()
      out.push({
        source: 'file', id: f.id, name: f.name, kind: kindOfExt(ext), client_id: f.client_id, project_id: f.project_id, thumbnail_url: null,
        url: f.storage_path ? publicFileUrl(f.storage_path) : null,
        ...(f.storage_path ? {} : { skip: 'Drive link — Gemini can’t open private Drive files' }),
      })
    }
    if (files.length < 300) break
  }

  // Content items: main media (file_url or first slide), thumbnail as fallback.
  if (out.length < limit) {
    let q = db.from('content_items').select('id, title, file_url, media_urls, thumbnail_url, media_type, client_id, project_id')
      .neq('status', 'planned').order('created_at', { ascending: false }).limit(400)
    if (clientId) q = q.eq('client_id', clientId)
    const { data: items } = await q
    const withMedia = (items ?? []).filter((i: any) => i.file_url || i.thumbnail_url || (Array.isArray(i.media_urls) && i.media_urls.length))
    if (withMedia.length) {
      const { data: done } = await db.from('media_tags').select('content_item_id').in('content_item_id', withMedia.map((i: any) => i.id))
      const seen = new Set((done ?? []).map((r: any) => r.content_item_id))
      for (const i of withMedia as any[]) {
        if (seen.has(i.id) || out.length >= limit) continue
        const first = [i.file_url, ...(Array.isArray(i.media_urls) ? i.media_urls : [])].find((u: unknown) => typeof u === 'string' && /^https:\/\//i.test(u)) ?? null
        const ext = extOf(first)
        const kind = kindOfExt(ext) ?? (i.media_type === 'video' ? 'video' : i.media_type === 'image' || i.media_type === 'carousel' ? 'image' : null)
        out.push({ source: 'content_item', id: i.id, name: i.title, url: first ?? i.thumbnail_url ?? null, kind, client_id: i.client_id, project_id: i.project_id, thumbnail_url: i.thumbnail_url ?? null })
      }
    }
  }
  return out.slice(0, limit)
}

async function clientNames(db: SupabaseClient, ids: (string | null)[]) {
  const list = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (!list.length) return new Map<string, string>()
  const { data } = await db.from('clients').select('id, company_name').in('id', list)
  return new Map((data ?? []).map((c: any) => [c.id, c.company_name as string]))
}

/** Tags one piece of media and stores the result (never throws). */
async function tagOne(db: SupabaseClient, c: Candidate, clientName: string | null, attempts: number): Promise<'tagged' | 'skipped' | 'error'> {
  const base = {
    source: c.source,
    file_id: c.source === 'file' ? c.id : null,
    content_item_id: c.source === 'content_item' ? c.id : null,
    client_id: c.client_id, project_id: c.project_id, title: c.name.slice(0, 200), kind: c.kind,
    media_url: c.url, thumbnail_url: c.thumbnail_url ?? (c.kind === 'image' ? c.url : null),
  }
  const conflict = c.source === 'file' ? 'file_id' : 'content_item_id'
  const save = (row: Record<string, unknown>) => db.from('media_tags').upsert({ ...base, ...row }, { onConflict: conflict })

  if (c.skip || !c.url) {
    await save({ status: 'skipped', error: c.skip ?? 'No media to look at', attempts })
    return 'skipped'
  }
  try {
    let media = await fetchMedia(c.url)
    // A video too big to send: fall back to its thumbnail image.
    if ('skip' in media && c.kind === 'video' && c.thumbnail_url && c.thumbnail_url !== c.url) media = await fetchMedia(c.thumbnail_url)
    if ('skip' in media) {
      await save({ status: 'skipped', error: media.skip, attempts })
      return 'skipped'
    }
    const kind: 'image' | 'video' = media.mime.startsWith('video/') ? 'video' : 'image'
    const t = await describe(media, { kind, name: c.name, client: clientName })
    const searchText = [c.name, clientName, t.description, t.scene, t.place, t.time_of_day, t.shot_type, t.people, t.brand, t.tags.join(' ')].filter(Boolean).join(' | ').slice(0, 4000)
    let embedding: string | null = null
    try {
      embedding = toVectorLiteral(await generateEmbedding(searchText))
    } catch {
      embedding = null // keyword search still finds it
    }
    await save({
      ...t, kind, search_text: searchText, embedding, status: 'tagged', error: null, attempts, tagged_at: new Date().toISOString(),
      // Images double as their own thumbnail.
      thumbnail_url: c.thumbnail_url ?? (kind === 'image' ? c.url : null),
    })
    return 'tagged'
  } catch (e) {
    await save({ status: 'error', error: (e instanceof Error ? e.message : 'Tagging failed').slice(0, 300), attempts })
    return 'error'
  }
}

/** Tags up to `limit` pieces of media (errors are retried up to 3 times). */
export async function tagBatch(db: SupabaseClient, opts: { limit: number; clientId?: string | null; delayMs?: number }) {
  const result = { tagged: 0, skipped: 0, errors: 0, remaining: 0 }
  const fresh = await candidates(db, opts.limit, opts.clientId)

  // Retry earlier failures with what's left of the batch.
  let retries: Candidate[] = []
  if (fresh.length < opts.limit) {
    let q = db.from('media_tags').select('source, file_id, content_item_id, client_id, project_id, title, kind, media_url, thumbnail_url, attempts')
      .eq('status', 'error').lt('attempts', 3).order('updated_at').limit(opts.limit - fresh.length)
    if (opts.clientId) q = q.eq('client_id', opts.clientId)
    const { data } = await q
    retries = (data ?? []).map((r: any) => ({
      source: r.source, id: r.file_id ?? r.content_item_id, name: r.title ?? 'Media', url: r.media_url, kind: r.kind,
      client_id: r.client_id, project_id: r.project_id, thumbnail_url: r.thumbnail_url, attempts: r.attempts,
    })) as Candidate[]
  }
  const all = [...fresh, ...retries]
  const names = await clientNames(db, all.map((c) => c.client_id))
  for (let i = 0; i < all.length; i++) {
    const c = all[i]
    const prior = (c as any).attempts ?? 0
    const r = await tagOne(db, c, c.client_id ? names.get(c.client_id) ?? null : null, prior + 1)
    if (r === 'tagged') result.tagged++
    else if (r === 'skipped') result.skipped++
    else result.errors++
    if (i < all.length - 1 && r !== 'skipped') await new Promise((res) => setTimeout(res, opts.delayMs ?? 1500))
  }
  result.remaining = (await candidates(db, 1, opts.clientId)).length
  return result
}

/** Re-tag one file / content item now (e.g. right after upload). */
export async function tagNow(db: SupabaseClient, ref: { file_id?: string | null; content_item_id?: string | null }) {
  if (ref.file_id) await db.from('media_tags').delete().eq('file_id', ref.file_id)
  if (ref.content_item_id) await db.from('media_tags').delete().eq('content_item_id', ref.content_item_id)
  const all = await candidates(db, 400)
  const c = all.find((x) => x.id === (ref.file_id ?? ref.content_item_id))
  if (!c) return 'not_media' as const
  const names = await clientNames(db, [c.client_id])
  return tagOne(db, c, c.client_id ? names.get(c.client_id) ?? null : null, 1)
}

/* ───────────────────────── search ───────────────────────── */

export type FootageHit = {
  id: string
  source: 'file' | 'content_item'
  file_id: string | null
  content_item_id: string | null
  client_id: string | null
  client_name: string | null
  title: string | null
  kind: 'image' | 'video' | null
  thumbnail_url: string | null
  media_url: string | null
  open_url: string
  description: string | null
  scene: string | null
  place: string | null
  time_of_day: string | null
  shot_type: string | null
  people: string | null
  brand: string | null
  tags: string[]
  score: number
}

const COLS = 'id, source, file_id, content_item_id, client_id, title, kind, thumbnail_url, media_url, description, scene, place, time_of_day, shot_type, people, brand, tags, tagged_at, client:clients(company_name)'
const STOP = new Set(['the', 'and', 'with', 'for', 'from', 'shot', 'shots', 'video', 'videos', 'photo', 'photos', 'image', 'images', 'footage', 'clip', 'clips', 'of', 'at', 'in', 'on', 'a', 'an', 'some', 'any', 'our', 'that', 'this', 'show', 'find', 'me'])

const words = (q: string) => Array.from(new Set(q.toLowerCase().replace(/[^a-z0-9؀-ۿ\s-]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)))).slice(0, 8)

function toHit(r: any, score: number): FootageHit {
  return {
    id: r.id, source: r.source, file_id: r.file_id, content_item_id: r.content_item_id, client_id: r.client_id,
    client_name: (Array.isArray(r.client) ? r.client[0] : r.client)?.company_name ?? null,
    title: r.title, kind: r.kind, thumbnail_url: r.thumbnail_url, media_url: r.media_url,
    open_url: r.source === 'file' ? `/api/files/${r.file_id}/download` : `/content?item=${r.content_item_id}`,
    description: r.description, scene: r.scene, place: r.place, time_of_day: r.time_of_day, shot_type: r.shot_type,
    people: r.people, brand: r.brand, tags: Array.isArray(r.tags) ? r.tags : [], score: Math.round(score * 100) / 100,
  }
}

/**
 * Hybrid search on the caller's RLS client: meaning (embedding similarity)
 * + words (keyword match on the tags). Works on words alone if embeddings
 * are unavailable.
 */
export async function searchFootage(rls: SupabaseClient, query: string, opts: { clientId?: string | null; kind?: 'image' | 'video' | null; limit?: number } = {}): Promise<{ hits: FootageHit[]; mode: 'semantic' | 'keyword' | 'recent' }> {
  const limit = Math.min(Math.max(opts.limit ?? 24, 1), 60)
  const q = query.trim().slice(0, 200)
  const scope = (b: any) => {
    let x = b.eq('status', 'tagged')
    if (opts.clientId) x = x.eq('client_id', opts.clientId)
    if (opts.kind) x = x.eq('kind', opts.kind)
    return x
  }
  if (!q) {
    const { data } = await scope(rls.from('media_tags').select(COLS)).order('tagged_at', { ascending: false }).limit(limit)
    return { hits: (data ?? []).map((r: any) => toHit(r, 0)), mode: 'recent' }
  }

  const scores = new Map<string, { sim: number; kw: number }>()
  let semantic = false
  try {
    const vec = await generateEmbedding(q)
    const { data, error } = await rls.rpc('match_media_tags', { query_embedding: toVectorLiteral(vec), match_count: 60, filter_client: opts.clientId ?? null })
    if (!error) {
      semantic = true
      for (const r of (data ?? []) as { id: string; similarity: number }[]) scores.set(r.id, { sim: Number(r.similarity) || 0, kw: 0 })
    }
  } catch {
    // fall through to keywords
  }

  const ws = words(q)
  const rows = new Map<string, any>()
  if (ws.length) {
    const { data } = await scope(rls.from('media_tags').select(`${COLS}, search_text`)).or(ws.map((w) => `search_text.ilike.%${w}%`).join(',')).limit(150)
    for (const r of (data ?? []) as any[]) {
      const text = String(r.search_text ?? '').toLowerCase()
      const kw = ws.filter((w) => text.includes(w)).length / ws.length
      scores.set(r.id, { sim: scores.get(r.id)?.sim ?? 0, kw })
      rows.set(r.id, r)
    }
  }

  const missing = Array.from(scores.keys()).filter((id) => !rows.has(id))
  if (missing.length) {
    const { data } = await scope(rls.from('media_tags').select(COLS)).in('id', missing.slice(0, 100))
    for (const r of (data ?? []) as any[]) rows.set(r.id, r)
  }

  const ranked = Array.from(scores.entries())
    .filter(([id]) => rows.has(id))
    // Weak semantic-only matches (no shared words, low similarity) are noise.
    .filter(([, s]) => s.kw > 0 || s.sim >= 0.55)
    .map(([id, s]) => ({ id, score: semantic ? s.sim * 0.7 + s.kw * 0.3 : s.kw }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
  return { hits: ranked.map((r) => toHit(rows.get(r.id), r.score)), mode: semantic ? 'semantic' : 'keyword' }
}

/** "312 of 340 indexed" — on the caller's RLS client. */
export async function footageCounts(rls: SupabaseClient) {
  const count = async (status: string) => (await rls.from('media_tags').select('id', { count: 'exact', head: true }).eq('status', status)).count ?? 0
  const [tagged, skipped, errors] = await Promise.all([count('tagged'), count('skipped'), count('error')])
  return { tagged, skipped, errors }
}
