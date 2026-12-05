'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { ArrowDownRight, ArrowUpRight, ChevronRight, Info, PieChart, RefreshCw } from 'lucide-react'
import EmptyState from '@/components/ui/EmptyState'
import { cn } from '@/lib/utils'
import { DISPLAY, PROFIT_KIND as KIND, aed, aedShort, pct } from '@/components/cockpit/format'

type ClientProfit = {
  id: string; name: string; status: string | null; revenue: number; hours: number; team_cost: number | null
  expenses: number; freelancers: number | null; cost: number; profit: number; margin: number | null; kind: 'maker' | 'thin' | 'drain' | 'idle'
}
type Report = {
  period: { key: string; label: string; start: string; end: string }
  can: { team_cost: boolean; freelancers: boolean }
  basis: { hours_per_month: number }
  totals: { revenue: number; hours: number; team_cost: number | null; expenses: number; freelancers: number | null; cost: number; profit: number; margin: number | null }
  unassigned: { hours: number; team_cost: number | null }
  unlogged_team_cost: number | null
  clients: ClientProfit[]
}

const PERIODS = [
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'this_quarter', label: 'This quarter' },
  { key: 'last_quarter', label: 'Last quarter' },
]

function Ranked({ title, icon: Icon, tone, clients, period }: { title: string; icon: typeof ArrowUpRight; tone: 'good' | 'bad'; clients: ClientProfit[]; period: string }) {
  const max = Math.max(1, ...clients.map((c) => Math.abs(c.profit)))
  return (
    <div className="card p-5">
      <div className="mb-3 flex items-center gap-2">
        <span className={cn('flex h-8 w-8 items-center justify-center rounded-full', tone === 'good' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700')}><Icon className="h-4 w-4" /></span>
        <h2 className="text-xl text-ink" style={DISPLAY}>{title}</h2>
      </div>
      {clients.length ? (
        <ul className="space-y-3">
          {clients.map((c) => (
            <li key={c.id}>
              <Link href={`/profit/${c.id}?period=${period}`} className="block rounded-lg p-1 -m-1 hover:bg-paper-50">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="truncate font-medium text-ink">{c.name}</span>
                  <span className={cn('shrink-0 tabular-nums', c.profit < 0 ? 'text-red-600' : 'text-ink')}>{aedShort(c.profit)} · {pct(c.margin)}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-paper-100">
                  <div className="h-full rounded-full" style={{ width: `${(Math.abs(c.profit) / max) * 100}%`, background: tone === 'good' ? '#4F7A4A' : '#B23A2E' }} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-taupe-600">{tone === 'good' ? 'No client is above a 30% margin yet in this period.' : 'Nobody is losing money in this period.'}</p>}
    </div>
  )
}

export default function ProfitPage() {
  const [period, setPeriod] = useState<string | null>(null)
  const [data, setData] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showIdle, setShowIdle] = useState(false)

  useEffect(() => {
    setPeriod(new URLSearchParams(window.location.search).get('period') || 'this_month')
  }, [])

  const load = useCallback(async () => {
    if (!period) return
    setLoading(true)
    try {
      const res = await fetch(`/api/cockpit/profit?period=${encodeURIComponent(period)}`, { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(res.status === 403 ? 'Profit per client needs finance access.' : body.error ?? 'Could not work out profit')
      setData(body)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not work out profit')
    } finally {
      setLoading(false)
    }
  }, [period])
  useEffect(() => { load() }, [load])

  const pick = (key: string) => {
    setPeriod(key)
    window.history.replaceState(null, '', `/profit?period=${key}`)
  }

  const t = data?.totals
  const active = data?.clients.filter((c) => c.kind !== 'idle') ?? []
  const idle = data?.clients.filter((c) => c.kind === 'idle') ?? []
  const makers = active.filter((c) => c.kind === 'maker').slice(0, 5)
  const drains = active.filter((c) => c.kind === 'drain').sort((a, b) => a.profit - b.profit).slice(0, 5)
  const rows = showIdle ? [...active, ...idle] : active
  const costShare = t && t.revenue > 0 ? Math.min(1, t.cost / t.revenue) : t && t.cost > 0 ? 1 : 0

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[220px] flex-1">
          <p className="section-title !mb-1">Money in, minus what each client costs</p>
          <h1 className="text-4xl text-ink" style={DISPLAY}>Profit per client</h1>
        </div>
        <button className="btn-ghost btn-sm" onClick={load} disabled={loading} aria-label="Refresh"><RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} /></button>
      </div>

      <div className="-mx-1 flex gap-1 overflow-x-auto px-1" style={{ scrollbarWidth: 'none' }}>
        {PERIODS.map((p) => (
          <button key={p.key} onClick={() => pick(p.key)}
            className={cn('shrink-0 rounded-full px-4 py-1.5 text-sm font-medium transition-colors', period === p.key ? 'bg-brand-600 text-white' : 'bg-paper-100 text-taupe-700 hover:bg-paper-200')}>
            {p.label}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <>
          <div className="h-48 animate-pulse rounded-2xl bg-paper-200" />
          <div className="grid gap-4 md:grid-cols-2">{[0, 1].map((i) => <div key={i} className="card h-56 animate-pulse" />)}</div>
          <div className="card h-72 animate-pulse" />
        </>
      ) : error && !data ? (
        <div className="card flex items-center justify-between gap-3 p-5 text-sm">
          <span className="text-taupe-600">{error}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      ) : data && t ? (
        <>
          {/* Hero */}
          <div className="relative overflow-hidden rounded-2xl p-6 text-[#FBF3E8] shadow-lg" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
            <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 90% 0%, rgba(199,154,91,0.3), transparent 55%)' }} />
            <div className="relative grid gap-6 md:grid-cols-[1.2fr_1fr] md:items-end">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#FBF3E8]/70">Profit · {data.period.label}</p>
                <p className="mt-1 text-5xl leading-none tabular-nums sm:text-6xl" style={DISPLAY}>{aedShort(t.profit)}</p>
                <p className="mt-2 text-sm text-[#FBF3E8]/75">{t.margin === null ? 'No money received yet in this period' : `${pct(t.margin)} margin on ${aedShort(t.revenue)} received (before VAT)`}</p>
              </div>
              <div className="space-y-2 text-sm">
                <div className="h-2.5 overflow-hidden rounded-full bg-white/20">
                  <div className="h-full rounded-full bg-[#C79A5B]" style={{ width: `${costShare * 100}%` }} />
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 tabular-nums">
                  <span className="text-[#FBF3E8]/70">Received</span><span className="text-right">{aed(t.revenue)}</span>
                  {t.team_cost !== null && <><span className="text-[#FBF3E8]/70">Team time ({t.hours} h)</span><span className="text-right">{aed(t.team_cost)}</span></>}
                  <span className="text-[#FBF3E8]/70">Client expenses</span><span className="text-right">{aed(t.expenses)}</span>
                  {t.freelancers !== null && <><span className="text-[#FBF3E8]/70">Freelancers</span><span className="text-right">{aed(t.freelancers)}</span></>}
                </div>
              </div>
            </div>
          </div>

          {!data.can.team_cost && (
            <p className="flex items-start gap-2 rounded-xl bg-paper-50 px-4 py-3 text-sm text-umber-700">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              Team time cost comes from salaries, so only the owner, admins and payroll see it. Profit here is money received minus client expenses{data.can.freelancers ? ' and freelancers' : ''}.
            </p>
          )}

          {active.length === 0 ? (
            <div className="card">
              <EmptyState icon={PieChart} title="Nothing to count yet"
                helper={`No payments, logged hours or client expenses in ${data.period.label}. Once money comes in and the team logs time against clients, each client’s profit shows here.`} />
            </div>
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                <Ranked title="Money makers" icon={ArrowUpRight} tone="good" clients={makers} period={data.period.key} />
                <Ranked title="Drains" icon={ArrowDownRight} tone="bad" clients={drains} period={data.period.key} />
              </div>

              <div className="card overflow-hidden">
                {/* Table from md up */}
                <table className="hidden w-full text-sm md:table">
                  <thead>
                    <tr className="border-b border-sand-300 text-left text-[11px] uppercase tracking-widest text-taupe-500">
                      <th className="px-5 py-3 font-semibold">Client</th>
                      <th className="px-3 py-3 text-right font-semibold">Received</th>
                      <th className="px-3 py-3 text-right font-semibold">Hours</th>
                      <th className="px-3 py-3 text-right font-semibold">Cost</th>
                      <th className="px-3 py-3 text-right font-semibold">Profit</th>
                      <th className="px-3 py-3 text-right font-semibold">Margin</th>
                      <th className="px-5 py-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => (
                      <tr key={c.id} className="border-b border-sand-200 last:border-0 hover:bg-paper-50">
                        <td className="px-5 py-3">
                          <Link href={`/profit/${c.id}?period=${data.period.key}`} className="font-medium text-ink hover:underline">{c.name}</Link>
                          <span className={cn('badge ml-2 normal-case', KIND[c.kind].cls)}>{KIND[c.kind].label}</span>
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">{aedShort(c.revenue)}</td>
                        <td className="px-3 py-3 text-right tabular-nums text-taupe-600">{c.hours}</td>
                        <td className="px-3 py-3 text-right tabular-nums">{aedShort(c.cost)}</td>
                        <td className={cn('px-3 py-3 text-right font-medium tabular-nums', c.profit < 0 ? 'text-red-600' : 'text-ink')}>{aedShort(c.profit)}</td>
                        <td className="px-3 py-3 text-right tabular-nums">{pct(c.margin)}</td>
                        <td className="px-5 py-3 text-right"><Link href={`/profit/${c.id}?period=${data.period.key}`} aria-label={`Open ${c.name}`}><ChevronRight className="inline h-4 w-4 text-taupe-400" /></Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {/* Cards below md */}
                <ul className="divide-y divide-sand-200 md:hidden">
                  {rows.map((c) => (
                    <li key={c.id}>
                      <Link href={`/profit/${c.id}?period=${data.period.key}`} className="flex items-center gap-3 px-4 py-3 active:bg-paper-50">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-ink">{c.name}</p>
                          <p className="text-xs tabular-nums text-taupe-600">{aedShort(c.revenue)} in · {aedShort(c.cost)} cost · {c.hours} h</p>
                          <span className={cn('badge mt-1 normal-case', KIND[c.kind].cls)}>{KIND[c.kind].label}</span>
                        </div>
                        <div className="text-right">
                          <p className={cn('text-lg leading-none tabular-nums', c.profit < 0 ? 'text-red-600' : 'text-ink')} style={DISPLAY}>{aedShort(c.profit)}</p>
                          <p className="text-xs text-taupe-500">{pct(c.margin)}</p>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0 text-taupe-400" />
                      </Link>
                    </li>
                  ))}
                </ul>
                {idle.length > 0 && (
                  <button className="w-full border-t border-sand-200 px-5 py-3 text-left text-xs font-medium text-brand-600 hover:bg-paper-50" onClick={() => setShowIdle((s) => !s)}>
                    {showIdle ? 'Hide quiet clients' : `Show ${idle.length} quiet client${idle.length === 1 ? '' : 's'} (no money or work this period)`}
                  </button>
                )}
              </div>
            </>
          )}

          <div className="space-y-1 text-xs text-taupe-500">
            {data.unassigned.hours > 0 && (
              <p>{data.unassigned.hours} h were logged without a client{data.unassigned.team_cost !== null ? ` (${aed(data.unassigned.team_cost)} of team time)` : ''} — they’re not in any client’s cost.</p>
            )}
            {data.unlogged_team_cost !== null && data.unlogged_team_cost > 0 && (
              <p>{aed(data.unlogged_team_cost)} of salaries in this period wasn’t matched to logged hours — more time tracking makes these numbers sharper.</p>
            )}
            <p>Received = payments in the period, before VAT. {data.can.team_cost ? `Team time = hours logged × each person’s hourly cost (monthly salary ÷ ${data.basis.hours_per_month} h).` : ''}</p>
          </div>
        </>
      ) : null}
    </div>
  )
}
