import { randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { dubaiToday } from '@/lib/cockpit/dates'
import { notifyUsers } from '@/lib/notify'

/**
 * Bills & renewals (supabase/migrations/20261217140000_bills_renewals.sql).
 *
 * A bill is something the agency pays on known dates: office rent in
 * cheques, a software subscription, or a document that has to be renewed
 * (trade licence, visas). Each bill has dues (date + amount, optional
 * cheque details). A due is paid by one or more payments; every payment is
 * a company expense — created with it, or an existing expense linked to it,
 * so nothing is ever counted twice. Paid = sum of its payments; pending =
 * amount − paid.
 *
 * Subscriptions and documents renew: once a due is fully paid, the next one
 * is added automatically (date moved on by the bill's frequency).
 *
 * Reminders: a daily job (app/api/cron/bill-reminders) tells the owner
 * before each due (bill.remind_days, default 14/7/3/1/0 days) and then while
 * it's overdue (1, 3, 7 days, then weekly) — in-app + phone push, owner only.
 */

export const BILL_KINDS = ['instalments', 'subscription', 'document'] as const
export const BILL_FREQUENCIES = ['monthly', 'quarterly', 'half_yearly', 'yearly', 'two_yearly', 'three_yearly'] as const
export const PAYMENT_METHODS = ['cash', 'cheque', 'bank_transfer', 'card', 'other'] as const
/** The expenses.category CHECK (supabase/schema.sql). */
export const EXPENSE_CATEGORIES = ['software', 'ads', 'freelancer', 'office', 'travel', 'other'] as const

export type BillKind = (typeof BILL_KINDS)[number]
export type BillFrequency = (typeof BILL_FREQUENCIES)[number]
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]
export type DueStatus = 'paid' | 'part_paid' | 'overdue' | 'due_soon' | 'upcoming'

export const FREQUENCY_MONTHS: Record<BillFrequency, number> = {
  monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12, two_yearly: 24, three_yearly: 36,
}

export type BillPaymentRow = {
  id: string; due_id: string; amount: number; paid_on: string; method: PaymentMethod
  reference: string | null; expense_id: string | null; notes: string | null; created_at: string
}
export type BillDueRow = {
  id: string; bill_id: string; due_date: string; amount: number; label: string | null
  cheque_number: string | null; cheque_date: string | null; cheque_bank: string | null; notes: string | null
}
export type BillRow = {
  id: string; name: string; kind: BillKind; vendor: string | null; category: string; reference: string | null
  frequency: BillFrequency | null; amount: number | null; remind_days: number[]; status: 'active' | 'ended'
  notes: string | null; created_at: string
}
export type BillDue = BillDueRow & { payments: BillPaymentRow[]; paid: number; pending: number; status: DueStatus; days_left: number }
export type Bill = BillRow & {
  dues: BillDue[]
  total: number; paid: number; pending: number
  next_due: BillDue | null
  overdue: number
}

