import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers, staffIds } from '@/lib/notify'
import { getGrowthSettings } from '@/lib/growthSettings'
import { sendClientPortalInvite } from '@/lib/clientInvite'
import { listClientPackages, packageForMonth, addMonths } from '@/lib/clientPackages'
import { DELIVERABLE_TYPES, deliverableLabel, isDeliverableType, type DeliverableType } from '@/lib/deliverables'
import { MONTHLY_PACKAGE, planTasks, type ApplyInput } from '@/lib/taskTemplates'
import { addDays, dubaiToday, nextWorkingDay, workingDaysBetween, monthRange as dayMonthRange } from '@/lib/taskDates'
import { createMeetEvent, isGoogleCalendarConnected } from '@/lib/google/calendar'
import { sendMeetingEmail, scheduleAttendeeReminders } from '@/lib/meetingEmail'

/**
 * Automatic onboarding when a quotation is accepted (by the client in the
 * portal, or by staff marking it accepted). One row per quotation in
 * `quote_onboardings` (unique index) — so it can never run twice for the same
 * quote — and every step is idempotent on its own, so "Retry" only redoes
 * what isn't finished:
 *
 *   client   link the lead (won), promote the client to active, set the
 *            account manager
 *   package  client_package from the quote lines (deliverable types +
 *            monthly quantities). Unclear lines → "needs review" (staff
 *            confirm on the client page) instead of guessing.
 *   tasks    this month's tasks from the built-in "Monthly content package"
 *            template (idempotent recurrence keys onb:<id>:<line>:<n>)
 *   invite   the existing client portal invite (skipped if they have access)
 *   kickoff  three kickoff slots on the next working day the account manager
 *            is free — staff book one with a tap (nothing is sent to the
 *            client until then)
 *   notify   tells the account manager what happened and what needs them
 *
 * `db` must be a service-role client; callers gate first (quote accept routes,
 * the managers-only retry/confirm route, or the CRON_SECRET daily job).
 */

export const STEP_KEYS = ['client', 'package', 'tasks', 'invite', 'kickoff', 'notify'] as const
export type StepKey = (typeof STEP_KEYS)[number]
export type StepStatus = 'pending' | 'done' | 'skipped' | 'needs_review' | 'failed'
export type Step = { status: StepStatus; detail: string; at: string | null }
export type Steps = Record<StepKey, Step>

export const STEP_LABEL: Record<StepKey, string> = {
  client: 'Client record',
  package: 'Monthly package',
  tasks: 'This month’s tasks',
  invite: 'Portal invite',
  kickoff: 'Kickoff meeting',
  notify: 'Account manager told',
}

export type Confidence = 'high' | 'medium' | 'low'
export type PlanLine = {
  line: number
  description: string
  quantity: number
  amount: number
  monthly: boolean
  matches: { deliverable_type: DeliverableType; quantity: number }[]
  confidence: Confidence
  note: string | null
}
export type PackagePlan = {
  lines: PlanLine[]
  items: { deliverable_type: DeliverableType; quantity: number }[]
  monthly_fee: number | null
  months: number | null
  needs_review: boolean
  reasons: string[]
}

export type KickoffSlot = { start: string; end: string; label: string }

