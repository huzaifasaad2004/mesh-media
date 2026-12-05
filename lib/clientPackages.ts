import type { SupabaseClient } from '@supabase/supabase-js'
import { DELIVERABLE_TYPES, deliverableLabel, isDeliverableType, type DeliverableType } from '@/lib/deliverables'

/**
 * Monthly package tracker — "This month: 28 of 40 short videos delivered".
 *
 * Counts, for one client and one calendar month (Asia/Dubai):
 *   • tasks marked done that month with a deliverable_type — TEAM-visibility
 *     tasks only (private / managers-only tasks never count and never leak);
 *   • content items the client approved that month with a deliverable_type.
 * A content item linked to a task (content_items.task_id) counts once, as
 * the content item (it has the artwork).
 *
 * `db` must be a service-role client and the caller must already have been
 * gated (requirePortalClient / requireStaffForClient) for `clientId`.
 * Also the helper Aether can call: see packageTrackerSummary().
 */

export type PackageItem = { deliverable_type: DeliverableType; quantity: number; unit_price: number | null }
export type ClientPackage = {
  id: string
  client_id: string
  name: string
  starts_month: string
  ends_month: string | null
  monthly_fee: number | null
  currency: string
  items: PackageItem[]
  notes: string | null
  created_at?: string
  updated_at?: string
}

export type DeliveredItem = {
  kind: 'content' | 'task'
  id: string
  title: string
  deliverable_type: DeliverableType
  delivered_at: string
  thumbnail_url: string | null
  file_url: string | null
  platform: string | null
}

export type PackageLine = { deliverable_type: DeliverableType; label: string; quantity: number; delivered: number; unit_price?: number | null }

export type PackageTracker = {
  client_id: string
  month: string
  month_label: string
  is_current_month: boolean
  package: { id: string; name: string; starts_month: string; ends_month: string | null; monthly_fee?: number | null; currency: string; notes?: string | null } | null
  lines: PackageLine[]
  /** Delivered types the package doesn't include (bonus work). */
  extras: { deliverable_type: DeliverableType; label: string; delivered: number }[]
  totals: { planned: number; delivered: number; delivered_in_package: number }
  delivered: DeliveredItem[]
  generated_at: string
}

