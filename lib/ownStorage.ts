import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Links that point at OUR Supabase storage. Private objects are re-signed
 * (short-lived) so a browser can load them — Supabase storage sends CORS
 * headers, so signed/public URLs can be drawn onto a <canvas> without
 * tainting it. Links anywhere else are left alone (the caller decides
 * whether to try them).
 */
const storageBase = () => `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '')}/storage/v1/object/`

/** Buckets that are private (security audit, 2026-12): their files are only
 *  reachable through /api/storage/<bucket>/<path>, which checks the caller
 *  (session, or a signer / contractor ?token=) before handing out a
 *  5-minute signed link. Avatars stay public. */
export const PROTECTED_BUCKETS = ['receipts', 'signable-documents', 'client-reports', 'project-files'] as const
export type ProtectedBucket = (typeof PROTECTED_BUCKETS)[number]
export const isProtectedBucket = (b: string): b is ProtectedBucket => (PROTECTED_BUCKETS as readonly string[]).includes(b)

const appBase = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://www.m3m.ae').replace(/\/$/, '')
const PROXY_MARKER = '/api/storage/'

/** The stored link for a file in a private bucket. */
export function protectedFileUrl(bucket: ProtectedBucket, path: string) {
  return `${appBase()}${PROXY_MARKER}${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`
}

export function ownStorageRef(url: string | null | undefined): { bucket: string; path: string; isPublic: boolean } | null {
  if (!url) return null
  // Our own gatekeeper links (any host — old previews / localhost included).
  const at = url.indexOf(PROXY_MARKER)
  if (at !== -1 && /^(https?:\/\/[^/]+)?$/.test(url.slice(0, at))) {
    const m = /^([^/]+)\/(.+)$/.exec(url.slice(at + PROXY_MARKER.length).split('?')[0])
    if (!m || !isProtectedBucket(m[1])) return null
    try { return { bucket: m[1], path: decodeURIComponent(m[2]), isPublic: false } } catch { return null }
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return null
  const base = storageBase()
  if (!url.startsWith(base)) return null
  const rest = url.slice(base.length).split('?')[0]
  const m = /^(public|sign|authenticated)\/([^/]+)\/(.+)$/.exec(rest)
  if (!m) return null
  try {
    return { bucket: m[2], path: decodeURIComponent(m[3]), isPublic: m[1] === 'public' && !isProtectedBucket(m[2]) }
  } catch {
    return null
  }
}

/** url → a URL the browser can load: public links as they are, private
 *  ones freshly signed; anything not ours maps to itself with own=false. */
export async function resolveOwnUrls(db: SupabaseClient, urls: string[], seconds = 3600) {
  const out = new Map<string, { url: string; own: boolean }>()
  const byBucket = new Map<string, { url: string; path: string }[]>()
  for (const url of Array.from(new Set(urls.filter(Boolean)))) {
    const ref = ownStorageRef(url)
    if (!ref) { out.set(url, { url, own: false }); continue }
    if (ref.isPublic) { out.set(url, { url, own: true }); continue }
    byBucket.set(ref.bucket, [...(byBucket.get(ref.bucket) ?? []), { url, path: ref.path }])
  }
  for (const [bucket, items] of Array.from(byBucket.entries())) {
    const { data } = await db.storage.from(bucket).createSignedUrls(items.map((i) => i.path), seconds)
    const signed = new Map((data ?? []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]))
    for (const i of items) {
      const s = signed.get(i.path)
      if (s) out.set(i.url, { url: s, own: true })
    }
  }
  return out
}