export type OnboardingRow = {
  id: string
  quotation_id: string
  client_id: string
  lead_id: string | null
  status: 'running' | 'needs_review' | 'done' | 'failed'
  trigger: string
  steps: Partial<Steps>
  package_plan: PlanLine[]
  package_id: string | null
  task_month: string | null
  task_count: number
  kickoff_slots: KickoffSlot[]
  kickoff_meeting_id: string | null
  account_manager_id: string | null
  last_error: string | null
  started_by: string | null
  locked_until: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export type ConfirmInput = {
  /** Staff-confirmed package lines (replaces the automatic mapping). */
  items?: { deliverable_type: string; quantity: number }[]
  /** "This client has no monthly package" — skip package + tasks. */
  skip_package?: boolean
  monthly_fee?: number | null
  account_manager_id?: string | null
  /** Who makes what: template role → people (round-robin). */
  role_people?: Record<string, string[]>
  /** Also send the portal invite to this address (if the client had none). */
  invite_email?: string | null
  skip_invite?: boolean
  /** The client already has repeating package tasks — add these anyway / skip. */
  add_tasks_anyway?: boolean
  skip_tasks?: boolean
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
const now = () => new Date().toISOString()
const step = (status: StepStatus, detail: string): Step => ({ status, detail, at: now() })
const finished = (s?: Step) => !!s && (s.status === 'done' || s.status === 'skipped')

/* ───────────────────────── quote lines → deliverables ───────────────────────── */

const NUM = '(\\d{1,4})\\s*(?:x\\s*)?'
const PATTERNS: { type: DeliverableType; re: RegExp }[] = [
  { type: 'long_video', re: new RegExp(`${NUM}(?:long(?:[\\s-]*form)?(?:\\s+videos?)?|youtube(?:\\s+videos?)?|vlogs?|podcast(?:\\s+episodes?)?)\\b`, 'gi') },
  { type: 'short_video', re: new RegExp(`${NUM}(?:short(?:[\\s-]*form)?(?:\\s+videos?)?|reels?|tik\\s?toks?|shorts)\\b`, 'gi') },
  { type: 'carousel', re: new RegExp(`${NUM}(?:carousels?(?:\\s+posts?)?)\\b`, 'gi') },
  { type: 'story', re: new RegExp(`${NUM}(?:(?:ig\\s+|instagram\\s+)?stor(?:y|ies))\\b`, 'gi') },
  { type: 'photo_shoot', re: new RegExp(`${NUM}(?:photo\\s*shoots?|photoshoots?|shoots?)\\b`, 'gi') },
  { type: 'static_post', re: new RegExp(`${NUM}(?:static(?:\\s+posts?|\\s+designs?)?|posts?|designs?|graphics?|creatives?)\\b`, 'gi') },
]
// Keyword only (no number) → a guess the staff must confirm.
const KEYWORDS: { type: DeliverableType; re: RegExp }[] = [
  { type: 'long_video', re: /\b(long[\s-]*form|long videos?|youtube|vlog|podcast|documentary|brand film)\b/i },
  { type: 'short_video', re: /\b(reels?|short[\s-]*form|short videos?|tik\s?toks?|shorts)\b/i },
  { type: 'carousel', re: /\bcarousels?\b/i },
  { type: 'story', re: /\bstor(y|ies)\b/i },
  { type: 'photo_shoot', re: /\b(photo\s*shoots?|photoshoots?|photography)\b/i },
  { type: 'static_post', re: /\b(static posts?|social posts?|post designs?|graphics?)\b/i },
]
const GENERIC_VIDEO = /(\d{1,4})\s*(?:x\s*)?videos?\b/i
const MONTHLY = /\b(per month|monthly|a month|each month|every month|\/\s*mo(nth)?|retainer|p\.?m\.?)\b/i

/** Lines of a quotation → package items, with how sure we are about each. */
export function mapQuoteLines(items: { description: string; quantity: number; unit_price: number; amount?: number | null }[], discountFactor = 1): PackagePlan {
  const lines: PlanLine[] = items.map((it, line) => {
    const description = String(it.description ?? '')
    const qty = Number(it.quantity) || 1
    const amount = round2(Number(it.amount ?? qty * Number(it.unit_price)) || 0)
    const monthly = MONTHLY.test(description)
    const counts = new Map<DeliverableType, number>()
    let text = description.replace(/\+/g, ' ')
    for (const p of PATTERNS) {
      text = text.replace(p.re, (whole, n) => {
        counts.set(p.type, (counts.get(p.type) ?? 0) + Number(n))
        return ' '.repeat(whole.length) // consumed — "2 long videos" can't also count as a post
      })
    }
    let confidence: Confidence = 'high'
    let note: string | null = null
    if (!counts.size) {
      const generic = text.match(GENERIC_VIDEO)
      if (generic) {
        counts.set('short_video', Number(generic[1]))
        confidence = 'low'
        note = `“${generic[0].trim()}” — short or long videos?`
      } else {
        const kw = KEYWORDS.find((k) => k.re.test(description))
        if (kw) {
          counts.set(kw.type, Math.max(1, Math.round(qty)))
          confidence = 'low'
          note = `No count in the line — guessed ${Math.max(1, Math.round(qty))} ${deliverableLabel(kw.type, Math.round(qty))} from the quantity`
        }
      }
    } else if (qty > 1 && !monthly) {
      confidence = 'medium'
      note = `Quantity ${qty} — is that ${qty} months, or ${qty}× the deliverables in one month?`
    }
    // Monthly lines repeat the same counts every month; a one-off bundle with
    // qty > 1 multiplies (flagged for review above).
    const factor = monthly || qty <= 1 ? 1 : Math.round(qty)
    const matches = Array.from(counts.entries())
      .filter(([, n]) => n > 0)
      .map(([deliverable_type, n]) => ({ deliverable_type, quantity: Math.min(10000, n * factor) }))
    return { line, description, quantity: qty, amount, monthly, matches, confidence, note }
  })

  const totals = new Map<DeliverableType, number>()
  for (const l of lines) for (const m of l.matches) totals.set(m.deliverable_type, (totals.get(m.deliverable_type) ?? 0) + m.quantity)
  const pkgItems = DELIVERABLE_TYPES.filter((t) => (totals.get(t) ?? 0) > 0).map((t) => ({ deliverable_type: t, quantity: totals.get(t)! }))

  const deliverableLines = lines.filter((l) => l.matches.length)
  const monthsCandidates = deliverableLines.filter((l) => l.monthly && l.quantity > 1).map((l) => Math.round(l.quantity))
  const months = monthsCandidates.length ? Math.max(...monthsCandidates) : null
  const fee = deliverableLines.reduce((s, l) => s + (l.monthly && l.quantity > 1 ? l.amount / l.quantity : l.amount), 0)

  const reasons: string[] = []
  for (const l of lines) if (l.note) reasons.push(`Line ${l.line + 1}: ${l.note}`)
  if (!pkgItems.length) reasons.push('No content deliverables (videos, posts, stories…) found in the quote lines.')

  return {
    lines,
    items: pkgItems,
    monthly_fee: fee > 0 ? round2(fee * discountFactor) : null,
    months,
    needs_review: !pkgItems.length || lines.some((l) => l.confidence !== 'high' && l.matches.length > 0),
    reasons,
  }
}

/* ───────────────────────── kickoff slots ───────────────────────── */

// Dubai times — before Dhuhr and after it, clear of Asr all year round.
const SLOT_TIMES = ['10:00', '11:00', '14:00']

function slotLabel(startIso: string) {
  const d = new Date(startIso)
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Dubai' })} · ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })}`
}

/** Next working days (Mon–Fri, Dubai) with three slots the person is free for. */
export async function proposeKickoffSlots(db: SupabaseClient, personId: string | null, minutes: number, today = dubaiToday()): Promise<KickoffSlot[]> {
  let day = nextWorkingDay(addDays(today, 1))
  for (let tries = 0; tries < 6; tries++) {
    const from = `${day}T00:00:00+04:00`
    const to = `${addDays(day, 1)}T00:00:00+04:00`
    const busy: { start: number; end: number }[] = []
    if (personId) {
      const [organised, attending] = await Promise.all([
        db.from('meetings').select('start_time, end_time').eq('organizer_id', personId).eq('status', 'scheduled').gte('start_time', from).lt('start_time', to),
        db.from('meeting_attendees').select('meeting:meetings(start_time, end_time, status)').eq('user_id', personId),
      ])
      for (const m of organised.data ?? []) busy.push({ start: Date.parse(m.start_time), end: Date.parse(m.end_time) })
      for (const a of (attending.data ?? []) as any[]) {
        const m = Array.isArray(a.meeting) ? a.meeting[0] : a.meeting
        if (!m || m.status !== 'scheduled') continue
        const s = Date.parse(m.start_time)
        if (s >= Date.parse(from) && s < Date.parse(to)) busy.push({ start: s, end: Date.parse(m.end_time) })
      }
    }
    const slots = SLOT_TIMES.map((t) => {
      const start = new Date(`${day}T${t}:00+04:00`)
      const end = new Date(start.getTime() + minutes * 60_000)
      return { start: start.toISOString(), end: end.toISOString(), label: slotLabel(start.toISOString()) }
    }).filter((s) => !busy.some((b) => Date.parse(s.start) < b.end && Date.parse(s.end) > b.start))
    if (slots.length) return slots
    day = nextWorkingDay(addDays(day, 1))
  }
  return []
}

/* ───────────────────────── the run ───────────────────────── */

type Ctx = {
  db: SupabaseClient
  row: OnboardingRow
  steps: Steps
  quote: any
  client: any
  lead: any | null
  baseUrl: string
  actorId: string | null
}

async function save(ctx: Ctx, extra: Record<string, unknown> = {}) {
  const { data } = await ctx.db.from('quote_onboardings').update({ steps: ctx.steps, ...extra }).eq('id', ctx.row.id).select('*').single()
  if (data) ctx.row = data as OnboardingRow
}

function emptySteps(existing?: Partial<Steps>): Steps {
  const out = {} as Steps
  for (const k of STEP_KEYS) out[k] = existing?.[k] ?? { status: 'pending', detail: 'Waiting', at: null }
  return out
}

/** The month whose tasks we make: this month, or next month if fewer than
 *  five working days are left. */
export function taskMonthFor(today = dubaiToday()) {
  const month = today.slice(0, 7)
  const left = workingDaysBetween(today, dayMonthRange(month).end).length
  return left < 5 ? addMonths(month, 1) : month
}

async function stepClient(ctx: Ctx) {
  const { db, client, lead, quote } = ctx
  const notes: string[] = []
  const patch: Record<string, unknown> = {}
  if (client.status !== 'active') {
    patch.status = 'active'
    notes.push(`status ${client.status} → active`)
  }
  if (lead) {
    if (!client.email && lead.email) patch.email = lead.email
    if (!client.contact_person && lead.contact_name) patch.contact_person = lead.contact_name
    if (!client.phone && lead.phone) patch.phone = lead.phone
  }
  let am: string | null = client.account_manager_id ?? null
  if (!am) {
    const candidates = [lead?.assigned_to, quote.created_by].filter(Boolean) as string[]
    if (candidates.length) {
      const { data: staff } = await db.from('profiles').select('id, role, archived_at').in('id', candidates)
      const ok = (staff ?? []).filter((p: any) => ['owner', 'admin', 'manager', 'member'].includes(p.role) && !p.archived_at)
      am = candidates.find((id) => ok.some((p: any) => p.id === id)) ?? null
    }
    if (am) {
      patch.account_manager_id = am
      notes.push('account manager set')
    }
  }
  if (Object.keys(patch).length) {
    const { error } = await db.from('clients').update(patch).eq('id', client.id)
    if (error && /account_manager_id/.test(error.message)) {
      delete patch.account_manager_id
      if (Object.keys(patch).length) await db.from('clients').update(patch).eq('id', client.id)
    } else if (error) throw new Error(error.message)
    Object.assign(client, patch)
  }

  if (lead) {
    const leadPatch: Record<string, unknown> = {}
    if (lead.status !== 'won') leadPatch.status = 'won'
    if (!lead.converted_client_id) leadPatch.converted_client_id = client.id
    if (Object.keys(leadPatch).length) {
      await db.from('leads').update(leadPatch).eq('id', lead.id)
      await db.from('lead_activities').insert({
        lead_id: lead.id, type: 'status_change',
        note: `Won — ${quote.quote_number} accepted (AED ${Number(quote.total).toLocaleString('en-AE', { minimumFractionDigits: 2 })})`,
      })
      notes.push('lead marked won')
    }
    // A referred lead just became a client — the referral credit is earned
    // once they pay their first invoice (lib/referrals.ts, daily job).
    await db.from('referrals').update({ status: 'won', converted_client_id: client.id }).eq('lead_id', lead.id).eq('status', 'new')
  }

  ctx.row.account_manager_id = am
  ctx.steps.client = step('done', notes.length ? `${client.company_name}: ${notes.join(', ')}` : `${client.company_name} is already set up`)
  await save(ctx, { account_manager_id: am })
}

async function stepPackage(ctx: Ctx, confirm?: ConfirmInput) {
  const { db, quote, client } = ctx
  if (ctx.row.package_id) {
    const { data } = await db.from('client_packages').select('id').eq('id', ctx.row.package_id).maybeSingle()
    if (data) {
      ctx.steps.package = { ...ctx.steps.package, status: 'done' }
      return
    }
  }
  if (confirm?.skip_package) {
    ctx.steps.package = step('skipped', 'No monthly package for this client (confirmed by staff)')
    ctx.steps.tasks = step('skipped', 'No package, so no package tasks')
    await save(ctx)
    return
  }

  const subtotal = Number(quote.subtotal) || 0
  const discount = quote.discount_type === 'percent' ? subtotal * (Number(quote.discount_value) || 0) / 100
    : quote.discount_type === 'flat' ? Number(quote.discount_value) || 0 : 0
  const factor = subtotal > 0 ? Math.max(0, subtotal - discount) / subtotal : 1
  const plan = mapQuoteLines(quote.items ?? [], factor)

  let items = plan.items
  let fee = plan.monthly_fee
  if (confirm?.items) {
    const seen = new Set<string>()
    items = confirm.items
      .filter((i) => isDeliverableType(i.deliverable_type) && Number(i.quantity) > 0 && !seen.has(i.deliverable_type) && seen.add(i.deliverable_type))
      .map((i) => ({ deliverable_type: i.deliverable_type as DeliverableType, quantity: Math.min(10000, Math.round(Number(i.quantity))) }))
    if (!items.length) throw new Error('Add at least one deliverable, or choose “No package”.')
    if (confirm.monthly_fee !== undefined) fee = confirm.monthly_fee === null ? null : round2(Number(confirm.monthly_fee))
  } else if (plan.needs_review) {
    ctx.steps.package = step('needs_review', plan.reasons.join(' ') || 'Check the package lines')
    await save(ctx, { package_plan: plan.lines })
    return
  }

  const month = ctx.row.task_month ?? taskMonthFor()
  const existing = await listClientPackages(db, client.id).catch(() => [])
  const current = packageForMonth(existing, month)
  if (current && !confirm?.items) {
    ctx.steps.package = step('needs_review', `${client.company_name} already has a package (“${current.name}”) for this month — confirm the new one to replace it from ${month}.`)
    await save(ctx, { package_plan: plan.lines, task_month: month })
    return
  }

  const ends = plan.months && plan.months > 1 ? `${addMonths(month, plan.months - 1)}-01` : null
  const row = {
    name: (quote.subject || `Package from ${quote.quote_number}`).toString().slice(0, 120),
    starts_month: `${month}-01`,
    ends_month: ends,
    monthly_fee: fee,
    items: items.map((i) => ({ ...i, unit_price: null })),
    notes: `Created automatically from ${quote.quote_number} when it was accepted.`,
  }
  let pkg: { id: string } | null = null
  if (current && current.starts_month === `${month}-01`) {
    // Staff confirmed replacing a package that starts this same month: update it in place.
    const { data, error } = await db.from('client_packages').update(row).eq('id', current.id).select('id').single()
    if (error) throw new Error(error.message)
    pkg = data
  } else {
    // An older package stops the month before the new one starts.
    if (current) await db.from('client_packages').update({ ends_month: `${addMonths(month, -1)}-01` }).eq('id', current.id)
    const { data, error } = await db.from('client_packages')
      .insert({ ...row, client_id: client.id, created_by: ctx.actorId ?? quote.created_by ?? null }).select('id').single()
    if (error) throw new Error(error.message)
    pkg = data
  }
  if (!pkg) throw new Error('Couldn’t save the package')

  const summary = items.map((i) => `${i.quantity} ${deliverableLabel(i.deliverable_type, i.quantity)}`).join(', ')
  ctx.steps.package = step('done', `${summary} a month${ends ? ` until ${new Date(`${ends}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })}` : ''}`)
  await save(ctx, { package_id: pkg.id, package_plan: plan.lines, task_month: month })
}

async function stepTasks(ctx: Ctx, confirm?: ConfirmInput) {
  const { db, client } = ctx
  if (finished(ctx.steps.tasks)) return
  if (!ctx.row.package_id || ctx.steps.package.status !== 'done') {
    if (ctx.steps.package.status === 'skipped') ctx.steps.tasks = step('skipped', 'No package, so no package tasks')
    else ctx.steps.tasks = step('pending', 'Waits for the package')
    await save(ctx)
    return
  }
  if (confirm?.skip_tasks) {
    ctx.steps.tasks = step('skipped', 'Skipped by staff')
    await save(ctx)
    return
  }
  const { data: pkg } = await db.from('client_packages').select('items').eq('id', ctx.row.package_id).single()
  const month = ctx.row.task_month ?? taskMonthFor()

  // Don't double up a package that already repeats every month.
  const range = dayMonthRange(month)
  if (!confirm?.add_tasks_anyway) {
    const { count } = await db.from('tasks').select('id', { count: 'exact', head: true })
      .eq('client_id', client.id).not('series_id', 'is', null).not('deliverable_type', 'is', null)
      .gte('due_date', range.start).lte('due_date', range.end)
    if ((count ?? 0) > 0) {
      ctx.steps.tasks = step('needs_review', `${client.company_name} already has ${count} repeating package tasks this month — confirm to add the new ones as well.`)
      await save(ctx)
      return
    }
  }

  const quantities: Record<string, number> = {}
  MONTHLY_PACKAGE.lines.forEach((line, idx) => {
    const item = ((pkg?.items as any[]) ?? []).find((i) => i.deliverable_type === line.deliverable_type)
    quantities[String(idx)] = item ? Math.min(200, Math.round(Number(item.quantity) || 0)) : 0
  })
  const rolePeople: Record<string, string[]> = {}
  for (const [role, list] of Object.entries(confirm?.role_people ?? {})) {
    const ids = (Array.isArray(list) ? list : []).filter((v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)).slice(0, 20)
    if (ids.length) rolePeople[role.slice(0, 60)] = ids
  }
  if (Object.keys(rolePeople).length) {
    const all = Array.from(new Set(Object.values(rolePeople).flat()))
    const { data: staff } = await db.from('profiles').select('id').in('id', all).in('role', ['owner', 'admin', 'manager', 'member']).is('archived_at', null)
    const okIds = new Set((staff ?? []).map((p: any) => p.id))
    for (const role of Object.keys(rolePeople)) rolePeople[role] = rolePeople[role].filter((id) => okIds.has(id))
  }
  const input: ApplyInput = { client_id: client.id, project_id: null, month, start: null, end: null, quantities, people: [], role_people: rolePeople, visibility: 'team' }
  const plan = planTasks(MONTHLY_PACKAGE, input, { clientName: client.company_name })
  if (!plan.tasks.length) {
    ctx.steps.tasks = step('skipped', 'The package has nothing the template makes tasks for')
    await save(ctx)
    return
  }
  const rows = plan.tasks.map((t) => ({
    title: t.title, description: t.description, deliverable_type: t.deliverable_type, priority: t.priority,
    due_date: t.due_date, assigned_to: t.assigned_to, client_id: client.id, project_id: null,
    visibility: 'team', status: 'todo', created_by: ctx.actorId ?? ctx.quote.created_by ?? null,
    recurrence_key: `onb:${ctx.row.id}:${t.line}:${t.n}`,
  }))
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await db.from('tasks').upsert(rows.slice(i, i + 200), { onConflict: 'recurrence_key', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  }
  const { count } = await db.from('tasks').select('id', { count: 'exact', head: true }).like('recurrence_key', `onb:${ctx.row.id}:%`)

  // One summary per assignee (never one ping per task).
  const byPerson = new Map<string, number>()
  for (const t of plan.tasks) if (t.assigned_to) byPerson.set(t.assigned_to, (byPerson.get(t.assigned_to) ?? 0) + 1)
  for (const [userId, n] of Array.from(byPerson.entries())) {
    await notifyUsers(db, {
      userIds: [userId], title: n === 1 ? 'New task assigned to you' : `${n} new tasks assigned to you`,
      body: `${client.company_name} · ${plan.label} package`, href: '/tasks', category: 'task_assignment', email: false,
    }).catch(() => {})
  }

  ctx.steps.tasks = step('done', `${count ?? rows.length} tasks for ${plan.label}${Object.keys(rolePeople).length ? '' : ' (unassigned — share them out on the Tasks page)'}`)
  await save(ctx, { task_count: count ?? rows.length, task_month: month })
}

async function stepInvite(ctx: Ctx, confirm?: ConfirmInput) {
  const { db, client } = ctx
  if (finished(ctx.steps.invite)) return
  if (confirm?.skip_invite) {
    ctx.steps.invite = step('skipped', 'Skipped by staff')
    await save(ctx)
    return
  }
  const { data: contacts } = await db.from('client_contacts').select('user_id').eq('client_id', client.id).limit(1)
  if (contacts?.length) {
    ctx.steps.invite = step('skipped', 'Already has portal access')
    await save(ctx)
    return
  }
  const email = (confirm?.invite_email ?? client.email ?? '').trim()
  if (!email) {
    ctx.steps.invite = step('needs_review', 'No email on the client — add one to send the portal invite')
    await save(ctx)
    return
  }
  const res = await sendClientPortalInvite(db, { clientId: client.id, email, baseUrl: ctx.baseUrl })
  ctx.steps.invite = res.ok ? step('done', `Invite sent to ${res.to}`) : step(res.status === 400 ? 'needs_review' : 'failed', res.error)
  await save(ctx)
}

async function stepKickoff(ctx: Ctx, minutes: number) {
  if (ctx.row.kickoff_meeting_id) return
  if (ctx.steps.kickoff.status === 'done' && ctx.row.kickoff_slots?.length) {
    // Slots already proposed; refresh them only if they're in the past.
    if (Date.parse(ctx.row.kickoff_slots[0].start) > Date.now()) return
  }
  const slots = await proposeKickoffSlots(ctx.db, ctx.row.account_manager_id, minutes)
  ctx.steps.kickoff = slots.length
    ? step('done', `${slots.length} slots proposed for ${slots[0].label.split(' · ')[0]} — pick one to book it`)
    : step('needs_review', 'No free slot in the next few working days — book the kickoff from Meetings')
  await save(ctx, { kickoff_slots: slots })
}

async function stepNotify(ctx: Ctx) {
  if (finished(ctx.steps.notify)) return
  const { db, client, quote } = ctx
  const recipients = ctx.row.account_manager_id ? [ctx.row.account_manager_id] : await staffIds(db, ['owner', 'admin'])
  const review = STEP_KEYS.filter((k) => k !== 'notify' && ctx.steps[k].status === 'needs_review')
  const failed = STEP_KEYS.filter((k) => k !== 'notify' && ctx.steps[k].status === 'failed')
  const parts = [
    ctx.steps.package.status === 'done' ? `Package: ${ctx.steps.package.detail}` : null,
    ctx.steps.tasks.status === 'done' ? `${ctx.row.task_count} tasks created` : null,
    ctx.steps.invite.status === 'done' ? 'portal invite sent' : null,
    ctx.row.kickoff_slots?.length ? 'pick a kickoff slot' : null,
  ].filter(Boolean)
  const needs = [...review, ...failed].map((k) => STEP_LABEL[k].toLowerCase())
  await notifyUsers(db, {
    userIds: recipients,
    title: `New client onboarding: ${client.company_name}`,
    body: `${quote.quote_number} accepted (AED ${Number(quote.total).toLocaleString('en-AE', { minimumFractionDigits: 2 })}). ${parts.join(' · ')}${needs.length ? `. Needs you: ${needs.join(', ')}` : ''}`,
    href: `/clients/${client.id}#onboarding`,
    category: 'task_assignment',
  })
  ctx.steps.notify = step('done', ctx.row.account_manager_id ? 'Account manager notified' : 'Owner/admins notified (no account manager set)')
  await save(ctx)
}

function overallStatus(steps: Steps): OnboardingRow['status'] {
  const list = STEP_KEYS.map((k) => steps[k])
  if (list.some((s) => s.status === 'failed')) return 'failed'
  if (list.some((s) => s.status === 'needs_review' || s.status === 'pending')) return 'needs_review'
  return 'done'
}

/**
 * Start (or continue) onboarding for an accepted quotation. Returns the row,
 * or null when nothing should happen (not accepted / auto-onboarding off).
 * Never throws for a step failure — the failure is recorded on the step.
 */
export async function runQuoteOnboarding(db: SupabaseClient, quotationId: string, opts: {
  trigger: 'staff' | 'client' | 'retry' | 'cron'
  actorId?: string | null
  baseUrl?: string
  confirm?: ConfirmInput
}): Promise<OnboardingRow | null> {
  const settings = await getGrowthSettings(db)
  if (opts.trigger !== 'retry' && !settings.onboarding_auto) return null

  const { data: quote } = await db.from('quotations')
    .select('id, quote_number, status, client_id, lead_id, subject, subtotal, discount_type, discount_value, tax_amount, total, created_by, decided_at, items:quotation_items(description, quantity, unit_price, amount, sort_order)')
    .eq('id', quotationId).maybeSingle()
  if (!quote || quote.status !== 'accepted') return null
  quote.items = ((quote.items as any[]) ?? []).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))

  // Claim: one row per quotation (unique index); a second caller just reads it.
  let { data: row } = await db.from('quote_onboardings').select('*').eq('quotation_id', quotationId).maybeSingle()
  if (!row) {
    const { error } = await db.from('quote_onboardings').insert({
      quotation_id: quotationId, client_id: quote.client_id, lead_id: quote.lead_id ?? null,
      trigger: opts.trigger === 'retry' ? 'staff' : opts.trigger, started_by: opts.actorId ?? null, steps: emptySteps(),
    })
    if (error && (error as any).code !== '23505') throw new Error(error.message)
    row = (await db.from('quote_onboardings').select('*').eq('quotation_id', quotationId).single()).data
  }
  if (!row) return null
  if (row.status === 'done' && !opts.confirm) return row as OnboardingRow

  // Lock for two minutes so a double-tap / cron overlap can't run it twice at once.
  const lockUntil = new Date(Date.now() + 120_000).toISOString()
  const { data: locked } = await db.from('quote_onboardings').update({ locked_until: lockUntil, status: 'running' })
    .eq('id', row.id).or(`locked_until.is.null,locked_until.lt.${new Date().toISOString()}`).select('*').maybeSingle()
  if (!locked) return row as OnboardingRow

  const [{ data: client }, { data: lead }] = await Promise.all([
    db.from('clients').select('*').eq('id', quote.client_id).single(),
    quote.lead_id
      ? db.from('leads').select('id, status, converted_client_id, assigned_to, email, contact_name, phone').eq('id', quote.lead_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  const ctx: Ctx = {
    db, row: locked as OnboardingRow, steps: emptySteps((locked as OnboardingRow).steps), quote, client, lead,
    baseUrl: opts.baseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae', actorId: opts.actorId ?? null,
  }
  const confirm = opts.confirm

  if (confirm?.account_manager_id) {
    const { data: am } = await db.from('profiles').select('id, role, archived_at').eq('id', confirm.account_manager_id).maybeSingle()
    if (am && ['owner', 'admin', 'manager', 'member'].includes(am.role) && !am.archived_at) {
      await db.from('clients').update({ account_manager_id: am.id }).eq('id', client.id)
      client.account_manager_id = am.id
      ctx.row.account_manager_id = am.id
      await save(ctx, { account_manager_id: am.id })
    }
  }
  // A confirmation re-opens the steps it answers.
  if (confirm?.items || confirm?.skip_package) {
    if (!finished(ctx.steps.package)) ctx.steps.package = step('pending', 'Confirmed by staff')
    if (!finished(ctx.steps.tasks)) ctx.steps.tasks = step('pending', 'Waiting')
  }
  if ((confirm?.add_tasks_anyway || confirm?.skip_tasks || confirm?.role_people) && !finished(ctx.steps.tasks)) ctx.steps.tasks = step('pending', 'Confirmed by staff')
  if ((confirm?.invite_email || confirm?.skip_invite) && !finished(ctx.steps.invite)) ctx.steps.invite = step('pending', 'Waiting')

  const runners: [StepKey, () => Promise<void>][] = [
    ['client', () => stepClient(ctx)],
    ['package', () => stepPackage(ctx, confirm)],
    ['tasks', () => stepTasks(ctx, confirm)],
    ['invite', () => stepInvite(ctx, confirm)],
    ['kickoff', () => stepKickoff(ctx, settings.kickoff_minutes)],
  ]
  let lastError: string | null = null
  for (const [key, run] of runners) {
    if (key !== 'kickoff' && finished(ctx.steps[key])) continue
    try {
      await run()
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      ctx.steps[key] = step('failed', lastError)
      await save(ctx).catch(() => {})
    }
  }
  try {
    await stepNotify(ctx)
  } catch (e) {
    ctx.steps.notify = step('failed', e instanceof Error ? e.message : String(e))
  }

  const status = overallStatus(ctx.steps)
  await save(ctx, {
    status, last_error: lastError, locked_until: null,
    completed_at: status === 'done' ? (ctx.row.completed_at ?? now()) : null,
  })
  return ctx.row
}

/** Book one of the proposed kickoff slots: a real meeting (Google Meet if
 *  connected) with the account manager and the client contact, branded
 *  invite emails and reminders — same as Meetings → New. */
export async function bookKickoff(db: SupabaseClient, onboardingId: string, slotStart: string, actor: { id: string }) {
  const { data: row } = await db.from('quote_onboardings').select('*').eq('id', onboardingId).maybeSingle()
  if (!row) throw new Error('Onboarding not found')
  if (row.kickoff_meeting_id) throw new Error('The kickoff is already booked')
  const slot = ((row.kickoff_slots ?? []) as KickoffSlot[]).find((s) => s.start === slotStart)
  if (!slot) throw new Error('That slot is no longer offered — refresh and pick again')
  if (Date.parse(slot.start) < Date.now()) throw new Error('That slot has passed — use Retry to get new ones')

  const { data: client } = await db.from('clients').select('id, company_name, email, contact_person').eq('id', row.client_id).single()
  const organizerId = row.account_manager_id ?? actor.id
  const { data: organizer } = await db.from('profiles').select('id, full_name, email').eq('id', organizerId).single()
  const attendees: { name: string; email: string; role: string; user_id: string | null }[] = []
  if (organizer?.email) attendees.push({ name: organizer.full_name ?? 'Account manager', email: organizer.email, role: 'staff', user_id: organizer.id })
  if (client?.email) attendees.push({ name: client.contact_person ?? client.company_name, email: client.email, role: 'client', user_id: null })
  if (!attendees.length) throw new Error('Nobody to invite — add an email to the client or the account manager')

  const title = `Kickoff · ${client?.company_name ?? 'New client'}`
  const description = 'Welcome to Mesh Media! A short call to meet the team, confirm goals, the content plan and how approvals work.'
  let meetLink: string | null = null
  let calendarEventId: string | null = null
  let calendarSyncError: string | null = null
  if (await isGoogleCalendarConnected().catch(() => false)) {
    try {
      const r = await createMeetEvent({ title, description, startTime: slot.start, endTime: slot.end, attendeeEmails: attendees.map((a) => a.email) })
      calendarEventId = r.eventId
      meetLink = r.meetLink
    } catch (e) {
      calendarSyncError = e instanceof Error ? e.message : 'Google Calendar sync failed'
    }
  } else {
    calendarSyncError = 'Google Calendar is not connected — add a Meet link on the meeting.'
  }

  const { data: meeting, error } = await db.from('meetings').insert({
    title, description, client_id: row.client_id, organizer_id: organizerId,
    start_time: slot.start, end_time: slot.end, meet_link: meetLink,
    calendar_event_id: calendarEventId, calendar_sync_error: calendarSyncError,
  }).select('*').single()
  if (error) throw new Error(error.message)
  const { data: created } = await db.from('meeting_attendees').insert(attendees.map((a) => ({ ...a, meeting_id: meeting.id }))).select('*')

  for (const a of created ?? []) {
    await sendMeetingEmail(a.email, 'invite', {
      attendeeName: a.name, title, description, startTime: slot.start, endTime: slot.end, meetLink, organizerName: organizer?.full_name ?? 'Mesh Media',
    }).catch(() => {})
    const reminders = await scheduleAttendeeReminders(a, meeting, organizer?.full_name ?? 'Mesh Media').catch(() => null)
    if (reminders) await db.from('meeting_attendees').update(reminders).eq('id', a.id)
  }

  const steps = { ...(row.steps ?? {}), kickoff: step('done', `Booked ${slot.label}${meetLink ? ' · Meet link sent' : ''}`) }
  await db.from('quote_onboardings').update({ kickoff_meeting_id: meeting.id, steps }).eq('id', onboardingId)
  return meeting
}

/** Rows for one client, newest first (managers' card on the client page). */
export async function onboardingsForClient(db: SupabaseClient, clientId: string) {
  const { data } = await db.from('quote_onboardings')
    .select('*, quote:quotations(quote_number, total, subject, items:quotation_items(description, quantity, unit_price, amount, sort_order))')
    .eq('client_id', clientId).order('created_at', { ascending: false }).limit(5)
  return (data ?? []).map((r: any) => ({ ...r, steps: emptySteps(r.steps) }))
}

