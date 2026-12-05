import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { COMPANY } from '@/lib/company'
import { addMonths, getPackageTracker, monthLabel, monthRange } from '@/lib/clientPackages'
import { getClientAdResults } from '@/lib/clientAdResults'
import { chunks } from '@/lib/cockpit/data'
import { contentMedia, looksLikeImage } from '@/lib/deliverables'
import { resolveOwnUrls } from '@/lib/ownStorage'
import { hasPermission } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { MANAGERS } from '@/lib/apiAuth'
import { notifyUsers } from '@/lib/notify'
import type { Role } from '@/lib/roles'

/**
 * Month-end client recap reels: a 30-second vertical video per client,
 * rendered for FREE in the staff member's browser (canvas → WebCodecs MP4,
 * or MediaRecorder as a fallback) and uploaded to the private `recap-reels`
 * bucket through a one-time signed upload link. Staff review it, then
 * "Share with client" shows it in the portal and the phone app.
 *
 * Media: our own storage links are re-signed (CORS-safe, so the browser can
 * draw them); other links are passed on marked `own: false` — the browser
 * tries them and silently skips anything it isn't allowed to draw.
 */

export const RECAP_BUCKET = 'recap-reels'
export const RECAP_PATH_RE = /^[0-9a-f-]{36}\/\d{4}-\d{2}-[a-f0-9]{8,16}\.(mp4|webm)$/

export type RecapMedia = {
  url: string
  kind: 'image' | 'video'
  own: boolean
  /** A still to use if the video can't be drawn. */
  fallback: string | null
  title: string
  platform: string | null
  deliverable: string | null
}

export type RecapStats = {
  delivered: number
  planned: number
  in_package: number
  lines: { label: string; delivered: number; quantity: number }[]
  extras: { label: string; delivered: number }[]
  approved: number
  first_time: number
  ads: { reach: number; leads: number; impressions: number; clicks: number } | null
}

export type RecapData = {
  client: { id: string; name: string }
  month: string
  month_label: string
  month_short: string
  next_month_label: string
  stats: RecapStats
  media: RecapMedia[]
}

const shortMonth = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/** Everything the reel shows for one client and month. `db` = service role,
 *  caller already gated to this client. */
