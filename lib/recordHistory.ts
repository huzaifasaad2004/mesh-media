import type { SupabaseClient } from '@supabase/supabase-js'

/** Per-record change history (record_changes, written by DB triggers — see
 *  supabase/migrations/20261206120000_people_ops.sql) turned into readable
 *  lines: "Total: AED 1,200.00 → AED 1,450.00". Formatting lives here so the
 *  website and the phone app show exactly the same thing. */

export const HISTORY_TABLES = ['invoices', 'quotations', 'expenses', 'clients', 'salaries', 'salary_payments'] as const
export type HistoryTable = (typeof HISTORY_TABLES)[number]

/** activity_log entity types that describe the same records — their
 *  non-edit events ("sent", "paid", "converted") are merged in. */
export const ACTIVITY_TYPES: Record<HistoryTable, string[]> = {
  invoices: ['invoice'], quotations: ['quotation'], expenses: ['expense'], clients: ['client'],
  salaries: ['salary'], salary_payments: ['salary_payment', 'salary'],
}

const LABELS: Record<string, string> = {
  status: 'Status', total: 'Total', subtotal: 'Subtotal', tax_rate: 'VAT rate', tax_amount: 'VAT', amount: 'Amount',
  amount_paid: 'Amount paid', discount_type: 'Discount type', discount_value: 'Discount', issue_date: 'Issue date',
  due_date: 'Due date', paid_date: 'Paid on', expiry_date: 'Valid until', notes: 'Notes', terms: 'Terms', subject: 'Subject',
  client_id: 'Client', project_id: 'Project', contract_id: 'Contract', invoice_number: 'Invoice number',
  quote_number: 'Quote number', retainer_period: 'Retainer month', decline_reason: 'Decline reason', decided_at: 'Decided',
  converted_invoice_id: 'Converted to invoice', signature_name: 'Signed by', category: 'Category', description: 'Description',
  date: 'Date', receipt_url: 'Receipt', receipt_notes: 'Receipt notes', is_recurring: 'Recurring', created_by: 'Added by',
  company_name: 'Company', industry: 'Industry', website: 'Website', email: 'Email', phone: 'Phone', address: 'Address',
  monthly_retainer: 'Monthly retainer', drive_folder_url: 'Drive folder', contact_person: 'Contact person',
  portal_enabled: 'Client portal', auto_invoice_retainer: 'Auto retainer invoice', profile_id: 'Person', currency: 'Currency',
  pay_period: 'Pay period', effective_from: 'Effective from', effective_to: 'Effective to', payment_date: 'Payment date',
  period: 'Month', salary_id: 'Salary', source: 'Source', vat_amount: 'VAT', trn: 'TRN',
}
const MONEY = new Set(['total', 'subtotal', 'tax_amount', 'amount', 'amount_paid', 'monthly_retainer', 'vat_amount'])
const AED_TABLES = new Set<HistoryTable>(['invoices', 'quotations', 'expenses', 'clients'])
const LINKS = new Set(['client_id', 'project_id', 'profile_id', 'created_by'])

export const fieldLabel = (k: string) =>
  LABELS[k] ?? k.replace(/_id$/, '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

const fmtDate = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function formatValue(table: HistoryTable, key: string, v: unknown, names: Map<string, string>): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (MONEY.has(key) && (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))))) {
    const n = Number(v).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    return AED_TABLES.has(table) ? `AED ${n}` : n
  }
  if (key === 'tax_rate' || key === 'discount_value') return String(v)
  if (LINKS.has(key) && typeof v === 'string') return names.get(v) ?? 'Someone else'
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return fmtDate(v)
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })
    if (key === 'status' || key === 'pay_period' || key === 'category' || key === 'discount_type' || key === 'source') {
      return v.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
    }
    return v
  }
  if (typeof v === 'number') return v.toLocaleString('en-AE')
  return JSON.stringify(v).slice(0, 120)
}

export type HistoryEntry = {
  id: string
  at: string
  kind: 'create' | 'update' | 'delete' | 'event'
  actor: { id: string; name: string; avatar_url: string | null } | null
  summary: string
  changes: { field: string; label: string; from: string; to: string }[]
}

