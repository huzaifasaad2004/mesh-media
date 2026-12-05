'use client'

import { useCallback, useEffect, useState } from 'react'
import { History, Plus, Pencil, Trash2, Zap, AlertCircle, RefreshCw } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { cn, getInitials } from '@/lib/utils'

export type HistoryTable = 'invoices' | 'quotations' | 'expenses' | 'clients' | 'salaries' | 'salary_payments'
type Entry = {
  id: string; at: string; kind: 'create' | 'update' | 'delete' | 'event'
  actor: { id: string; name: string; avatar_url: string | null } | null
  summary: string; changes: { field: string; label: string; from: string; to: string }[]
}

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai',
})
const KIND_ICON = { create: Plus, update: Pencil, delete: Trash2, event: Zap }

/** Who changed what on one record (invoice, quotation, expense, client,
 *  salary, salary payment) — GET /api/history. */
export function RecordHistory({ table, id }: { table: HistoryTable; id: string }) {
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null); setEntries(null)
    try {
      const res = await fetch(`/api/history?table=${table}&id=${id}`)
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Could not load history')
      setEntries(d.entries ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load history')
    }
  }, [table, id])
  useEffect(() => { load() }, [load])

  if (error) {
    return (
      <div className="text-center py-10">
        <AlertCircle className="w-7 h-7 mx-auto text-taupe-500" />
        <p className="text-sm text-umber-700 mt-2">{error}</p>
        <button className="btn-secondary btn-sm mt-3" onClick={load}><RefreshCw className="w-3 h-3" /> Try again</button>
      </div>
    )
  }
  if (!entries) {
    return (
      <div className="space-y-4" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-paper-200 animate-pulse" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-1/2 rounded bg-paper-200 animate-pulse" />
              <div className="h-3 w-3/4 rounded bg-paper-100 animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    )
  }
  if (!entries.length) {
    return (
      <div className="text-center py-12">
        <History className="w-8 h-8 mx-auto text-sand-400" />
        <p className="font-semibold text-ink mt-2" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 20 }}>No changes recorded yet</p>
        <p className="text-sm text-taupe-600 mt-1">Edits made from now on show here — who changed what, and when.</p>
      </div>
    )
  }

  return (
    <ol className="relative">
      {entries.map((e, i) => {
        const Icon = KIND_ICON[e.kind]
        return (
          <li key={e.id} className="flex gap-3 pb-5 relative">
            {i < entries.length - 1 && <span className="absolute left-4 top-9 bottom-0 w-px bg-sand-300" aria-hidden />}
            <div className="relative flex-shrink-0">
              {e.actor?.avatar_url
                ? <img src={e.actor.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                : <div className="w-8 h-8 rounded-full bg-paper-200 text-umber-700 text-[11px] font-semibold flex items-center justify-center">{e.actor ? getInitials(e.actor.name) : <Zap className="w-3.5 h-3.5" />}</div>}
              <span className={cn('absolute -bottom-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center border-2',
                e.kind === 'delete' ? 'bg-red-100 text-red-700' : e.kind === 'create' ? 'bg-green-100 text-green-700' : 'bg-paper-100 text-umber-700')} style={{ borderColor: 'var(--surface)' }}>
                <Icon className="w-2.5 h-2.5" />
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-ink">
                <span className="font-semibold">{e.actor?.name ?? 'System'}</span>{' '}
                <span className="text-umber-700">{e.summary.charAt(0).toLowerCase() + e.summary.slice(1)}</span>
              </p>
              <p className="text-xs text-taupe-500 mt-0.5">{when(e.at)}{!e.actor ? ' · automatic' : ''}</p>
              {e.changes.length > 0 && (
                <dl className="mt-2 rounded-lg border border-sand-300 bg-paper-50 divide-y divide-paper-200 text-xs">
                  {e.changes.map((c) => (
                    <div key={c.field} className="px-3 py-2 grid grid-cols-1 sm:grid-cols-[120px_1fr] gap-1">
                      <dt className="text-taupe-600 font-medium">{c.label}</dt>
                      <dd className="text-ink break-words">
                        {e.kind === 'update' ? (
                          <><span className="line-through text-taupe-500">{c.from}</span><span className="text-taupe-500 mx-1.5">→</span><span className="font-medium">{c.to}</span></>
                        ) : <span className="font-medium">{c.to}</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** "History" button that opens the record's change history in a side panel.
 *  variant: 'button' (labelled), 'icon' (7×7 table action), 'tile' (wide
 *  touch target for the stacked mobile cards). */
export function HistoryButton({ table, id, label, variant = 'button' }: { table: HistoryTable; id: string; label?: string; variant?: 'button' | 'icon' | 'tile' }) {
  const [open, setOpen] = useState(false)
  const show = (e: React.MouseEvent) => { e.stopPropagation(); setOpen(true) }
  return (
    <>
      {variant === 'icon' ? (
        <button type="button" onClick={show} title="History" aria-label="History"
          className="w-7 h-7 flex items-center justify-center rounded text-gray-400 hover:text-brand-600 hover:bg-brand-50 transition-colors">
          <History className="w-3.5 h-3.5" />
        </button>
      ) : variant === 'tile' ? (
        <button type="button" onClick={show} title="History" aria-label="History" style={{ minHeight: 40 }}
          className="flex-1 flex items-center justify-center rounded text-gray-500 hover:text-brand-600 hover:bg-brand-50 transition-colors">
          <History className="w-4 h-4" />
        </button>
      ) : (
        <button type="button" className="btn-secondary btn-sm" onClick={show}>
          <History className="w-3.5 h-3.5" /> History
        </button>
      )}
      <Modal isOpen={open} onClose={() => setOpen(false)} title={label ? `History · ${label}` : 'History'}>
        {open && <RecordHistory table={table} id={id} />}
      </Modal>
    </>
  )
}