export async function gatherRecapData(db: SupabaseClient, clientId: string, month: string): Promise<RecapData> {
  const { data: client } = await db.from('clients').select('*').eq('id', clientId).maybeSingle()
  if (!client) throw new Error('Client not found')
  const { from, to } = monthRange(month)

  const [tracker, contentRes, ads] = await Promise.all([
    getPackageTracker(db, clientId, month, { audience: 'client' }),
    db.from('content_items').select('id, title, platform, thumbnail_url, file_url, media_urls, media_type, deliverable_type, client_decided_at')
      .eq('client_id', clientId).eq('status', 'client_approved').gte('client_decided_at', from).lt('client_decided_at', to)
      .order('client_decided_at', { ascending: false }).limit(200),
    // Respect "hide ad results" for this client — the reel is for them.
    client.portal_show_ad_results === false ? Promise.resolve(null) : getClientAdResults(db, clientId, month).catch(() => null),
  ])
  const content = (contentRes.data ?? []) as any[]

  const pinned = new Set<string>()
  for (const chunk of chunks(content.map((c) => c.id))) {
    const { data } = await db.from('content_item_comments').select('content_item_id')
      .in('content_item_id', chunk).eq('author_kind', 'client').is('parent_id', null)
    for (const r of data ?? []) pinned.add(r.content_item_id)
  }

  // Best first: approved first time, then with media we can show, newest first.
  type Candidate = { item: any; main: string; kind: 'image' | 'video'; thumb: string | null; score: number }
  const candidates: Candidate[] = []
  for (const c of content) {
    const slides = contentMedia(c).filter((s) => /^https:\/\//i.test(s.url))
    const thumb = c.thumbnail_url && /^https:\/\//i.test(c.thumbnail_url) && looksLikeImage(c.thumbnail_url) ? c.thumbnail_url : null
    const visual = slides.find((s) => s.kind === 'video') ?? slides.find((s) => s.kind === 'image')
    const main = visual?.url ?? thumb
    if (!main) continue
    const kind: 'image' | 'video' = visual?.kind === 'video' ? 'video' : 'image'
    candidates.push({ item: c, main, kind, thumb: thumb && thumb !== main ? thumb : null, score: (pinned.has(c.id) ? 0 : 2) + (kind === 'video' ? 1 : 0) })
  }
  candidates.sort((a, b) => b.score - a.score || String(b.item.client_decided_at).localeCompare(String(a.item.client_decided_at)))
  const picked = candidates.slice(0, 8)
  const urls = await resolveOwnUrls(db, picked.flatMap((p) => [p.main, p.thumb].filter(Boolean) as string[]), 2 * 3600)

  const media: RecapMedia[] = picked.map((p) => ({
    url: urls.get(p.main)?.url ?? p.main,
    kind: p.kind,
    own: urls.get(p.main)?.own ?? false,
    fallback: p.thumb ? urls.get(p.thumb)?.url ?? p.thumb : null,
    title: String(p.item.title ?? '').slice(0, 90),
    platform: p.item.platform ?? null,
    deliverable: p.item.deliverable_type ?? null,
  }))

  const adsOut = ads && ads.has_data
    ? { reach: Math.round(ads.totals.reach), leads: Math.round(ads.totals.leads), impressions: Math.round(ads.totals.impressions), clicks: Math.round(ads.totals.clicks) }
    : null

  return {
    client: { id: clientId, name: client.company_name },
    month,
    month_label: monthLabel(month),
    month_short: shortMonth(month),
    next_month_label: new Date(`${addMonths(month, 1)}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
    stats: {
      delivered: tracker.totals.delivered,
      planned: tracker.totals.planned,
      in_package: tracker.totals.delivered_in_package,
      lines: tracker.lines.map((l) => ({ label: l.label, delivered: l.delivered, quantity: l.quantity })),
      extras: tracker.extras.map((e) => ({ label: e.label, delivered: e.delivered })),
      approved: content.length,
      first_time: content.filter((c) => !pinned.has(c.id)).length,
      ads: adsOut,
    },
    media,
  }
}

/** Share / un-share and delete: managers+, or anyone allowed to approve content. */
export async function canShareReels(db: SupabaseClient, userId: string, role: string) {
  if (isAdmin(role) || MANAGERS.includes(role as Role)) return true
  return hasPermission(db, userId, role, 'content.approve').catch(() => false)
}

export const reelFileName = (company: string, month: string, mime: string) =>
  `${company.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'Client'}-${month}-recap.${mime === 'video/mp4' ? 'mp4' : 'webm'}`

/** Signed links for one stored reel: play (inline) + download (attachment). */
export async function signedReelUrls(db: SupabaseClient, path: string, fileName: string, seconds = 3 * 3600) {
  const [play, download] = await Promise.all([
    db.storage.from(RECAP_BUCKET).createSignedUrl(path, seconds),
    db.storage.from(RECAP_BUCKET).createSignedUrl(path, seconds, { download: fileName }),
  ])
  return { url: play.data?.signedUrl ?? null, download_url: download.data?.signedUrl ?? null }
}

/** Tell the client's portal users their reel is ready (in-app + phone + a
 *  short branded email to the company address). */
export async function announceReelToClient(db: SupabaseClient, opts: { clientId: string; month: string; baseUrl: string }) {
  const [{ data: contacts }, { data: client }] = await Promise.all([
    db.from('client_contacts').select('user_id').eq('client_id', opts.clientId),
    db.from('clients').select('company_name, email, contact_person').eq('id', opts.clientId).maybeSingle(),
  ])
  const label = monthLabel(opts.month)
  await notifyUsers(db, {
    userIds: (contacts ?? []).map((c: any) => c.user_id),
    title: `Your ${label} recap is ready`,
    body: 'A 30-second look back at the month — watch it, download it or share it.',
    href: '/portal/recaps', category: 'content_review', email: false,
  }).catch(() => [])

  if (process.env.RESEND_API_KEY && client?.email) {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const resend = new Resend(process.env.RESEND_API_KEY)
    await resend.emails.send({
      from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'hello@m3m.ae'}>`,
      to: client.email,
      subject: `Your ${label} recap reel`,
      html: `<!DOCTYPE html><html><body style="font-family:Inter,Arial,sans-serif;background:#f5f2ec;margin:0;">
<div style="max-width:520px;margin:32px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08);">
  <div style="background:#6E1318;padding:28px 32px;"><p style="color:#F3EEE6;margin:0;font-size:12px;letter-spacing:.2em;text-transform:uppercase;">${esc(COMPANY.name)}</p>
  <h1 style="color:#fff;margin:8px 0 0;font-family:Georgia,serif;font-weight:500;font-size:26px;">${esc(label)}, in 30 seconds</h1></div>
  <div style="padding:24px 32px;font-size:14px;line-height:1.6;color:#1a1a1a;">
    <p style="margin:0 0 12px;">Dear ${esc(client.contact_person || client.company_name || '')},</p>
    <p style="margin:0 0 18px;color:#555;">Your monthly recap reel is ready — the month’s best work and results in one short vertical video, ready to watch, download or share.</p>
    <p><a href="${opts.baseUrl}/portal/recaps" style="display:inline-block;background:#6E1318;color:#fff;text-decoration:none;padding:11px 22px;border-radius:8px;font-weight:600;">Watch your recap →</a></p>
  </div>
</div></body></html>`,
    }).catch(() => {})
  }
}
