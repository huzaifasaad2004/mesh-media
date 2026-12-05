import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers, staffIds } from '@/lib/notify'
import { fillTemplate, FALLBACK_TEMPLATE, normalizePhone, pickTemplate, waLink, type WaTemplate } from '@/lib/salesContact'
import { startLeadLiveActivities } from '@/lib/apns'

/**
 * Speed-to-lead. A new ad lead "rings" its owner (urgent push with Call /
 * WhatsApp / Snooze 5m buttons), again every 5 minutes until someone contacts
 * it (3 pings in all), and after 15 minutes uncontacted the owner, admins and
 * managers are told. "Contacted" = a call / WhatsApp / email / meeting logged
 * or the stage or status moved (DB trigger sets leads.first_contacted_at —
 * supabase/migrations/20261206140000_sales_speed.sql).
 *
 * The every-minute check runs from Supabase pg_cron (only when a lead is
 * waiting) → /api/cron/lead-alerts → runLeadAlerts().
 */

export const RING_EVERY_MIN = 5
export const MAX_RINGS = 3
export const ESCALATE_AFTER_MIN = 15
export const SNOOZE_MIN = 5
const ESCALATE_TO = ['owner', 'admin', 'manager']

type LeadLite = {
  id: string; company_name: string; contact_name: string | null; phone: string | null; email: string | null
  assigned_to: string | null; ad_details: any; source: string | null
}

const displayName = (l: LeadLite) => l.contact_name?.trim() || l.company_name
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60000))

async function templates(db: SupabaseClient) {
  const { data } = await db.from('whatsapp_templates').select('id, name, language, body, is_default, position').order('position')
  return (data ?? []) as WaTemplate[]
}

/** Push extras so the phone's Call / WhatsApp buttons work without a lookup. */
async function pushData(db: SupabaseClient, l: LeadLite, ownerName: string | null) {
  const vars = { contact_name: l.contact_name, company_name: l.company_name, campaign: l.ad_details?.campaign_name, ad: l.ad_details?.ad_name, my_name: ownerName }
  const tpl = pickTemplate(await templates(db).catch(() => []), vars) ?? FALLBACK_TEMPLATE
  const phone = normalizePhone(l.phone)
  return {
    leadId: l.id,
    ...(phone ? { phone: `+${phone}`, wa: waLink(phone, fillTemplate(tpl.body, vars)) } : {}),
    ...(l.email ? { email: l.email } : {}),
  }
}

async function recipientsFor(db: SupabaseClient, l: LeadLite) {
  return l.assigned_to ? [l.assigned_to] : staffIds(db, ESCALATE_TO)
}

async function ownerName(db: SupabaseClient, id: string | null) {
  if (!id) return null
  const { data } = await db.from('profiles').select('full_name').eq('id', id).maybeSingle()
  return (data?.full_name as string | null) ?? null
}

/** Ring #n for a lead (n = 1 for the very first alert). `startedAt` = when
 *  the 15-minute clock started (ring_started_at). */
async function ring(db: SupabaseClient, l: LeadLite, n: number, platformLabel: string, startedAt?: string | null) {
  const owner = await ownerName(db, l.assigned_to)
  const who = displayName(l)
  const campaign = typeof l.ad_details?.campaign_name === 'string' ? l.ad_details.campaign_name : null
  const userIds = await recipientsFor(db, l)
  const started = startedAt ? Date.parse(startedAt) : Date.now()
  const deadline = started + ESCALATE_AFTER_MIN * 60000
  await notifyUsers(db, {
    userIds,
    title: n === 1 ? `📞 New ${platformLabel} lead: ${who}` : `⏱ Still waiting · ${who} (${(n - 1) * RING_EVERY_MIN} min)`,
    body: [l.phone, l.email, n === 1 ? campaign : 'Tap Call or WhatsApp — the clock is running'].filter(Boolean).join(' · ') || null,
    href: `/crm?lead=${l.id}`, category: 'task_assignment', email: false,
    // ringStartedAt / deadline let the phone show the countdown on the lock screen.
    urgent: true, pushCategory: 'lead', pushData: { ...(await pushData(db, l, owner)), leadName: who, ringStartedAt: new Date(started).toISOString(), deadline: new Date(deadline).toISOString() },
  })
  // Lock-screen countdown on iPhones that registered for it (no-op without APNs keys).
  if (n === 1) {
    await startLeadLiveActivities(userIds, {
      leadId: l.id, name: who, detail: [platformLabel === 'ad' ? 'Ad lead' : `${platformLabel} lead`, campaign].filter(Boolean).join(' · ') || null,
      startedAt: started, deadline,
    })
  }
}

const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', google_ads: 'Google Ads', tiktok: 'TikTok', linkedin: 'LinkedIn' }

/** Called by createInboundLead right after a new ad lead is saved. */
export async function startLeadRing(db: SupabaseClient, leadId: string) {
  const now = new Date().toISOString()
  const { data: l, error } = await db.from('leads')
    .update({ ring_started_at: now, ring_count: 1, last_ring_at: now })
    .eq('id', leadId).is('ring_started_at', null)
    .select('id, company_name, contact_name, phone, email, assigned_to, ad_details, source').maybeSingle()
  if (error) throw new Error(error.message)
  if (!l) return
  await ring(db, l as LeadLite, 1, PLATFORM[l.source ?? ''] ?? 'ad', now)
}