type ChangeRow = { id: number; action: 'create' | 'update' | 'delete'; changes: Record<string, [unknown, unknown]>; label: string | null; actor_id: string | null; changed_at: string }
type EventRow = { id: string; action: string; entity_label: string | null; actor_id: string | null; actor_email: string | null; created_at: string }

const VERB: Record<string, string> = {
  send: 'Sent', pay: 'Recorded a payment', convert: 'Converted', approve: 'Approved', reject: 'Rejected',
  sign: 'Signed', remind: 'Sent a reminder', archive: 'Archived', restore: 'Restored', run: 'Ran',
}

/** Resolve names (actors + linked clients/projects/people) and build the
 *  readable entries, newest first. `lookup` must be a service-role client:
 *  it only reads names, after the caller's access to the record was checked. */
export async function buildHistory(lookup: SupabaseClient, table: HistoryTable, rows: ChangeRow[], events: EventRow[]): Promise<HistoryEntry[]> {
  const people = new Set<string>(), clients = new Set<string>(), projects = new Set<string>()
  for (const r of rows) {
    if (r.actor_id) people.add(r.actor_id)
    for (const [k, pair] of Object.entries(r.changes ?? {})) {
      for (const v of pair ?? []) {
        if (typeof v !== 'string') continue
        if (k === 'client_id') clients.add(v)
        else if (k === 'project_id') projects.add(v)
        else if (k === 'profile_id' || k === 'created_by') people.add(v)
      }
    }
  }
  for (const e of events) if (e.actor_id) people.add(e.actor_id)

  const [p, c, pr] = await Promise.all([
    people.size ? lookup.from('profiles').select('id, full_name, email, avatar_url').in('id', Array.from(people)) : Promise.resolve({ data: [] as any[] }),
    clients.size ? lookup.from('clients').select('id, company_name').in('id', Array.from(clients)) : Promise.resolve({ data: [] as any[] }),
    projects.size ? lookup.from('projects').select('id, name').in('id', Array.from(projects)) : Promise.resolve({ data: [] as any[] }),
  ])
  const profiles = new Map<string, any>((p.data ?? []).map((x: any) => [x.id, x]))
  const names = new Map<string, string>([
    ...(p.data ?? []).map((x: any) => [x.id, x.full_name || x.email || 'Team member'] as [string, string]),
    ...(c.data ?? []).map((x: any) => [x.id, x.company_name] as [string, string]),
    ...(pr.data ?? []).map((x: any) => [x.id, x.name] as [string, string]),
  ])
  const actor = (id: string | null) => {
    const x = id ? profiles.get(id) : null
    return x ? { id: x.id, name: x.full_name || x.email || 'Team member', avatar_url: x.avatar_url ?? null } : null
  }

  const out: HistoryEntry[] = rows.map((r) => {
    const changes = Object.entries(r.changes ?? {}).map(([k, pair]) => ({
      field: k, label: fieldLabel(k),
      from: formatValue(table, k, pair?.[0], names), to: formatValue(table, k, pair?.[1], names),
    }))
    const summary = r.action === 'create' ? 'Created' : r.action === 'delete' ? 'Deleted'
      : changes.length === 1 ? `Changed ${changes[0].label.toLowerCase()}` : `Changed ${changes.length} fields`
    return { id: `c${r.id}`, at: r.changed_at, kind: r.action, actor: actor(r.actor_id), summary, changes: r.action === 'update' ? changes : changes.filter((x) => x.to !== '—') }
  })
  for (const e of events) {
    out.push({
      id: `a${e.id}`, at: e.created_at, kind: 'event',
      actor: actor(e.actor_id) ?? (e.actor_email ? { id: '', name: e.actor_email, avatar_url: null } : null),
      summary: `${VERB[e.action] ?? e.action.replace(/_/g, ' ').replace(/^\w/, (x) => x.toUpperCase())}${e.entity_label ? ` · ${e.entity_label}` : ''}`,
      changes: [],
    })
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1))
}
