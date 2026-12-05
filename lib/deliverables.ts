/** What a task or content item delivers to the client — shared contract
 *  with the task-work branch (tasks.deliverable_type) and content_items.
 *  Keep in sync with supabase/migrations/20261206130000_client_experience.sql
 *  and the app's src/features/client/deliverables.ts. */
export const DELIVERABLE_TYPES = ['short_video', 'long_video', 'static_post', 'carousel', 'story', 'photo_shoot', 'other'] as const
export type DeliverableType = (typeof DELIVERABLE_TYPES)[number]

export const DELIVERABLE_LABEL: Record<DeliverableType, { one: string; many: string }> = {
  short_video: { one: 'short video', many: 'short videos' },
  long_video: { one: 'long video', many: 'long videos' },
  static_post: { one: 'static post', many: 'static posts' },
  carousel: { one: 'carousel', many: 'carousels' },
  story: { one: 'story', many: 'stories' },
  photo_shoot: { one: 'photo shoot', many: 'photo shoots' },
  other: { one: 'other deliverable', many: 'other deliverables' },
}

export const isDeliverableType = (v: unknown): v is DeliverableType =>
  typeof v === 'string' && (DELIVERABLE_TYPES as readonly string[]).includes(v)

/** "short videos" / "Short videos" — n decides singular/plural. */
export function deliverableLabel(type: string, n = 2, capital = false) {
  const l = isDeliverableType(type) ? DELIVERABLE_LABEL[type] : DELIVERABLE_LABEL.other
  const s = n === 1 ? l.one : l.many
  return capital ? s.charAt(0).toUpperCase() + s.slice(1) : s
}

export const CONTENT_PLATFORMS = ['instagram', 'tiktok', 'facebook', 'linkedin', 'youtube', 'x', 'snapchat', 'pinterest', 'website', 'other'] as const
export type ContentPlatform = (typeof CONTENT_PLATFORMS)[number]
export const PLATFORM_LABEL: Record<ContentPlatform, string> = {
  instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube',
  x: 'X', snapchat: 'Snapchat', pinterest: 'Pinterest', website: 'Website', other: 'Other',
}
export const isPlatform = (v: unknown): v is ContentPlatform =>
  typeof v === 'string' && (CONTENT_PLATFORMS as readonly string[]).includes(v)

export const MEDIA_TYPES = ['image', 'video', 'carousel', 'text'] as const
export type MediaType = (typeof MEDIA_TYPES)[number]
export const isMediaType = (v: unknown): v is MediaType =>
  typeof v === 'string' && (MEDIA_TYPES as readonly string[]).includes(v)

const IMAGE_RE = /\.(png|jpe?g|webp|gif|heic|avif)(\?|#|$)/i
const VIDEO_RE = /\.(mp4|mov|m4v|webm)(\?|#|$)/i
export const looksLikeImage = (url?: string | null) => !!url && IMAGE_RE.test(url)
export const looksLikeVideo = (url?: string | null) => !!url && VIDEO_RE.test(url)

export type MediaSlide = { url: string; kind: 'image' | 'video' | 'link' }

/** Every piece of media on a content item, in order: file_url first, then
 *  the extra carousel slides. */
export function contentMedia(item: { file_url?: string | null; media_urls?: unknown; media_type?: string | null }): MediaSlide[] {
  const extra = Array.isArray(item.media_urls) ? item.media_urls : []
  const urls = [item.file_url, ...extra.map((m: any) => (typeof m === 'string' ? m : m?.url))]
    .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
  const unique = Array.from(new Set(urls))
  return unique.map((url) => ({
    url,
    kind: looksLikeVideo(url) || (item.media_type === 'video' && unique.length === 1) ? 'video'
      : looksLikeImage(url) || item.media_type === 'image' || item.media_type === 'carousel' ? 'image' : 'link',
  }))
}

/** Clean + validate a media_urls body value: up to 20 https links. */
export function cleanMediaUrls(value: unknown): string[] | null {
  if (value == null) return []
  if (!Array.isArray(value)) return null
  const out = value.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean)
  if (out.length > 20 || out.some((u) => !/^https:\/\/\S+$/i.test(u) || u.length > 2000)) return null
  return out
}

/**
 * Calendar/media fields a staff member may set on a content item. Returns
 * only the keys present in `body` (so PATCH leaves the rest alone), or an
 * error message.
 */
export function cleanContentFields(body: Record<string, unknown>): { fields: Record<string, unknown> } | { error: string } {
  const f: Record<string, unknown> = {}
  if ('scheduled_for' in body) {
    const v = body.scheduled_for
    if (v === null || v === '') f.scheduled_for = null
    else if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) f.scheduled_for = new Date(v).toISOString()
    else return { error: 'Pick a valid post date' }
  }
  if ('platform' in body) {
    if (body.platform === null || body.platform === '') f.platform = null
    else if (isPlatform(body.platform)) f.platform = body.platform
    else return { error: 'Unknown platform' }
  }
  if ('deliverable_type' in body) {
    if (body.deliverable_type === null || body.deliverable_type === '') f.deliverable_type = null
    else if (isDeliverableType(body.deliverable_type)) f.deliverable_type = body.deliverable_type
    else return { error: 'Unknown deliverable type' }
  }
  if ('media_type' in body) {
    if (body.media_type === null || body.media_type === '') f.media_type = null
    else if (isMediaType(body.media_type)) f.media_type = body.media_type
    else return { error: 'Unknown media type' }
  }
  if ('media_urls' in body) {
    const urls = cleanMediaUrls(body.media_urls)
    if (!urls) return { error: 'Extra slides must be up to 20 https:// links' }
    f.media_urls = urls
  }
  if ('thumbnail_url' in body) {
    const v = typeof body.thumbnail_url === 'string' ? body.thumbnail_url.trim() : ''
    if (v && !/^https:\/\/\S+$/i.test(v)) return { error: 'Thumbnail must be an https:// link' }
    f.thumbnail_url = v || null
  }
  if ('task_id' in body) {
    const v = body.task_id
    if (v === null || v === '') f.task_id = null
    else if (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)) f.task_id = v
    else return { error: 'Invalid task' }
  }
  return { fields: f }
}
