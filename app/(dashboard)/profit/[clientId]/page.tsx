'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Info } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DISPLAY, PROFIT_KIND, aed, aedShort, dayLabel, monthLabel, pct } from '@/components/cockpit/format'

type Detail = {
  client: { id: string; name: string; status: string | null; monthly_retainer: number | null }
  period: { key: string; label: string; start: string; end: string }
  can: { team_cost: boolean; freelancers: boolean }
  totals: {
    revenue: number; hours: number; team_cost: number | null; expenses: number; freelancers: number | null
    cost: number; profit: number; margin: number | null; kind: keyof typeof PROFIT_KIND
  }
  months: { month: string; revenue: number; cost: number; profit: number; hours: number }[]
  people: { id: string; name: string; avatar_url: string | null; hours: number; cost: number | null }[]
  payments: { date: string; invoice: string | null; amount: number }[]
  expenses: { id: string; date: string; description: string; category: string; amount: number }[]
  freelancers: { id: string; date: string; contractor: string; description: string | null; amount: number }[] | null
}

function List<T>({ title, items, empty, render }: { title: string; items: T[]; empty: string; render: (x: T) => React.ReactNode }) {
  return (
    <div className="card p-5">
      <p className="section-title">{title}</p>
      {items.length ? <ul className="divide-y divide-sand-200">{items.map(render)}</ul> : <p className="text-sm text-taupe-600">{empty}</p>}
    </div>
  )
}

