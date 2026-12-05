'use client'

import { useState } from 'react'
import { Sparkles, Loader2, ChevronDown, ChevronUp } from 'lucide-react'

type Match = {
  quote_number: string | null; client: string; month: string; description: string; similarity: number
  charged_unit: number; cost_unit: number | null; margin: number | null; delivered: { quoted: number; delivered: number } | null
}
type Line = {
  line: number; description: string; suggested_unit: number | null; basis: 'similar_work' | 'charged_before' | 'price_list' | 'none'
  confidence: 'high' | 'medium' | 'low'; avg_cost_unit: number | null; avg_charged_unit: number | null; current_margin: number | null
  matches: Match[]; reasoning: string
}
type Result = { target_margin: number; cost_basis: { note: string | null }; lines: Line[] }

const aed = (n: number) => `AED ${n.toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const CONF: Record<Line['confidence'], string> = { high: 'Strong match', medium: 'Some history', low: 'Rough guide' }
const monthShort = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/**
 * Aether's pricing check inside the quotation builder (finance.read only —
 * the API answers 403 for everyone else and the panel hides itself).
 */
export default function SmartPricingPanel({ items, quoteId, onApply }: {
  items: { description: string; quantity: number; unit_price: number }[]
  quoteId?: string
  onApply: (index: number, unitPrice: number) => void
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'hidden'>('idle')
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<number | null>(null)

  if (state === 'hidden') return null
  const filled = items.map((it, index) => ({ ...it, index })).filter((it) => it.description.trim())

  const run = async () => {
    setState('loading'); setError('')
    try {
      const res = await fetch('/api/pricing/suggest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quote_id: quoteId, lines: filled.map((it) => ({ description: it.description, quantity: it.quantity })) }),
      })
      if (res.status === 401 || res.status === 403) { setState('hidden'); return }
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Could not check prices')
      setResult(data); setState('done')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check prices'); setState('idle')
    }
  }

  return (
    <div className="mt-3 rounded-xl border border-brand-100 bg-brand-50/40 p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-brand-800 flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5" /> Aether pricing check</p>
          <p className="text-xs text-gray-500">Compares each line with similar work clients accepted and what it actually cost.</p>
        </div>
        <button type="button" onClick={run} disabled={state === 'loading' || !filled.length} className="btn-secondary btn-sm shrink-0">
          {state === 'loading' ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking…</> : state === 'done' ? 'Check again' : 'Check prices'}
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}

      {state === 'loading' && (
        <div className="mt-3 space-y-2">{filled.slice(0, 3).map((it) => <div key={it.index} className="h-14 rounded-lg bg-white/70 animate-pulse" />)}</div>
      )}

      {state === 'done' && result && (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-gray-500">Target margin {result.target_margin}%{result.cost_basis.note ? ` · ${result.cost_basis.note}` : ''}</p>
          {result.lines.map((l, i) => {
            const item = filled[i]
            if (!item) return null
            const current = item.unit_price
            const diff = l.suggested_unit !== null && current > 0 ? Math.round(((current - l.suggested_unit) / l.suggested_unit) * 100) : null
            return (
              <div key={i} className="rounded-lg bg-white border border-gray-100 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-gray-800 truncate">{l.description}</p>
                    {l.basis !== 'none' && <span className="badge text-[10px] mt-1 bg-paper-100 text-taupe-600">{l.basis === 'price_list' ? 'Price list' : CONF[l.confidence]}</span>}
                  </div>
                  {l.suggested_unit !== null && (
                    <div className="text-right">
                      <p className="text-xs text-gray-500">Suggested per unit</p>
                      <p className="text-base font-semibold tabular-nums text-brand-800">{aed(l.suggested_unit)}</p>
                      {diff !== null && Math.abs(diff) >= 3 && (
                        <p className={`text-xs tabular-nums ${diff < 0 ? 'text-red-600' : 'text-emerald-700'}`}>Yours is {Math.abs(diff)}% {diff < 0 ? 'lower' : 'higher'}</p>
                      )}
                    </div>
                  )}
                </div>
                {l.reasoning && <p className="mt-2 text-xs leading-relaxed text-gray-600">{l.reasoning}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {l.suggested_unit !== null && l.suggested_unit !== current && (
                    <button type="button" className="btn-primary btn-sm" onClick={() => onApply(item.index, l.suggested_unit!)}>Use {aed(l.suggested_unit)}</button>
                  )}
                  {l.matches.length > 0 && (
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen(open === i ? null : i)}>
                      {open === i ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />} {l.matches.length} similar {l.matches.length === 1 ? 'job' : 'jobs'}
                    </button>
                  )}
                </div>
                {open === i && (
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead><tr className="text-gray-400 text-left">
                        <th className="py-1 pr-2 font-medium">Client</th><th className="py-1 pr-2 font-medium text-right">Charged</th>
                        <th className="py-1 pr-2 font-medium text-right">Cost</th><th className="py-1 pr-2 font-medium text-right">Margin</th><th className="py-1 font-medium text-right">Delivered</th>
                      </tr></thead>
                      <tbody>
                        {l.matches.map((m, j) => (
                          <tr key={j} className="border-t border-gray-50 align-top">
                            <td className="py-1.5 pr-2"><span className="text-gray-800">{m.client}</span><span className="block text-gray-400 truncate max-w-[220px]">{m.quote_number ?? ''} · {monthShort(m.month)} · {m.description}</span></td>
                            <td className="py-1.5 pr-2 text-right tabular-nums">{aed(m.charged_unit)}</td>
                            <td className="py-1.5 pr-2 text-right tabular-nums">{m.cost_unit === null ? '—' : aed(m.cost_unit)}</td>
                            <td className={`py-1.5 pr-2 text-right tabular-nums ${m.margin !== null && m.margin < result.target_margin ? 'text-red-600' : ''}`}>{m.margin === null ? '—' : `${Math.round(m.margin)}%`}</td>
                            <td className="py-1.5 text-right tabular-nums">{m.delivered ? `${m.delivered.delivered}/${m.delivered.quoted} a month` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
