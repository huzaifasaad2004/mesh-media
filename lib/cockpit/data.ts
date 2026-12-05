import type { SupabaseClient } from '@supabase/supabase-js'
import { rateToAED, round2 } from '@/lib/fx'

/**
 * Shared readers for the owner cockpit. All take a SERVICE-ROLE client and
 * must only be called after the caller's permissions were checked.
 */

export const num = (v: unknown) => Number(v ?? 0) || 0
export const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

/** Supabase returns at most 1000 rows per request — page through (bounded). */
export async function fetchAll<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, maxPages = 30) {
  const out: T[] = []
  for (let page = 0; page < maxPages; page++) {
    const { data, error } = await query(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

/** Unique, non-empty ids, in chunks small enough for a PostgREST `in` filter. */
export function chunks(ids: (string | null | undefined)[], size = 150) {
  const unique = Array.from(new Set(ids.filter((x): x is string => !!x)))
  const out: string[][] = []
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size))
  return out
}

/* ───────────── money received ───────────── */

export type Receipt = {
  date: string
  invoiceId: string
  invoiceNumber: string | null
  clientId: string | null
  clientName: string
  /** Cash that came in (incl. VAT). */
  gross: number
  /** Revenue: the pre-VAT share of it (same rule as /api/finance/reports). */
  net: number
}

const preVatShare = (amount: number, invoice: { total?: number | null; tax_amount?: number | null } | null) => {
  const total = num(invoice?.total)
  if (total <= 0) return amount
  return amount * (Math.max(0, total - num(invoice?.tax_amount)) / total)
}

/** Payments received between two Dubai dates (inclusive), plus older invoices
 *  marked paid before part-payments existed (no payment rows). */
export async function receiptsBetween(db: SupabaseClient, start: string, end: string): Promise<Receipt[]> {
  const [payments, legacy] = await Promise.all([
    fetchAll<any>((a, b) => db.from('invoice_payments')
      .select('invoice_id, amount, payment_date, invoice:invoices(invoice_number, total, tax_amount, client_id, client:clients(company_name))')
      .gte('payment_date', start).lte('payment_date', end).range(a, b)),
    fetchAll<any>((a, b) => db.from('invoices')
      .select('id, invoice_number, total, tax_amount, paid_date, client_id, client:clients(company_name), payments:invoice_payments(id)')
      .eq('status', 'paid').gte('paid_date', start).lte('paid_date', end).range(a, b)),
  ])
  const out: Receipt[] = []
  for (const p of payments) {
    const inv = one<any>(p.invoice)
    if (!inv || !p.payment_date) continue
    const gross = num(p.amount)
    out.push({
      date: p.payment_date, invoiceId: p.invoice_id, invoiceNumber: inv.invoice_number ?? null,
      clientId: inv.client_id ?? null, clientName: one<any>(inv.client)?.company_name ?? 'Unknown client',
      gross, net: preVatShare(gross, inv),
    })
  }
  for (const inv of legacy) {
    if (!inv.paid_date || (inv.payments?.length ?? 0) > 0) continue
    out.push({
      date: inv.paid_date, invoiceId: inv.id, invoiceNumber: inv.invoice_number ?? null,
      clientId: inv.client_id ?? null, clientName: one<any>(inv.client)?.company_name ?? 'Unknown client',
      gross: num(inv.total), net: Math.max(0, num(inv.total) - num(inv.tax_amount)),
    })
  }
  return out
}

/* ───────────── open invoices ───────────── */

export type OpenInvoice = { id: string; number: string | null; clientId: string | null; client: string; dueDate: string | null; owed: number; status: string }

export async function openInvoices(db: SupabaseClient): Promise<OpenInvoice[]> {
  const rows = await fetchAll<any>((a, b) => db.from('invoices')
    .select('id, invoice_number, total, amount_paid, status, due_date, client_id, client:clients(company_name)')
    .in('status', ['sent', 'overdue', 'partially_paid']).range(a, b))
  return rows.map((i) => ({
    id: i.id, number: i.invoice_number ?? null, clientId: i.client_id ?? null,
    client: one<any>(i.client)?.company_name ?? 'Unknown client', dueDate: i.due_date ?? null,
    owed: round2(Math.max(0, num(i.total) - num(i.amount_paid))), status: i.status,
  })).filter((i) => i.owed > 0)
}

/* ───────────── salaries → AED per hour ───────────── */

/** Working hours a full-time month is costed over (22 days × 8 h). */
export const WORK_HOURS_PER_MONTH = (() => {
  const v = Number(process.env.COCKPIT_WORK_HOURS_PER_MONTH)
  return v >= 40 && v <= 300 ? v : 176
})()

const MONTHLY_FACTOR: Record<string, number> = { monthly: 1, 'bi-weekly': 26 / 12, weekly: 52 / 12 }

export type SalaryCost = { userId: string; monthlyAED: number; hourlyAED: number; currency: string; rate: number }

/** Each person's monthly salary in AED for a period (the salary in force at
 *  the period's end, else the latest one that overlapped it). PAYROLL DATA —
 *  only for owner/admin/payroll viewers. */
export async function salaryCosts(db: SupabaseClient, start: string, end: string): Promise<Map<string, SalaryCost>> {
  const { data, error } = await db.from('salaries')
    .select('profile_id, amount, currency, pay_period, effective_from, effective_to')
    .lte('effective_from', end)
  if (error) throw new Error(error.message)
  const pick = new Map<string, any>()
  for (const s of data ?? []) {
    if (s.effective_to && s.effective_to < start) continue
    const cur = pick.get(s.profile_id)
    if (!cur || String(s.effective_from) > String(cur.effective_from)) pick.set(s.profile_id, s)
  }
  const rates: Record<string, number> = {}
  const out = new Map<string, SalaryCost>()
  for (const [userId, s] of Array.from(pick.entries())) {
    const currency = String(s.currency || 'AED').toUpperCase()
    if (rates[currency] === undefined) {
      rates[currency] = await rateToAED(db, currency).then((r) => r.rate).catch(() => NaN)
    }
    const rate = rates[currency]
    if (!(rate > 0)) continue // unknown currency — leave out rather than guess
    const monthlyAED = num(s.amount) * (MONTHLY_FACTOR[s.pay_period] ?? 1) * rate
    out.set(userId, { userId, monthlyAED: round2(monthlyAED), hourlyAED: monthlyAED / WORK_HOURS_PER_MONTH, currency, rate })
  }
  return out
}

/* ───────────── hours ───────────── */

export type HoursRow = { userId: string; clientId: string | null; minutes: number; date: string }

/** Logged time between two Dubai dates. A running timer counts up to now.
 *  Each entry is attributed to a client directly, or through its task or
 *  project. (Mesh Tracker writes into time_entries, and deleting a tracker
 *  block already takes its minutes off — so this is the single source.) */
export async function hoursBetween(db: SupabaseClient, start: string, end: string): Promise<HoursRow[]> {
  const rows = await fetchAll<any>((a, b) => db.from('time_entries')
    .select('user_id, client_id, task_id, project_id, minutes, started_at, ended_at, entry_date')
    .gte('entry_date', start).lte('entry_date', end).range(a, b))

  const taskIds = rows.filter((r) => !r.client_id && r.task_id).map((r) => r.task_id)
  const projectIds = rows.filter((r) => !r.client_id && r.project_id).map((r) => r.project_id)
  const taskClient = new Map<string, { client: string | null; project: string | null }>()
  for (const ids of chunks(taskIds)) {
    const { data } = await db.from('tasks').select('id, client_id, project_id').in('id', ids)
    for (const t of data ?? []) {
      taskClient.set(t.id, { client: t.client_id ?? null, project: t.project_id ?? null })
      if (!t.client_id && t.project_id) projectIds.push(t.project_id)
    }
  }
  const projectClient = new Map<string, string | null>()
  for (const ids of chunks(projectIds)) {
    const { data } = await db.from('projects').select('id, client_id').in('id', ids)
    for (const p of data ?? []) projectClient.set(p.id, p.client_id ?? null)
  }

  const now = Date.now()
  return rows.map((r) => {
    const running = r.started_at && !r.ended_at
    const minutes = running ? Math.max(0, Math.round((now - Date.parse(r.started_at)) / 60000)) : num(r.minutes)
    const viaTask = r.task_id ? taskClient.get(r.task_id) : undefined
    const projectId = r.project_id ?? viaTask?.project ?? null
    const clientId = r.client_id ?? viaTask?.client ?? (projectId ? projectClient.get(projectId) ?? null : null)
    return { userId: r.user_id, clientId, minutes: Math.min(minutes, 24 * 60), date: r.entry_date }
  })
}

/** Names for profile ids. */
export async function profileNames(db: SupabaseClient, ids: (string | null | undefined)[]) {
  const out = new Map<string, { name: string; avatar_url: string | null }>()
  for (const chunk of chunks(ids)) {
    const { data } = await db.from('profiles').select('id, full_name, email, avatar_url').in('id', chunk)
    for (const p of data ?? []) out.set(p.id, { name: p.full_name || p.email || 'Team member', avatar_url: p.avatar_url ?? null })
  }
  return out
}
