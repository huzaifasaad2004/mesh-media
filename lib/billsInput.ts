import { BILL_FREQUENCIES, BILL_KINDS, EXPENSE_CATEGORIES, PAYMENT_METHODS, isIsoDay, type BillFrequency, type BillKind, type PaymentMethod } from '@/lib/bills'

/** Request-body checking for /api/bills/* — only known fields get through. */

const text = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const money = (v: unknown) => {
  if (v == null || v === '') return null
  const n = Math.round(Number(v) * 100) / 100
  return Number.isFinite(n) && n >= 0 && n < 1e10 ? n : NaN
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** Bill fields. `partial` = PUT (only what was sent). */
export function parseBill(body: any, partial = false): Parsed<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  const has = (k: string) => body && Object.prototype.hasOwnProperty.call(body, k)
  if (!partial || has('name')) {
    const name = text(body?.name, 120)
    if (!name) return { ok: false, error: 'Give the bill a name' }
    out.name = name
  }
  if (!partial || has('kind')) {
    const kind = body?.kind ?? 'instalments'
    if (!(BILL_KINDS as readonly string[]).includes(kind)) return { ok: false, error: 'Unknown bill type' }
    out.kind = kind as BillKind
  }
  if (has('category')) {
    if (!(EXPENSE_CATEGORIES as readonly string[]).includes(body.category)) return { ok: false, error: 'Unknown expense category' }
    out.category = body.category
  }
  if (has('frequency')) {
    const f = body.frequency || null
    if (f && !(BILL_FREQUENCIES as readonly string[]).includes(f)) return { ok: false, error: 'Unknown frequency' }
    out.frequency = f as BillFrequency | null
  }
  if (has('amount')) {
    const a = money(body.amount)
    if (Number.isNaN(a)) return { ok: false, error: 'Check the amount' }
    out.amount = a
  }
  if (has('remind_days')) {
    const days = Array.isArray(body.remind_days) ? body.remind_days.map(Number).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 120) : null
    if (!days) return { ok: false, error: 'Reminder days must be a list of numbers' }
    out.remind_days = Array.from(new Set<number>(days)).sort((a, b) => b - a)
  }
  if (has('status')) {
    if (body.status !== 'active' && body.status !== 'ended') return { ok: false, error: 'Unknown status' }
    out.status = body.status
  }
  for (const k of ['vendor', 'reference']) if (has(k)) out[k] = text(body[k], 160)
  if (has('notes')) out.notes = text(body.notes, 2000)
  return { ok: true, value: out }
}

/** One due (date + amount + optional cheque). */
export function parseDue(body: any, partial = false): Parsed<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  const has = (k: string) => body && Object.prototype.hasOwnProperty.call(body, k)
  if (!partial || has('due_date')) {
    if (!isIsoDay(body?.due_date)) return { ok: false, error: 'Pick the due date' }
    out.due_date = body.due_date
  }
  if (!partial || has('amount')) {
    const a = money(body?.amount)
    if (a == null || Number.isNaN(a)) return { ok: false, error: 'Enter the amount due' }
    out.amount = a
  }
  if (has('cheque_date')) {
    if (body.cheque_date && !isIsoDay(body.cheque_date)) return { ok: false, error: 'Check the cheque date' }
    out.cheque_date = body.cheque_date || null
  }
  for (const k of ['label', 'cheque_number', 'cheque_bank']) if (has(k)) out[k] = text(body[k], 80)
  if (has('notes')) out.notes = text(body.notes, 2000)
  return { ok: true, value: out }
}

export function parsePayment(body: any): Parsed<{ amount: number; paidOn: string; method: PaymentMethod; reference: string | null; notes: string | null; expenseId: string | null }> {
  const amount = money(body?.amount)
  if (amount == null || Number.isNaN(amount) || amount <= 0) return { ok: false, error: 'Enter the amount paid' }
  if (!isIsoDay(body?.paid_on)) return { ok: false, error: 'Pick the date it was paid' }
  const method = body?.method ?? 'cash'
  if (!(PAYMENT_METHODS as readonly string[]).includes(method)) return { ok: false, error: 'Unknown payment method' }
  const expenseId = body?.expense_id ?? null
  if (expenseId != null && (typeof expenseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(expenseId))) return { ok: false, error: 'Unknown expense' }
  return { ok: true, value: { amount, paidOn: body.paid_on, method, reference: text(body?.reference, 80), notes: text(body?.notes, 2000), expenseId } }
}

export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)
