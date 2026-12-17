'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { ArrowLeft, CalendarClock, Plus, Trash2, Pencil, Link2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { Bill, BillDue } from '@/lib/bills'

const inputClass = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent'
const labelClass = 'block text-sm font-medium text-gray-700 mb-1'

const KIND_LABEL = { instalments: 'Instalments', subscription: 'Subscription', document: 'Document renewal' } as const
const FREQ_LABEL: Record<string, string> = { monthly: 'Monthly', quarterly: 'Every 3 months', half_yearly: 'Every 6 months', yearly: 'Yearly', two_yearly: 'Every 2 years', three_yearly: 'Every 3 years' }
const CATS: Record<string, string> = { office: 'Office & Rent', software: 'IT & Software', ads: 'Advertising', freelancer: 'Salaries & Freelancers', travel: 'Travel', other: 'Other' }
const METHODS: Record<string, string> = { cash: 'Cash', cheque: 'Cheque', bank_transfer: 'Bank transfer', card: 'Card', other: 'Other' }
const STATUS: Record<BillDue['status'], { label: string; cls: string }> = {
  paid: { label: 'Paid', cls: 'bg-emerald-50 text-emerald-700' },
  part_paid: { label: 'Part paid', cls: 'bg-amber-50 text-amber-700' },
  overdue: { label: 'Overdue', cls: 'bg-red-50 text-red-700' },
  due_soon: { label: 'Due soon', cls: 'bg-amber-50 text-amber-700' },
  upcoming: { label: 'Upcoming', cls: 'bg-gray-100 text-gray-600' },
}
const today = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)

async function call(path: string, method: string, body?: unknown) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong')
  return json
}

export default function BillsPage() {
  return <Suspense><Bills /></Suspense>
}

