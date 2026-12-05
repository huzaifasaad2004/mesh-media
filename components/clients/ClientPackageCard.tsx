'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, PackageCheck, Pencil, Plus, Trash2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import PackageTrackerView from '@/components/portal/PackageTrackerView'
import { DELIVERABLE_LABEL, DELIVERABLE_TYPES, type DeliverableType } from '@/lib/deliverables'
import type { ClientPackage } from '@/lib/clientPackages'

type Line = { deliverable_type: DeliverableType; quantity: string; unit_price: string }
type Draft = { id?: string; name: string; starts_month: string; ends_month: string; monthly_fee: string; notes: string; items: Line[] }

const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7)
const monthName = (ym: string) => new Date(`${ym.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const blank = (): Draft => ({ name: 'Monthly package', starts_month: thisMonth(), ends_month: '', monthly_fee: '', notes: '', items: [{ deliverable_type: 'short_video', quantity: '', unit_price: '' }] })
const toDraft = (p: ClientPackage): Draft => ({
  id: p.id, name: p.name, starts_month: p.starts_month.slice(0, 7), ends_month: p.ends_month?.slice(0, 7) ?? '',
  monthly_fee: p.monthly_fee === null ? '' : String(p.monthly_fee), notes: p.notes ?? '',
  items: p.items.map((i) => ({ deliverable_type: i.deliverable_type, quantity: String(i.quantity), unit_price: i.unit_price === null ? '' : String(i.unit_price) })),
})

/**
 * Staff view of a client's monthly package: the same tracker the client
 * sees, plus (managers) the package periods and an editor. Counting is
 * automatic — finished team tasks and client-approved posts tagged with a
 * deliverable type in that month.
 */
export default function ClientPackageCard({ clientId }: { clientId: string }) {
  const toast = useToast()
  const [packages, setPackages] = useState<ClientPackage[] | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [version, setVersion] = useState(0)

  const loadPackages = useCallback(async () => {
    const res = await fetch(`/api/clients/${clientId}/package`, { cache: 'no-store' })
    const body = await res.json().catch(() => ({}))
    if (res.ok) { setPackages(body.packages ?? null); setCanEdit(!!body.can_edit) }
  }, [clientId])
  useEffect(() => { loadPackages() }, [loadPackages])

  const setLine = (i: number, patch: Partial<Line>) => setDraft((d) => d && { ...d, items: d.items.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const unused = (d: Draft) => DELIVERABLE_TYPES.filter((t) => !d.items.some((l) => l.deliverable_type === t))

  async function save() {
    if (!draft) return
    setSaving(true)
    try {
      const res = await fetch(`/api/clients/${clientId}/package`, {
        method: draft.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: draft.id, name: draft.name, starts_month: draft.starts_month, ends_month: draft.ends_month || null,
          monthly_fee: draft.monthly_fee === '' ? null : Number(draft.monthly_fee), notes: draft.notes || null,
          items: draft.items.filter((l) => l.quantity !== '').map((l) => ({
            deliverable_type: l.deliverable_type, quantity: Number(l.quantity), unit_price: l.unit_price === '' ? null : Number(l.unit_price),
          })),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Couldn’t save the package')
      toast.success(draft.id ? 'Package updated' : 'Package set up')
      setDraft(null); await loadPackages(); setVersion((v) => v + 1)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save the package')
    } finally { setSaving(false) }
  }

  async function remove(p: ClientPackage) {
    if (!window.confirm(`Remove “${p.name}” (${monthName(p.starts_month)} onwards)? Delivered work isn’t affected.`)) return
    const res = await fetch(`/api/clients/${clientId}/package?package_id=${p.id}`, { method: 'DELETE' })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(body.error ?? 'Couldn’t remove it'); return }
    toast.success('Package removed'); await loadPackages(); setVersion((v) => v + 1)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <h3 className="flex items-center gap-2"><PackageCheck className="w-4 h-4 text-brand-600" /> Monthly package</h3>
        {canEdit && <button type="button" className="btn-secondary btn-sm" onClick={() => { setOpen(true); setDraft(null) }}><Pencil className="w-3.5 h-3.5" /> Manage</button>}
      </div>
      <PackageTrackerView key={version} endpoint={`/api/clients/${clientId}/package`} clientId={clientId} />
      <p className="text-[11px] text-taupe-500 px-1">
        Counts finished team tasks and client-approved posts tagged with a deliverable type. Private and managers-only tasks never count and are never shown to the client.
      </p>

      <Modal isOpen={open} onClose={() => { setOpen(false); setDraft(null) }} title={draft ? (draft.id ? 'Edit package' : 'New package') : 'Packages'} size="xl">
        {!draft ? (
          <div className="space-y-3">
            {packages === null ? <Loader2 className="w-4 h-4 animate-spin text-taupe-500" /> : packages.length === 0 ? (
              <p className="text-sm text-taupe-500">No package yet. Set one up so the client sees “28 of 40 short videos delivered” every month.</p>
            ) : packages.map((p) => (
              <div key={p.id} className="rounded-xl border border-paper-200 p-3 flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">{p.name}</p>
                  <p className="text-xs text-taupe-500">{monthName(p.starts_month)} → {p.ends_month ? monthName(p.ends_month) : 'ongoing'}{p.monthly_fee !== null ? ` · AED ${p.monthly_fee.toLocaleString('en-AE')}/month` : ''}</p>
                  <p className="text-xs text-taupe-600 mt-1">{p.items.map((i) => `${i.quantity} ${DELIVERABLE_LABEL[i.deliverable_type][i.quantity === 1 ? 'one' : 'many']}`).join(' · ')}</p>
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setDraft(toDraft(p))} aria-label="Edit"><Pencil className="w-3.5 h-3.5" /></button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => remove(p)} aria-label="Remove"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
            <button type="button" className="btn-primary btn-sm" onClick={() => setDraft(blank())}><Plus className="w-3.5 h-3.5" /> New package period</button>
            <p className="text-xs text-taupe-500">A new period (e.g. from next month) keeps past months counted against the old package.</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="sm:col-span-2"><span className="label">Name</span>
                <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={120} />
              </label>
              <label><span className="label">First month</span>
                <input className="input" type="month" value={draft.starts_month} onChange={(e) => setDraft({ ...draft, starts_month: e.target.value })} />
              </label>
              <label><span className="label">Last month <span className="text-taupe-500 font-normal">(optional)</span></span>
                <input className="input" type="month" value={draft.ends_month} min={draft.starts_month} onChange={(e) => setDraft({ ...draft, ends_month: e.target.value })} />
              </label>
              <label><span className="label">Monthly fee, AED <span className="text-taupe-500 font-normal">(staff only)</span></span>
                <input className="input" type="number" min={0} step="0.01" inputMode="decimal" value={draft.monthly_fee} onChange={(e) => setDraft({ ...draft, monthly_fee: e.target.value })} />
              </label>
            </div>
            <div>
              <span className="label">Each month includes</span>
              <div className="space-y-2">
                {draft.items.map((l, i) => (
                  <div key={i} className="grid grid-cols-[1fr_88px_32px] sm:grid-cols-[1fr_96px_120px_32px] gap-2 items-center">
                    <select className="input" value={l.deliverable_type} onChange={(e) => setLine(i, { deliverable_type: e.target.value as DeliverableType })}>
                      {[l.deliverable_type, ...unused(draft)].map((t) => <option key={t} value={t}>{DELIVERABLE_LABEL[t].many}</option>)}
                    </select>
                    <input className="input" type="number" min={1} max={10000} placeholder="Qty" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label="Quantity per month" />
                    <input className="input hidden sm:block" type="number" min={0} step="0.01" placeholder="AED each" value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} aria-label="Price each (optional)" />
                    <button type="button" className="btn-ghost btn-sm px-1.5" disabled={draft.items.length === 1}
                      onClick={() => setDraft({ ...draft, items: draft.items.filter((_, j) => j !== i) })} aria-label="Remove line"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                ))}
              </div>
              {unused(draft).length > 0 && (
                <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => setDraft({ ...draft, items: [...draft.items, { deliverable_type: unused(draft)[0], quantity: '', unit_price: '' }] })}>
                  <Plus className="w-3.5 h-3.5" /> Add a line
                </button>
              )}
            </div>
            <label className="block"><span className="label">Internal notes <span className="text-taupe-500 font-normal">(staff only)</span></span>
              <textarea className="input" rows={2} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} maxLength={2000} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>Back</button>
              <button type="button" className="btn-primary" onClick={save} disabled={saving}>{saving && <Loader2 className="w-4 h-4 animate-spin" />} Save package</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