/** Every minute while a lead waits: re-ping (5 / 10 min) and escalate (15 min). */
export async function runLeadAlerts(db: SupabaseClient) {
  const since = new Date(Date.now() - 86400_000).toISOString()
  const { data, error } = await db.from('leads')
    .select('id, company_name, contact_name, phone, email, assigned_to, ad_details, source, quality, ring_started_at, ring_count, last_ring_at, snoozed_until')
    .not('ring_started_at', 'is', null).is('first_contacted_at', null).is('escalated_at', null)
    .eq('status', 'open').gte('ring_started_at', since).limit(200)
  if (error) throw new Error(error.message)

  const now = Date.now()
  const out = { waiting: data?.length ?? 0, pinged: 0, escalated: 0 }
  for (const row of (data ?? []) as any[]) {
    // Marked bad / spam = handled; stop chasing it.
    if (row.quality === 'bad' || row.quality === 'spam') continue
    const age = now - Date.parse(row.ring_started_at)

    if (age >= ESCALATE_AFTER_MIN * 60000) {
      // Claim it first so two overlapping runs never alert twice.
      const { data: claimed } = await db.from('leads').update({ escalated_at: new Date().toISOString() })
        .eq('id', row.id).is('escalated_at', null).is('first_contacted_at', null).select('id').maybeSingle()
      if (!claimed) continue
      const owner = await ownerName(db, row.assigned_to)
      const mins = minutes(age)
      await notifyUsers(db, {
        userIds: await staffIds(db, ESCALATE_TO),
        title: `Uncontacted lead: ${displayName(row)} · ${mins} min`,
        body: [owner ? `Assigned to ${owner}` : 'Nobody assigned', row.phone, typeof row.ad_details?.campaign_name === 'string' ? row.ad_details.campaign_name : null].filter(Boolean).join(' · '),
        href: `/crm?lead=${row.id}`, category: 'critical_alert', email: false,
        urgent: true, pushCategory: 'lead', pushData: await pushData(db, row, null),
      }).catch(() => {})
      out.escalated++
      continue
    }

    if (row.ring_count >= MAX_RINGS) continue
    if (row.snoozed_until && Date.parse(row.snoozed_until) > now) continue
    // 20 s of slack: the minute tick shouldn't push a ping to the next minute.
    if (row.last_ring_at && now - Date.parse(row.last_ring_at) < RING_EVERY_MIN * 60000 - 20000) continue
    const { data: claimed } = await db.from('leads').update({ ring_count: row.ring_count + 1, last_ring_at: new Date().toISOString() })
      .eq('id', row.id).eq('ring_count', row.ring_count).is('first_contacted_at', null).select('id').maybeSingle()
    if (!claimed) continue
    await ring(db, row, row.ring_count + 1, PLATFORM[row.source ?? ''] ?? 'ad', row.ring_started_at).catch(() => {})
    out.pinged++
  }
  return out
}

/** Snooze the pings for 5 minutes (the 15-minute escalation still stands). */
export async function snoozeLead(db: SupabaseClient, leadId: string) {
  const until = new Date(Date.now() + SNOOZE_MIN * 60000).toISOString()
  const { data } = await db.from('leads').update({ snoozed_until: until, last_ring_at: new Date().toISOString() })
    .eq('id', leadId).select('id, snoozed_until').maybeSingle()
  return data
}

/* ───────────── response-time stats ───────────── */

export type SpeedRow = {
  person_id: string | null; name: string; leads: number; contacted: number; waiting: number
  avg_minutes: number | null; median_minutes: number | null; within_5: number
}

/** Average first-response time per owner, for inbound (ad / form) leads
 *  created in the window. A lead "arrives" when it is created. */
export function speedStats(leads: any[], sinceIso: string): { overall: Omit<SpeedRow, 'person_id' | 'name'>; people: SpeedRow[] } {
  const inbound = leads.filter((l) => !l.created_by && l.created_at >= sinceIso)
  const groups = new Map<string, { name: string; rows: any[] }>()
  for (const l of inbound) {
    const key = l.assigned_to ?? 'none'
    if (!groups.has(key)) groups.set(key, { name: l.assignee?.full_name ?? (l.assigned_to ? 'Teammate' : 'Unassigned'), rows: [] })
    groups.get(key)!.rows.push(l)
  }
  const summarise = (rows: any[]) => {
    const mins = rows.filter((l) => l.first_contacted_at)
      .map((l) => Math.max(0, (Date.parse(l.first_contacted_at) - Date.parse(l.created_at)) / 60000))
      .sort((a, b) => a - b)
    const avg = mins.length ? mins.reduce((s, m) => s + m, 0) / mins.length : null
    const mid = mins.length ? (mins.length % 2 ? mins[(mins.length - 1) / 2] : (mins[mins.length / 2 - 1] + mins[mins.length / 2]) / 2) : null
    return {
      leads: rows.length, contacted: mins.length,
      waiting: rows.filter((l) => !l.first_contacted_at && l.status === 'open').length,
      avg_minutes: avg === null ? null : Math.round(avg * 10) / 10,
      median_minutes: mid === null ? null : Math.round(mid * 10) / 10,
      within_5: mins.filter((m) => m <= 5).length,
    }
  }
  const people = Array.from(groups.entries()).map(([k, g]) => ({ person_id: k === 'none' ? null : k, name: g.name, ...summarise(g.rows) }))
    .sort((a, b) => (a.avg_minutes ?? 1e9) - (b.avg_minutes ?? 1e9))
  return { overall: summarise(inbound), people }
}