const round2 = (n: number) => Math.round(n * 100) / 100
const num = (v: unknown) => (v == null || v === '' ? 0 : Number(v) || 0)
export const isIsoDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`))

/** Whole days from today (Dubai) to `day` — negative once it has passed. */
export const daysUntil = (day: string, today = dubaiToday()) =>
  Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400_000)

/** Same day `months` later, clamped to the month's end (31 Jan + 1 → 28/29 Feb). */
export function addMonths(day: string, months: number) {
  const [y, m, d] = day.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  first.setUTCDate(Math.min(d, last))
  return first.toISOString().slice(0, 10)
}

export function dueStatus(due: { due_date: string; amount: number }, paid: number, today = dubaiToday()): DueStatus {
  const pending = round2(num(due.amount) - paid)
  if (pending <= 0) return 'paid'
  const left = daysUntil(due.due_date, today)
  if (left < 0) return 'overdue'
  if (paid > 0) return 'part_paid'
  return left <= 14 ? 'due_soon' : 'upcoming'
}

/** Bills with their dues, payments and paid / pending totals. */
export async function loadBills(db: SupabaseClient, opts: { id?: string } = {}): Promise<Bill[]> {
  let bq = db.from('bills').select('id, name, kind, vendor, category, reference, frequency, amount, remind_days, status, notes, created_at').order('name')
  if (opts.id) bq = bq.eq('id', opts.id)
  const { data: bills, error } = await bq
  if (error) throw new Error(error.message)
  if (!bills?.length) return []
  const ids = bills.map((b) => b.id)
  const { data: dues, error: dErr } = await db.from('bill_dues')
    .select('id, bill_id, due_date, amount, label, cheque_number, cheque_date, cheque_bank, notes')
    .in('bill_id', ids).order('due_date')
  if (dErr) throw new Error(dErr.message)
  const dueIds = (dues ?? []).map((d) => d.id)
  const { data: pays, error: pErr } = dueIds.length
    ? await db.from('bill_payments').select('id, due_id, amount, paid_on, method, reference, expense_id, notes, created_at').in('due_id', dueIds).order('paid_on')
    : { data: [], error: null }
  if (pErr) throw new Error(pErr.message)

  const today = dubaiToday()
  const byDue = new Map<string, BillPaymentRow[]>()
  for (const p of (pays ?? []) as BillPaymentRow[]) byDue.set(p.due_id, [...(byDue.get(p.due_id) ?? []), { ...p, amount: num(p.amount) }])

  return (bills as BillRow[]).map((b) => {
    const list: BillDue[] = ((dues ?? []) as BillDueRow[]).filter((d) => d.bill_id === b.id).map((d) => {
      const payments = byDue.get(d.id) ?? []
      const paid = round2(payments.reduce((s, p) => s + p.amount, 0))
      const amount = num(d.amount)
      return { ...d, amount, payments, paid, pending: Math.max(0, round2(amount - paid)), status: dueStatus({ due_date: d.due_date, amount }, paid, today), days_left: daysUntil(d.due_date, today) }
    })
    const open = list.filter((d) => d.pending > 0)
    return {
      ...b,
      amount: b.amount == null ? null : num(b.amount),
      dues: list,
      total: round2(list.reduce((s, d) => s + d.amount, 0)),
      paid: round2(list.reduce((s, d) => s + d.paid, 0)),
      pending: round2(open.reduce((s, d) => s + d.pending, 0)),
      overdue: round2(open.filter((d) => d.status === 'overdue').reduce((s, d) => s + d.pending, 0)),
      next_due: open[0] ?? null,
    }
  })
}

/** "Cheque 2 of 4" / "15 Dec 2026" — how a due is named in expenses and alerts. */
export function dueName(due: Pick<BillDueRow, 'label' | 'due_date'>) {
  return due.label?.trim() || new Date(`${due.due_date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

const fmtAED = (n: number) => `AED ${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
const fmtDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/**
 * Record a payment against a due. Creates the company expense for it — or,
 * with `expenseId`, links an expense that already exists (no duplicate).
 * For subscriptions / documents, a fully paid due adds the next one.
 */
export async function recordPayment(db: SupabaseClient, input: {
  dueId: string; amount: number; paidOn: string; method: PaymentMethod
  reference?: string | null; notes?: string | null; expenseId?: string | null; userId: string | null
}) {
  const { data: due } = await db.from('bill_dues').select('id, bill_id, due_date, amount, label').eq('id', input.dueId).maybeSingle()
  if (!due) return { error: 'That due date no longer exists', status: 404 as const }
  const { data: bill } = await db.from('bills').select('id, name, kind, vendor, category, frequency, amount, status').eq('id', due.bill_id).single()
  if (!bill) return { error: 'Bill not found', status: 404 as const }

  const paymentId = randomUUID()
  let expenseId = input.expenseId ?? null
  let createdExpense = false
  if (expenseId) {
    const { data: exp } = await db.from('expenses').select('id').eq('id', expenseId).maybeSingle()
    if (!exp) return { error: 'That expense doesn’t exist', status: 400 as const }
    const { data: taken } = await db.from('bill_payments').select('id').eq('expense_id', expenseId).maybeSingle()
    if (taken) return { error: 'That expense is already linked to a bill payment', status: 409 as const }
  } else {
    const { data: prior } = await db.from('bill_payments').select('amount').eq('due_id', due.id)
    const paidBefore = (prior ?? []).reduce((s, p) => s + num(p.amount), 0)
    const part = round2(paidBefore + input.amount) < round2(num(due.amount)) || paidBefore > 0
    const description = `${bill.name} — ${dueName(due)}${part ? ' (part payment)' : ''}`
    const category = (EXPENSE_CATEGORIES as readonly string[]).includes(bill.category) ? bill.category : 'other'
    const { data: exp, error } = await db.from('expenses').insert({
      description, amount: round2(input.amount), date: input.paidOn, category, vendor: bill.vendor,
      receipt_notes: [input.method === 'cheque' && input.reference ? `Cheque ${input.reference}` : input.reference, input.notes].filter(Boolean).join('\n') || null,
      source: 'bill', source_key: `bill_payment:${paymentId}`, created_by: input.userId,
    }).select('id').single()
    if (error) return { error: error.message, status: 400 as const }
    expenseId = exp.id
    createdExpense = true
  }

  const { data: payment, error } = await db.from('bill_payments').insert({
    id: paymentId, due_id: due.id, amount: round2(input.amount), paid_on: input.paidOn, method: input.method,
    reference: input.reference || null, notes: input.notes || null, expense_id: expenseId, created_by: input.userId,
  }).select().single()
  if (error) {
    if (createdExpense) await db.from('expenses').delete().eq('id', expenseId!)
    return { error: error.message, status: 400 as const }
  }

  // Renewing bills: once this due is fully paid, line up the next one.
  if (bill.kind !== 'instalments' && bill.frequency && bill.status === 'active') {
    const { data: all } = await db.from('bill_payments').select('amount').eq('due_id', due.id)
    const paid = (all ?? []).reduce((s, p) => s + num(p.amount), 0)
    if (round2(paid) >= round2(num(due.amount))) {
      const { data: later } = await db.from('bill_dues').select('id').eq('bill_id', bill.id).gt('due_date', due.due_date).limit(1)
      if (!later?.length) {
        await db.from('bill_dues').insert({
          bill_id: bill.id, due_date: addMonths(due.due_date, FREQUENCY_MONTHS[bill.frequency as BillFrequency]),
          amount: bill.amount ?? due.amount,
        })
      }
    }
  }
  return { payment, expenseId, createdExpense }
}

/** Remove a payment. The expense it created goes too; a linked expense that
 *  was typed in separately is kept (only unlinked). */
export async function deletePayment(db: SupabaseClient, id: string) {
  const { data: p } = await db.from('bill_payments').select('id, expense_id').eq('id', id).maybeSingle()
  if (!p) return { error: 'Payment not found', status: 404 as const }
  const { error } = await db.from('bill_payments').delete().eq('id', id)
  if (error) return { error: error.message, status: 400 as const }
  if (p.expense_id) await db.from('expenses').delete().eq('id', p.expense_id).eq('source', 'bill').eq('source_key', `bill_payment:${id}`)
  return { ok: true }
}

/** Overdue reminder steps: 1, 3 and 7 days late, then every week. */
function overdueStep(left: number) {
  const late = -left
  if (late < 1) return null
  if (late < 3) return -1
  if (late < 7) return -3
  return -7 * Math.floor(late / 7)
}

/** The reminder step a due has reached today (null = nothing to say). Only
 *  the latest step counts, so a missed day never sends a backlog. */
export function reminderStep(left: number, remindDays: number[]) {
  if (left < 0) return overdueStep(left)
  const crossed = remindDays.filter((d) => d >= 0 && left <= d)
  return crossed.length ? Math.min(...crossed) : null
}

/** Daily: remind the owner (in-app + phone) about each unpaid due once per step. */
export async function sendBillReminders(db: SupabaseClient, opts: { dryRun?: boolean } = {}) {
  const bills = (await loadBills(db)).filter((b) => b.status === 'active')
  const { data: owners } = await db.from('profiles').select('id').eq('role', 'owner')
  const to = (owners ?? []).map((o) => o.id as string)
  const out: { bill: string; due: string; step: number; title: string }[] = []
  for (const b of bills) {
    for (const d of b.dues) {
      if (d.pending <= 0) continue
      const step = reminderStep(d.days_left, b.remind_days?.length ? b.remind_days : [14, 7, 3, 1, 0])
      if (step == null) continue
      const what = b.kind === 'document' ? 'renewal' : b.kind === 'subscription' ? 'renewal' : 'payment'
      const title = d.days_left < 0
        ? `${b.name}: ${fmtAED(d.pending)} overdue`
        : d.days_left === 0
          ? `${b.name} ${b.kind === 'instalments' ? 'is due' : 'renews'} today`
          : `${b.name} ${b.kind === 'instalments' ? 'due' : 'renews'} in ${d.days_left} day${d.days_left === 1 ? '' : 's'}`
      const bits = [
        b.kind === 'instalments' ? dueName(d) : null,
        d.days_left < 0 ? `was due ${fmtDay(d.due_date)}` : `${fmtAED(d.pending)} on ${fmtDay(d.due_date)}`,
        d.paid > 0 ? `${fmtAED(d.paid)} paid so far` : null,
        d.cheque_number ? `cheque #${d.cheque_number}` : null,
      ].filter(Boolean)
      if (opts.dryRun) { out.push({ bill: b.name, due: d.due_date, step, title }); continue }
      // Claim the step first so two runs can never both send it.
      const { data: claimed } = await db.from('bill_reminders_sent')
        .upsert({ due_id: d.id, step }, { onConflict: 'due_id,step', ignoreDuplicates: true }).select('due_id')
      if (!claimed?.length) continue
      await notifyUsers(db, {
        userIds: to, title, body: `${bits.join(' · ')}${what === 'renewal' && b.reference ? ` · ${b.reference}` : ''}${b.kind === 'subscription' && d.days_left >= 0 ? ` — it will charge again. Keep it, or cancel before ${fmtDay(d.due_date)}.` : ''}`,
        href: `/finance/bills?bill=${b.id}`, category: 'critical_alert', email: false,
      }).catch(() => {})
      out.push({ bill: b.name, due: d.due_date, step, title })
    }
  }
  return out
}

