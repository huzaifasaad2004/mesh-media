import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers } from '@/lib/notify'
import { addDays, dubaiToday } from '@/lib/cockpit/dates'
import { chunks, fetchAll, hoursBetween, one, openInvoices, profileNames } from '@/lib/cockpit/data'
import { goalsForViewer } from '@/lib/cockpit/goals'
import { managerViewers, type Viewer } from '@/lib/cockpit/access'

/**
 * Proactive alerts — a daily look for things slipping through the cracks.
 * Each finding is one row in owner_alerts (keyed, so it's never duplicated);
 * when it stops being true it's marked resolved.
 *
 * Notifying (owner / admins / managers, each only what they may see):
 *   • a push for each SERIOUS finding, once (the first day it's serious)
 *   • one digest of what's NEW today — nothing new, no digest
 *
 * Task privacy: "Only me" tasks are never counted.
 */

export type AlertKind = 'content_waiting' | 'overdue_tasks' | 'invoice_overdue' | 'lead_uncontacted' | 'client_idle' | 'goal_behind'
export type Audience = 'managers' | 'finance' | 'leads' | 'admins'

export type AlertCandidate = {
  alert_key: string
  kind: AlertKind
  audience: Audience
  severity: 'normal' | 'serious'
  title: string
  body: string | null
  href: string
  entity_type: string | null
  entity_id: string | null
}

export const ALERT_RULES = {
  contentWaitingDays: 5,
  overdueTasksPerPerson: 5,
  overdueTasksSerious: 10,
  invoiceSeriousDays: 30,
  leadUncontactedHours: 24,
  clientIdleDays: 14,
}

export const KIND_LABEL: Record<AlertKind, { one: string; many: string }> = {
  content_waiting: { one: 'post waiting on a client', many: 'posts waiting on clients' },
  overdue_tasks: { one: 'person with a pile of overdue tasks', many: 'people with piles of overdue tasks' },
  invoice_overdue: { one: 'invoice overdue', many: 'invoices overdue' },
  lead_uncontacted: { one: 'lead not contacted', many: 'leads not contacted' },
  client_idle: { one: 'client with no work logged in 2 weeks', many: 'clients with no work logged in 2 weeks' },
  goal_behind: { one: 'goal behind pace', many: 'goals behind pace' },
}

export function canSeeAlert(a: { audience: string }, v: Viewer) {
  if (!v.manager && !(a.audience === 'finance' && v.finance)) return false
  if (a.audience === 'finance') return v.finance
  if (a.audience === 'leads') return v.manager && v.leads
  if (a.audience === 'admins') return v.admin
  return v.manager
}