export default function ClientProfitPage({ params }: { params: { clientId: string } }) {
  const [period, setPeriod] = useState<string | null>(null)
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { setPeriod(new URLSearchParams(window.location.search).get('period') || 'this_month') }, [])

  const load = useCallback(async () => {
    if (!period) return
    setError(null)
    try {
      const res = await fetch(`/api/cockpit/profit/${params.clientId}?period=${encodeURIComponent(period)}`, { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(res.status === 403 ? 'This needs finance access.' : body.error ?? 'Could not work out profit')
      setData(body)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not work out profit')
    }
  }, [period, params.clientId])
  useEffect(() => { load() }, [load])

  const back = <Link href={`/profit${period ? `?period=${period}` : ''}`} className="inline-flex items-center gap-1 text-sm text-taupe-600 hover:text-ink"><ArrowLeft className="h-4 w-4" /> All clients</Link>

  if (error && !data) {
    return (
      <div className="space-y-4">
        {back}
        <div className="card flex items-center justify-between gap-3 p-5 text-sm">
          <span className="text-taupe-600">{error}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="space-y-4">
        {back}
        <div className="h-44 animate-pulse rounded-2xl bg-paper-200" />
        <div className="grid gap-4 md:grid-cols-2">{[0, 1].map((i) => <div key={i} className="card h-56 animate-pulse" />)}</div>
      </div>
    )
  }

  const t = data.totals
  const maxMonth = Math.max(1, ...data.months.flatMap((m) => [m.revenue, m.cost]))
  const maxHours = Math.max(1, ...data.people.map((p) => p.hours))

  return (
    <div className="space-y-6">
      {back}
      <div className="relative overflow-hidden rounded-2xl p-6 text-[#FBF3E8] shadow-lg" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
        <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 90% 0%, rgba(199,154,91,0.3), transparent 55%)' }} />
        <div className="relative">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#FBF3E8]/70">{data.period.label}</p>
            <span className={cn('badge normal-case', PROFIT_KIND[t.kind].cls)}>{PROFIT_KIND[t.kind].label}</span>
          </div>
          <h1 className="mt-1 text-3xl leading-tight sm:text-4xl" style={DISPLAY}>{data.client.name}</h1>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              { k: 'Profit', v: aedShort(t.profit) },
              { k: 'Margin', v: pct(t.margin) },
              { k: 'Received', v: aedShort(t.revenue) },
              { k: 'Cost', v: aedShort(t.cost) },
            ].map((x) => (
              <div key={x.k}>
                <p className="text-[11px] uppercase tracking-widest text-[#FBF3E8]/60">{x.k}</p>
                <p className="text-2xl leading-tight tabular-nums" style={DISPLAY}>{x.v}</p>
              </div>
            ))}
          </div>
          {data.client.monthly_retainer ? <p className="mt-3 text-xs text-[#FBF3E8]/70">Retainer {aed(data.client.monthly_retainer)} a month</p> : null}
        </div>
      </div>

      {!data.can.team_cost && (
        <p className="flex items-start gap-2 rounded-xl bg-paper-50 px-4 py-3 text-sm text-umber-700">
          <Info className="mt-0.5 h-4 w-4 shrink-0" /> Team time cost is salary-based, so it’s only shown to the owner, admins and payroll.
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="card p-5">
          <p className="section-title">Month by month</p>
          <ul className="space-y-3">
            {data.months.map((m) => (
              <li key={m.month}>
                <div className="flex items-baseline justify-between text-sm">
                  <span className="font-medium text-ink">{monthLabel(m.month, false)}</span>
                  <span className={cn('tabular-nums', m.profit < 0 ? 'text-red-600' : 'text-ink')}>{aedShort(m.profit)}</span>
                </div>
                <div className="mt-1 space-y-1">
                  <div className="h-1.5 rounded-full bg-[#4F7A4A]" style={{ width: `${(m.revenue / maxMonth) * 100}%`, minWidth: m.revenue ? 4 : 0 }} title={`Received ${aed(m.revenue)}`} />
                  <div className="h-1.5 rounded-full bg-[#C79A5B]" style={{ width: `${(m.cost / maxMonth) * 100}%`, minWidth: m.cost ? 4 : 0 }} title={`Cost ${aed(m.cost)}`} />
                </div>
                <p className="mt-0.5 text-[11px] text-taupe-500 tabular-nums">{aedShort(m.revenue)} in · {aedShort(m.cost)} cost · {m.hours} h</p>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex gap-4 text-[11px] text-taupe-500">
            <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#4F7A4A]" /> Received</span>
            <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#C79A5B]" /> Cost</span>
          </div>
        </div>

        <List title={`Who worked on it · ${t.hours} h`} items={data.people} empty="No time logged for this client in this period."
          render={(p) => (
            <li key={p.id} className="py-2">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="truncate text-ink">{p.name}</span>
                <span className="shrink-0 tabular-nums text-taupe-600">{p.hours} h{p.cost !== null ? ` · ${aedShort(p.cost)}` : ''}</span>
              </div>
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-paper-100"><div className="h-full rounded-full bg-brand-600" style={{ width: `${(p.hours / maxHours) * 100}%` }} /></div>
            </li>
          )} />
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <List title="Payments received (before VAT)" items={data.payments} empty="No payments in this period."
          render={(p) => (
            <li key={`${p.date}-${p.invoice}-${p.amount}`} className="flex justify-between gap-3 py-2 text-sm">
              <span className="text-taupe-600">{dayLabel(p.date)}{p.invoice ? ` · ${p.invoice}` : ''}</span>
              <span className="tabular-nums text-ink">{aed(p.amount)}</span>
            </li>
          )} />
        <List title="Client expenses" items={data.expenses} empty="No expenses linked to this client."
          render={(e) => (
            <li key={e.id} className="flex justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 truncate text-taupe-600">{dayLabel(e.date)} · {e.description || e.category}</span>
              <span className="shrink-0 tabular-nums text-ink">{aed(e.amount)}</span>
            </li>
          )} />
        {data.freelancers && (
          <List title="Freelancers" items={data.freelancers} empty="No freelancer payments on this client’s projects."
            render={(f) => (
              <li key={f.id} className="flex justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 truncate text-taupe-600">{dayLabel(f.date)} · {f.contractor}</span>
                <span className="shrink-0 tabular-nums text-ink">{aed(f.amount)}</span>
              </li>
            )} />
        )}
      </div>
    </div>
  )
}