/** First day of a 'YYYY-MM' month. */
export const monthStart = (month: string) => `${month}-01`
export function addMonths(month: string, delta: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
export const monthLabel = (month: string) =>
  new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Month bounds as Dubai-midnight instants (UTC+4, no DST), in plain UTC
 *  ISO form (no '+' or milliseconds) so they are safe inside or() filters. */
export function monthRange(month: string) {
  const utc = (m: string) => new Date(`${m}-01T00:00:00+04:00`).toISOString().replace(/\.\d{3}Z$/, 'Z')
  return { from: utc(month), to: utc(addMonths(month, 1)) }
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)

/** Validate + normalise package items from a request body. */
export function cleanPackageItems(value: unknown): PackageItem[] | null {
  if (!Array.isArray(value) || value.length > 20) return null
  const out: PackageItem[] = []
  for (const raw of value) {
    const type = (raw as any)?.deliverable_type
    const quantity = Math.round(Number((raw as any)?.quantity))
    const price = num((raw as any)?.unit_price)
    if (!isDeliverableType(type) || !Number.isFinite(quantity) || quantity < 1 || quantity > 10000) return null
    if (price !== null && (price < 0 || price > 10_000_000)) return null
    if (out.some((i) => i.deliverable_type === type)) return null // one line per type
    out.push({ deliverable_type: type, quantity, unit_price: price === null ? null : Math.round(price * 100) / 100 })
  }
  return out
}

function normalisePackage(row: any): ClientPackage {
  return {
    ...row,
    monthly_fee: num(row.monthly_fee),
    items: (Array.isArray(row.items) ? row.items : [])
      .filter((i: any) => isDeliverableType(i?.deliverable_type) && Number(i?.quantity) > 0)
      .map((i: any) => ({ deliverable_type: i.deliverable_type, quantity: Number(i.quantity), unit_price: num(i.unit_price) })),
  }
}

/** All package periods for a client, newest first. */
export async function listClientPackages(db: SupabaseClient, clientId: string): Promise<ClientPackage[]> {
  const { data, error } = await db.from('client_packages').select('*').eq('client_id', clientId).order('starts_month', { ascending: false })
  if (error) throw new Error(error.message)
  return (data ?? []).map(normalisePackage)
}

/** The package in effect for a month (latest start that covers it). */
export function packageForMonth(packages: ClientPackage[], month: string) {
  const first = monthStart(month)
  return packages
    .filter((p) => p.starts_month <= first && (!p.ends_month || p.ends_month >= first))
    .sort((a, b) => b.starts_month.localeCompare(a.starts_month))[0] ?? null
}

export async function getPackageTracker(
  db: SupabaseClient,
  clientId: string,
  month: string,
  opts: { audience: 'client' | 'staff'; includeFinance?: boolean } = { audience: 'staff' },
): Promise<PackageTracker> {
  const { from, to } = monthRange(month)
  const packages = await listClientPackages(db, clientId).catch(() => [] as ClientPackage[])
  const pkg = packageForMonth(packages, month)

  // Done tasks — team visibility only. completed_at is stamped by the
  // 20261206 trigger; older done tasks fall back to updated_at.
  const taskCols = 'id, title, deliverable_type, completed_at, updated_at'
  let tasksRes: { data: any[] | null; error: any } = await db.from('tasks').select(taskCols)
    .eq('client_id', clientId).eq('status', 'done').eq('visibility', 'team').not('deliverable_type', 'is', null)
    .or(`and(completed_at.gte.${from},completed_at.lt.${to}),and(completed_at.is.null,updated_at.gte.${from},updated_at.lt.${to})`)
    .limit(2000)
  if (tasksRes.error) {
    // Before the migration (no completed_at / deliverable_type) there is nothing to count.
    tasksRes = { data: [], error: null }
  }

  const contentCols = 'id, title, deliverable_type, client_decided_at, updated_at, thumbnail_url, file_url, platform, task_id, media_urls'
  const [contentRes, linkedRes] = await Promise.all([
    db.from('content_items').select(contentCols)
      .eq('client_id', clientId).eq('status', 'client_approved').not('deliverable_type', 'is', null)
      .gte('client_decided_at', from).lt('client_decided_at', to)
      .order('client_decided_at', { ascending: false }).limit(2000),
    db.from('content_items').select('task_id').eq('client_id', clientId).eq('status', 'client_approved').not('task_id', 'is', null).limit(5000),
  ])
  const content = contentRes.error ? [] : contentRes.data ?? []
  const linkedTaskIds = new Set((linkedRes.error ? [] : linkedRes.data ?? []).map((r: any) => r.task_id))

  const delivered: DeliveredItem[] = []
  for (const c of content as any[]) {
    if (!isDeliverableType(c.deliverable_type)) continue
    const firstExtra = Array.isArray(c.media_urls) ? c.media_urls.find((u: unknown) => typeof u === 'string') : null
    delivered.push({
      kind: 'content', id: c.id, title: c.title, deliverable_type: c.deliverable_type,
      delivered_at: c.client_decided_at ?? c.updated_at,
      thumbnail_url: c.thumbnail_url ?? null, file_url: c.file_url ?? firstExtra ?? null, platform: c.platform ?? null,
    })
  }
  for (const t of (tasksRes.data ?? []) as any[]) {
    if (!isDeliverableType(t.deliverable_type) || linkedTaskIds.has(t.id)) continue
    delivered.push({
      kind: 'task', id: t.id,
      // Clients never see internal task titles — only what was delivered.
      title: opts.audience === 'client' ? deliverableLabel(t.deliverable_type, 1, true) : t.title,
      deliverable_type: t.deliverable_type, delivered_at: t.completed_at ?? t.updated_at,
      thumbnail_url: null, file_url: null, platform: null,
    })
  }
  delivered.sort((a, b) => b.delivered_at.localeCompare(a.delivered_at))

  const counts = new Map<DeliverableType, number>()
  for (const d of delivered) counts.set(d.deliverable_type, (counts.get(d.deliverable_type) ?? 0) + 1)

  const lines: PackageLine[] = (pkg?.items ?? []).map((i) => ({
    deliverable_type: i.deliverable_type,
    label: deliverableLabel(i.deliverable_type, i.quantity),
    quantity: i.quantity,
    delivered: counts.get(i.deliverable_type) ?? 0,
    ...(opts.includeFinance ? { unit_price: i.unit_price } : {}),
  }))
  const inPackage = new Set(lines.map((l) => l.deliverable_type))
  const extras = DELIVERABLE_TYPES.filter((t) => !inPackage.has(t) && (counts.get(t) ?? 0) > 0)
    .map((t) => ({ deliverable_type: t, label: deliverableLabel(t, counts.get(t) ?? 0), delivered: counts.get(t) ?? 0 }))

  const nowMonth = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7)
  return {
    client_id: clientId,
    month,
    month_label: monthLabel(month),
    is_current_month: month === nowMonth,
    package: pkg
      ? {
          id: pkg.id, name: pkg.name, starts_month: pkg.starts_month, ends_month: pkg.ends_month, currency: pkg.currency,
          ...(opts.includeFinance ? { monthly_fee: pkg.monthly_fee } : {}),
          ...(opts.audience === 'staff' ? { notes: pkg.notes } : {}),
        }
      : null,
    lines,
    extras,
    totals: {
      planned: lines.reduce((s, l) => s + l.quantity, 0),
      delivered: delivered.length,
      delivered_in_package: lines.reduce((s, l) => s + Math.min(l.delivered, l.quantity), 0),
    },
    // A busy month can have hundreds; the list shows the latest 60.
    delivered: delivered.slice(0, 60),
    generated_at: new Date().toISOString(),
  }
}

/** One plain sentence, e.g. for Aether: "December 2026 — 28 of 40 short
 *  videos and 1 of 2 long videos delivered." */
export function packageTrackerSummary(t: PackageTracker, companyName?: string) {
  const who = companyName ? `${companyName}, ` : ''
  if (!t.package) {
    return t.totals.delivered
      ? `${who}${t.month_label}: no package set up; ${t.totals.delivered} deliverables completed.`
      : `${who}${t.month_label}: no package set up and nothing delivered yet.`
  }
  const parts = t.lines.map((l) => `${l.delivered} of ${l.quantity} ${l.label}`)
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'nothing'
  const extra = t.extras.length ? ` Also delivered: ${t.extras.map((e) => `${e.delivered} ${e.label}`).join(', ')}.` : ''
  return `${who}${t.month_label} — ${list} delivered.${extra}`
}