const daysSince = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86400_000)
const aed = (n: number) => `AED ${Math.round(n).toLocaleString('en-US')}`
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Everything worth flagging right now. */
export async function detectAlerts(db: SupabaseClient): Promise<AlertCandidate[]> {
  const today = dubaiToday()
  const out: AlertCandidate[] = []

  // 1. Content sent to a client and still not approved after N days —
  //    one alert per client (not per post), so 40 reels don't make 40 alerts.
  const { data: content } = await db.from('content_items')
    .select('id, title, client_id, manager_decided_at, updated_at, client:clients(company_name)')
    .eq('status', 'pending_client')
  const waiting = new Map<string, { client: string; n: number; oldest: number; title: string }>()
  for (const c of (content ?? []) as any[]) {
    const since = c.manager_decided_at ?? c.updated_at
    const days = since ? daysSince(since) : 0
    if (days < ALERT_RULES.contentWaitingDays) continue
    const key = c.client_id ?? 'none'
    const cur = waiting.get(key) ?? { client: one<any>(c.client)?.company_name ?? 'the client', n: 0, oldest: 0, title: c.title }
    cur.n++
    if (days > cur.oldest) { cur.oldest = days; cur.title = c.title }
    waiting.set(key, cur)
  }
  for (const [clientId, w] of Array.from(waiting.entries())) {
    out.push({
      alert_key: `content_waiting:client:${clientId}`, kind: 'content_waiting', audience: 'managers', severity: 'normal',
      title: w.n === 1
        ? `“${w.title}” has waited ${w.oldest} days for ${w.client}`
        : `${plural(w.n, 'post')} waiting on ${w.client} — oldest ${w.oldest} days`,
      body: 'Sent for approval and not answered yet — worth a nudge.', href: '/content',
      entity_type: clientId !== 'none' ? 'client' : null, entity_id: clientId !== 'none' ? clientId : null,
    })
  }

  // 2. Someone buried in overdue tasks (private to-dos never counted).
  const overdueTasks = await fetchAll<any>((a, b) => db.from('tasks')
    .select('assigned_to, due_date').neq('status', 'done').lt('due_date', today).not('assigned_to', 'is', null).neq('visibility', 'private').range(a, b))
  const perPerson = new Map<string, { n: number; oldest: string }>()
  for (const t of overdueTasks) {
    const cur = perPerson.get(t.assigned_to) ?? { n: 0, oldest: t.due_date }
    cur.n++
    if (t.due_date < cur.oldest) cur.oldest = t.due_date
    perPerson.set(t.assigned_to, cur)
  }
  const heavy = Array.from(perPerson.entries()).filter(([, p]) => p.n >= ALERT_RULES.overdueTasksPerPerson)
  const names = await profileNames(db, heavy.map(([id]) => id))
  for (const [userId, p] of heavy) {
    const name = names.get(userId)?.name ?? 'A team member'
    out.push({
      alert_key: `overdue_tasks:${userId}`, kind: 'overdue_tasks', audience: 'managers',
      severity: p.n >= ALERT_RULES.overdueTasksSerious ? 'serious' : 'normal',
      title: `${name} has ${p.n} overdue tasks`,
      body: `The oldest was due ${daysSince(`${p.oldest}T00:00:00+04:00`)} days ago. Time to re-plan or share the load?`,
      href: '/tasks', entity_type: 'profile', entity_id: userId,
    })
  }

  // 3. Overdue invoices (finance people only).
  for (const inv of (await openInvoices(db)).filter((i) => i.dueDate && i.dueDate < today)) {
    const days = daysSince(`${inv.dueDate}T00:00:00+04:00`)
    out.push({
      alert_key: `invoice_overdue:${inv.id}`, kind: 'invoice_overdue', audience: 'finance',
      severity: days >= ALERT_RULES.invoiceSeriousDays ? 'serious' : 'normal',
      title: `${inv.client} owes ${aed(inv.owed)} — ${days} ${days === 1 ? 'day' : 'days'} overdue`,
      body: inv.number ? `Invoice ${inv.number}` : null,
      href: `/finance/invoices`, entity_type: 'invoice', entity_id: inv.id,
    })
  }

  // 4. New leads nobody has contacted after 24 h (but not ancient ones).
  const fromTs = new Date(Date.now() - 14 * 86400_000).toISOString()
  const toTs = new Date(Date.now() - ALERT_RULES.leadUncontactedHours * 3600_000).toISOString()
  const { data: leads } = await db.from('leads')
    .select('id, company_name, contact_name, created_at').eq('status', 'open').gte('created_at', fromTs).lte('created_at', toTs).limit(300)
  const contacted = new Set<string>()
  for (const ids of chunks((leads ?? []).map((l: any) => l.id))) {
    const { data: acts } = await db.from('lead_activities').select('lead_id')
      .in('lead_id', ids).in('type', ['call', 'meeting', 'email', 'whatsapp', 'stage_change', 'status_change'])
    for (const a of acts ?? []) contacted.add(a.lead_id)
  }
  for (const l of (leads ?? []) as any[]) {
    if (contacted.has(l.id)) continue
    const hours = Math.floor((Date.now() - Date.parse(l.created_at)) / 3600_000)
    out.push({
      alert_key: `lead_uncontacted:${l.id}`, kind: 'lead_uncontacted', audience: 'leads', severity: 'serious',
      title: `New lead ${l.company_name || l.contact_name || ''} not contacted yet`.replace(/\s+/g, ' '),
      body: `Came in ${hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} hours`} ago — leads go cold fast.`,
      href: `/crm`, entity_type: 'lead', entity_id: l.id,
    })
  }

  // 5. Active clients with no work logged for 14 days.
  const idleSince = addDays(today, -ALERT_RULES.clientIdleDays)
  const [{ data: clients }, recent] = await Promise.all([
    db.from('clients').select('id, company_name, created_at').eq('status', 'active'),
    hoursBetween(db, idleSince, today),
  ])
  const worked = new Set(recent.filter((h) => h.minutes > 0 && h.clientId).map((h) => h.clientId!))
  for (const c of (clients ?? []) as any[]) {
    if (worked.has(c.id) || daysSince(c.created_at) < ALERT_RULES.clientIdleDays) continue
    out.push({
      alert_key: `client_idle:${c.id}`, kind: 'client_idle', audience: 'managers', severity: 'normal',
      title: `No work logged for ${c.company_name} in ${ALERT_RULES.clientIdleDays} days`,
      body: 'Active client, but no time tracked — is anything slipping?', href: `/clients/${c.id}`, entity_type: 'client', entity_id: c.id,
    })
  }

  // 6. Goals behind pace (from day 7 of the month).
  if (Number(today.slice(8, 10)) >= 7) {
    const system: Viewer = { id: '00000000-0000-0000-0000-000000000000', role: 'owner', admin: true, manager: true, staff: true, finance: true, payroll: false, leads: true, contractors: false, ads: true }
    const { goals } = await goalsForViewer(db, system, today.slice(0, 7))
    for (const g of goals.filter((x) => x.pace === 'behind')) {
      const who = g.scope === 'company' ? 'Company' : g.scope === 'team' ? `${g.team_name ?? 'Team'}` : `${g.user_name ?? 'Personal'}`
      const fmt = (n: number) => (g.unit === 'AED' ? aed(n) : g.unit === 'h' ? `${n} h` : String(n))
      out.push({
        alert_key: `goal_behind:${g.id}:${g.month}`, kind: 'goal_behind', audience: g.metric === 'revenue' ? 'finance' : 'managers', severity: 'normal',
        title: `${who} · ${g.label} is behind: ${fmt(g.actual)} of ${fmt(g.target)}`,
        body: g.expected !== null ? `About ${fmt(g.expected)} would be on pace by today.` : null,
        href: '/goals', entity_type: 'goal', entity_id: g.id,
      })
    }
  }

  return out
}

export type StoredAlert = AlertCandidate & { id: string; first_seen_at: string; last_seen_at: string; notified_at: string | null; is_new: boolean }

/** Save findings (insert / refresh / resolve). Returns the open alerts and which keys are new. */
export async function storeAlerts(db: SupabaseClient, found: AlertCandidate[]) {
  const { data: before, error } = await db.from('owner_alerts').select('alert_key').is('resolved_at', null)
  if (error) throw new Error(error.message)
  const openBefore = new Set((before ?? []).map((r: any) => r.alert_key))
  const now = new Date().toISOString()

  for (let i = 0; i < found.length; i += 200) {
    const { error: upErr } = await db.from('owner_alerts').upsert(
      found.slice(i, i + 200).map((a) => ({ ...a, last_seen_at: now, resolved_at: null })),
      { onConflict: 'alert_key' },
    )
    if (upErr) throw new Error(upErr.message)
  }

  const current = new Set(found.map((a) => a.alert_key))
  const gone = Array.from(openBefore).filter((k) => !current.has(k))
  for (const ids of chunks(gone, 100)) {
    await db.from('owner_alerts').update({ resolved_at: now }).in('alert_key', ids)
  }

  const { data: open } = await db.from('owner_alerts')
    .select('id, alert_key, kind, audience, severity, title, body, href, entity_type, entity_id, first_seen_at, last_seen_at, notified_at')
    .is('resolved_at', null)
  const alerts: StoredAlert[] = (open ?? []).map((a: any) => ({ ...a, is_new: !openBefore.has(a.alert_key) }))
  return { alerts, resolved: gone.length }
}

/** Current open alerts this person may see (for the briefing screens). */
export async function openAlertsFor(db: SupabaseClient, v: Viewer) {
  const { data } = await db.from('owner_alerts')
    .select('id, alert_key, kind, audience, severity, title, body, href, entity_type, entity_id, first_seen_at, last_seen_at')
    .is('resolved_at', null).order('severity', { ascending: false }).order('first_seen_at', { ascending: false }).limit(200)
  return (data ?? []).filter((a: any) => canSeeAlert(a, v)).map((a: any) => ({
    id: a.id as string, kind: a.kind as AlertKind, severity: a.severity as 'normal' | 'serious', title: a.title as string,
    body: a.body as string | null, href: a.href as string | null, first_seen_at: a.first_seen_at as string,
  }))
}

/** Pushes: each serious alert once, and one digest per person of what's new. */
export async function notifyAlerts(db: SupabaseClient, alerts: StoredAlert[], opts: { digest: boolean }) {
  const viewers = await managerViewers(db)
  let pushes = 0
  let digests = 0

  for (const a of alerts.filter((x) => x.severity === 'serious' && !x.notified_at)) {
    const to = viewers.filter((v) => canSeeAlert(a, v)).map((v) => v.id)
    if (to.length) {
      await notifyUsers(db, { userIds: to, title: a.title, body: a.body, href: a.href, category: 'critical_alert', email: false }).catch(() => {})
      pushes++
    }
    await db.from('owner_alerts').update({ notified_at: new Date().toISOString() }).eq('id', a.id)
  }

  if (opts.digest) {
    for (const v of viewers) {
      const mine = alerts.filter((a) => canSeeAlert(a, v))
      const fresh = mine.filter((a) => a.is_new)
      if (!fresh.length) continue
      const counts = new Map<AlertKind, number>()
      for (const a of mine) counts.set(a.kind, (counts.get(a.kind) ?? 0) + 1)
      const parts = Array.from(counts.entries()).map(([k, n]) => `${n} ${n === 1 ? KIND_LABEL[k].one : KIND_LABEL[k].many}`)
      await notifyUsers(db, {
        userIds: [v.id],
        title: `${plural(fresh.length, 'new thing')} to look at`,
        body: `${parts.join(' · ')}.`,
        href: '/briefing?tab=alerts', category: 'critical_alert', email: false,
      }).catch(() => {})
      digests++
    }
  }
  return { pushes, digests }
}