function Bills() {
  const params = useSearchParams()
  const focus = params.get('bill')
  const toast = useToast()
  const [bills, setBills] = useState<Bill[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [paying, setPaying] = useState<{ bill: Bill; due: BillDue } | null>(null)
  const [editing, setEditing] = useState<{ bill: Bill; due: BillDue | null } | null>(null)

  const load = useCallback(async () => {
    try {
      const json = await call('/api/bills', 'GET')
      setBills(json.bills ?? [])
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load bills')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (focus && bills.length) document.getElementById(`bill-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [focus, bills.length])

  const active = bills.filter((b) => b.status === 'active')
  const sums = useMemo(() => {
    const open = active.flatMap((b) => b.dues.filter((d) => d.pending > 0))
    return {
      pending: open.reduce((s, d) => s + d.pending, 0),
      overdue: open.filter((d) => d.status === 'overdue').reduce((s, d) => s + d.pending, 0),
      next30: open.filter((d) => d.days_left >= 0 && d.days_left <= 30).reduce((s, d) => s + d.pending, 0),
    }
  }, [active])

  const removePayment = async (id: string) => {
    if (!confirm('Remove this payment? The expense it created is removed too.')) return
    try { await call(`/api/bills/payments/${id}`, 'DELETE'); toast.success('Payment removed'); load() } catch (e) { toast.error((e as Error).message) }
  }
  const removeDue = async (id: string) => {
    if (!confirm('Remove this due date?')) return
    try { await call(`/api/bills/dues/${id}`, 'DELETE'); toast.success('Removed'); load() } catch (e) { toast.error((e as Error).message) }
  }

  return (
    <div>
      <div className="page-header">
        <div className="flex items-center gap-3">
          <Link href="/finance" className="text-gray-400 hover:text-gray-600"><ArrowLeft className="w-4 h-4" /></Link>
          <div>
            <h1>Bills & renewals</h1>
            <p className="text-gray-500 text-sm mt-0.5">Rent cheques, subscriptions and document renewals — with reminders before each date</p>
          </div>
        </div>
        <button className="btn-primary" onClick={() => setAdding(true)}><Plus className="w-4 h-4" /> Add bill</button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6">
        {[
          { label: 'Still to pay', value: sums.pending, cls: 'text-gray-900' },
          { label: 'Overdue', value: sums.overdue, cls: sums.overdue ? 'text-red-700' : 'text-gray-900' },
          { label: 'Due in the next 30 days', value: sums.next30, cls: 'text-gray-900' },
        ].map((s) => (
          <div key={s.label} className="card px-5 py-4">
            <p className="text-xs text-gray-500">{s.label}</p>
            <p className={`text-2xl font-bold tabular-nums mt-1 ${s.cls}`}>{formatCurrency(s.value)}</p>
          </div>
        ))}
      </div>

      {loading ? <div className="card px-5 py-16 text-center text-gray-400 text-sm">Loading…</div> : error ? (
        <div className="card px-5 py-10 text-center text-sm text-red-700">{error}</div>
      ) : !bills.length ? (
        <div className="card px-5 py-16 text-center">
          <CalendarClock className="w-8 h-8 mx-auto text-gray-300" />
          <p className="font-medium text-gray-900 mt-3">No bills yet</p>
          <p className="text-sm text-gray-500 mt-1">Add rent cheques, subscriptions and licences to get reminded before each date.</p>
        </div>
      ) : (
        <div className="space-y-5">
          {bills.map((b) => (
            <div key={b.id} id={`bill-${b.id}`} className={`card overflow-hidden ${focus === b.id ? 'ring-2 ring-brand-600' : ''} ${b.status === 'ended' ? 'opacity-60' : ''}`}>
              <div className="px-5 py-4 border-b border-gray-100 flex flex-col md:flex-row md:items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold text-gray-900">{b.name}</h3>
                    <span className="badge bg-gray-100 text-gray-600">{KIND_LABEL[b.kind]}</span>
                    {b.frequency ? <span className="badge bg-gray-100 text-gray-600">{FREQ_LABEL[b.frequency]}</span> : null}
                    {b.status === 'ended' ? <span className="badge bg-gray-100 text-gray-500">Ended</span> : null}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">{[b.vendor, b.reference, CATS[b.category]].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="flex items-center gap-5 text-sm tabular-nums">
                  <div className="text-right"><p className="text-xs text-gray-500">Paid</p><p className="font-semibold text-emerald-700">{formatCurrency(b.paid)}</p></div>
                  <div className="text-right"><p className="text-xs text-gray-500">Pending</p><p className={`font-semibold ${b.overdue ? 'text-red-700' : 'text-gray-900'}`}>{formatCurrency(b.pending)}</p></div>
                  <button className="btn-secondary btn-sm" onClick={() => setEditing({ bill: b, due: null })}><Plus className="w-3 h-3" /> Due date</button>
                </div>
              </div>
              <div className="h-1.5 bg-gray-100 flex">
                <div className="bg-emerald-600" style={{ width: `${b.total ? (b.paid / b.total) * 100 : 0}%` }} />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      {['Due', 'What', 'Cheque', 'Amount', 'Paid', 'Pending', 'Status', ''].map((h, i) => (
                        <th key={i} className={`px-5 py-2.5 text-xs font-semibold text-gray-500 ${i >= 3 && i <= 5 ? 'text-right' : 'text-left'}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {b.dues.map((d) => (
                      <tr key={d.id} className="align-top">
                        <td className="px-5 py-3 whitespace-nowrap text-gray-900">{formatDate(d.due_date)}</td>
                        <td className="px-5 py-3 text-gray-700">
                          {d.label ?? '—'}
                          {d.payments.map((p) => (
                            <div key={p.id} className="text-xs text-gray-500 mt-1 flex items-center gap-1.5">
                              {formatCurrency(p.amount)} · {METHODS[p.method]} · {formatDate(p.paid_on)}{p.reference ? ` · ${p.reference}` : ''}
                              <button title="Remove payment" onClick={() => removePayment(p.id)} className="text-gray-300 hover:text-red-600"><Trash2 className="w-3 h-3" /></button>
                            </div>
                          ))}
                        </td>
                        <td className="px-5 py-3 text-xs text-gray-500 whitespace-nowrap">{d.cheque_number ? `#${d.cheque_number}` : '—'}{d.cheque_date ? ` · ${formatDate(d.cheque_date)}` : ''}{d.cheque_bank ? <><br />{d.cheque_bank}</> : null}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{formatCurrency(d.amount)}</td>
                        <td className="px-5 py-3 text-right tabular-nums text-emerald-700">{d.paid ? formatCurrency(d.paid) : '—'}</td>
                        <td className={`px-5 py-3 text-right tabular-nums font-semibold ${d.status === 'overdue' ? 'text-red-700' : 'text-gray-900'}`}>{d.pending ? formatCurrency(d.pending) : '—'}</td>
                        <td className="px-5 py-3"><span className={`badge ${STATUS[d.status].cls}`}>{STATUS[d.status].label}</span></td>
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-1 justify-end">
                            {d.pending > 0 ? <button className="btn-primary btn-sm" onClick={() => setPaying({ bill: b, due: d })}>Record payment</button> : null}
                            <button title="Edit" onClick={() => setEditing({ bill: b, due: d })} className="w-7 h-7 flex items-center justify-center rounded text-gray-400 hover:text-brand-600 hover:bg-brand-50"><Pencil className="w-3.5 h-3.5" /></button>
                            {!d.payments.length ? <button title="Remove" onClick={() => removeDue(d.id)} className="w-7 h-7 flex items-center justify-center rounded text-gray-400 hover:text-red-600 hover:bg-red-50"><Trash2 className="w-3.5 h-3.5" /></button> : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal isOpen={adding} onClose={() => setAdding(false)} title="Add a bill" size="lg">
        <NewBillForm onDone={() => { setAdding(false); load() }} />
      </Modal>
      <Modal isOpen={!!paying} onClose={() => setPaying(null)} title={paying ? `Record payment · ${paying.bill.name}` : ''} size="lg">
        {paying ? <PaymentForm key={paying.due.id} due={paying.due} onDone={() => { setPaying(null); load() }} /> : null}
      </Modal>
      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title={editing?.due ? 'Edit due date' : 'Add a due date'} size="lg">
        {editing ? <DueForm key={editing.due?.id ?? 'new'} billId={editing.bill.id} due={editing.due} onDone={() => { setEditing(null); load() }} /> : null}
      </Modal>
    </div>
  )
}

function NewBillForm({ onDone }: { onDone: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ name: '', kind: 'instalments', vendor: '', category: 'office', reference: '', frequency: 'yearly', amount: '', first: today(), count: '4', every: '3' })
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }))
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const base = { name: f.name, kind: f.kind, vendor: f.vendor, category: f.category, reference: f.reference }
      if (f.kind === 'instalments') {
        const n = Math.max(1, Math.min(24, Number(f.count) || 1))
        const dues = Array.from({ length: n }, (_, i) => {
          const [y, m, d] = f.first.split('-').map(Number)
          const dt = new Date(Date.UTC(y, m - 1 + i * (Number(f.every) || 1), 1))
          const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate()
          dt.setUTCDate(Math.min(d, last))
          return { due_date: dt.toISOString().slice(0, 10), amount: f.amount, label: n > 1 ? `Cheque ${i + 1} of ${n}` : null }
        })
        await call('/api/bills', 'POST', { ...base, dues })
      } else {
        await call('/api/bills', 'POST', { ...base, frequency: f.frequency, amount: f.amount, next_due_date: f.first })
      }
      toast.success('Bill added')
      onDone()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2"><label className={labelClass}>Name *</label><input className={inputClass} value={f.name} onChange={set('name')} placeholder="Office rent, Trade licence, Adobe" required /></div>
        <div><label className={labelClass}>Type</label>
          <select className={inputClass} value={f.kind} onChange={set('kind')}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div><label className={labelClass}>Expense category</label>
          <select className={inputClass} value={f.category} onChange={set('category')}>{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div><label className={labelClass}>Paid to</label><input className={inputClass} value={f.vendor} onChange={set('vendor')} placeholder="Landlord, provider" /></div>
        <div><label className={labelClass}>Reference</label><input className={inputClass} value={f.reference} onChange={set('reference')} placeholder="Contract / licence no." /></div>
        <div><label className={labelClass}>{f.kind === 'instalments' ? 'Each instalment (AED)' : 'Fee (AED)'}</label><input className={inputClass} type="number" min="0" step="0.01" value={f.amount} onChange={set('amount')} required /></div>
        <div><label className={labelClass}>{f.kind === 'instalments' ? 'First due date' : 'Next renewal date'}</label><input className={inputClass} type="date" value={f.first} onChange={set('first')} required /></div>
        {f.kind === 'instalments' ? (
          <>
            <div><label className={labelClass}>How many instalments</label><input className={inputClass} type="number" min="1" max="24" value={f.count} onChange={set('count')} /></div>
            <div><label className={labelClass}>Every … months</label><input className={inputClass} type="number" min="1" max="12" value={f.every} onChange={set('every')} /></div>
          </>
        ) : (
          <div><label className={labelClass}>Renews</label>
            <select className={inputClass} value={f.frequency} onChange={set('frequency')}>{Object.entries(FREQ_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        )}
      </div>
      <p className="text-xs text-gray-500">You’ll get a reminder 14, 7, 3 and 1 days before each date, on the day, and while it’s overdue.</p>
      <div className="flex justify-end"><button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Add bill'}</button></div>
    </form>
  )
}

function PaymentForm({ due, onDone }: { due: BillDue; onDone: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ amount: String(due.pending), paid_on: today(), method: due.cheque_number ? 'cheque' : 'cash', reference: due.cheque_number ?? '', notes: '' })
  const [link, setLink] = useState<string>('')
  const [candidates, setCandidates] = useState<{ id: string; description: string; amount: number; date: string }[] | null>(null)
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }))
  const showCandidates = async () => {
    try { setCandidates(await call(`/api/bills/dues/${due.id}/candidates`, 'GET')) } catch (e) { toast.error((e as Error).message) }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const picked = candidates?.find((c) => c.id === link)
      await call(`/api/bills/dues/${due.id}/payments`, 'POST', picked ? { ...f, amount: picked.amount, paid_on: picked.date, expense_id: picked.id } : f)
      toast.success(picked ? 'Expense linked' : 'Payment recorded — added to expenses')
      onDone()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-gray-600">{due.label ?? formatDate(due.due_date)} · {formatCurrency(due.amount)} due {formatDate(due.due_date)} · <strong>{formatCurrency(due.pending)}</strong> still to pay</p>
      {!link ? (
        <div className="grid grid-cols-2 gap-3">
          <div><label className={labelClass}>Amount paid (AED)</label><input className={inputClass} type="number" min="0.01" step="0.01" value={f.amount} onChange={set('amount')} required /></div>
          <div><label className={labelClass}>Paid on</label><input className={inputClass} type="date" value={f.paid_on} onChange={set('paid_on')} required /></div>
          <div><label className={labelClass}>How</label>
            <select className={inputClass} value={f.method} onChange={set('method')}>{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          <div><label className={labelClass}>Reference</label><input className={inputClass} value={f.reference} onChange={set('reference')} placeholder="Cheque or transfer no." /></div>
          <div className="col-span-2"><label className={labelClass}>Notes</label><input className={inputClass} value={f.notes} onChange={set('notes')} /></div>
          <p className="col-span-2 text-xs text-gray-500">This adds a company expense for the amount paid.</p>
        </div>
      ) : null}
      <div className="border-t border-gray-100 pt-3">
        {candidates == null ? (
          <button type="button" className="text-sm text-brand-600 hover:underline inline-flex items-center gap-1" onClick={showCandidates}><Link2 className="w-3.5 h-3.5" /> Already added as an expense? Link it instead</button>
        ) : !candidates.length ? <p className="text-xs text-gray-500">No unlinked expenses near this date.</p> : (
          <div><label className={labelClass}>Link an existing expense (no new expense is added)</label>
            <select className={inputClass} value={link} onChange={(e) => setLink(e.target.value)}>
              <option value="">— Record a new payment instead —</option>
              {candidates.map((c) => <option key={c.id} value={c.id}>{formatDate(c.date)} · {c.description} · {formatCurrency(c.amount)}</option>)}
            </select></div>
        )}
      </div>
      <div className="flex justify-end"><button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : link ? 'Link expense' : 'Record payment'}</button></div>
    </form>
  )
}

function DueForm({ billId, due, onDone }: { billId: string; due: BillDue | null; onDone: () => void }) {
  const toast = useToast()
  const [f, setF] = useState({ due_date: due?.due_date ?? today(), amount: due ? String(due.amount) : '', label: due?.label ?? '', cheque_number: due?.cheque_number ?? '', cheque_date: due?.cheque_date ?? '', cheque_bank: due?.cheque_bank ?? '', notes: due?.notes ?? '' })
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }))
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      await (due ? call(`/api/bills/dues/${due.id}`, 'PUT', f) : call(`/api/bills/${billId}/dues`, 'POST', f))
      toast.success('Saved')
      onDone()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form onSubmit={submit} className="grid grid-cols-2 gap-3">
      <div><label className={labelClass}>Due date</label><input className={inputClass} type="date" value={f.due_date} onChange={set('due_date')} required /></div>
      <div><label className={labelClass}>Amount (AED)</label><input className={inputClass} type="number" min="0" step="0.01" value={f.amount} onChange={set('amount')} required /></div>
      <div className="col-span-2"><label className={labelClass}>Label</label><input className={inputClass} value={f.label} onChange={set('label')} placeholder="Cheque 3 of 4" /></div>
      <div><label className={labelClass}>Cheque number</label><input className={inputClass} value={f.cheque_number} onChange={set('cheque_number')} /></div>
      <div><label className={labelClass}>Cheque date</label><input className={inputClass} type="date" value={f.cheque_date} onChange={set('cheque_date')} /></div>
      <div className="col-span-2"><label className={labelClass}>Bank</label><input className={inputClass} value={f.cheque_bank} onChange={set('cheque_bank')} /></div>
      <div className="col-span-2"><label className={labelClass}>Notes</label><input className={inputClass} value={f.notes} onChange={set('notes')} /></div>
      <div className="col-span-2 flex justify-end"><button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button></div>
    </form>
  )
}
