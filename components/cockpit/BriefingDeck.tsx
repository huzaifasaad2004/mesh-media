'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CheckCircle2, Megaphone, Monitor, Sparkles, UserPlus, Wallet } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DISPLAY, aed, aedShort, dayLabel, plural, sinceLabel } from './format'

export type BriefingAlert = { id: string; kind: string; severity: 'normal' | 'serious'; title: string; body: string | null; href: string | null; first_seen_at: string }

export type BriefingData = {
  day: string
  generatedAt: string
  can: { finance: boolean; payroll: boolean; leads: boolean; ads: boolean; team: boolean }
  cash: null | {
    inToday: number; inTodayCount: number; inYesterday: number; spentToday: number; spentTodayCount: number
    received: { client: string; amount: number; invoice: string | null }[]
    salariesDue: null | { dueAED: number; dueCount: number; paidThisMonthAED: number }
  }
  overdue: null | { count: number; amount: number; items: { id: string; client: string; number: string | null; owed: number; days: number }[] }
  leads: null | { count: number; items: { id: string; name: string; source: string; ad: boolean }[]; bySource: Record<string, number> }
  ads: null | { spend: number; leads: number; accounts: number; syncedAt: string | null }
  working: null | { id: string; name: string; avatar_url: string | null; since: string | null; client: string | null; via: 'tracker' | 'timer' }[]
  approvals: null | { expenses: number; timeOff: number; other: number; content: number; contentWithClient: number; clientRequests: number; total: number }
  alerts: BriefingAlert[]
  alerts_total: number
}

/** Loads /api/cockpit/briefing. `hidden` = not for this person (403). */
export function useBriefing() {
  const [data, setData] = useState<BriefingData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hidden, setHidden] = useState(false)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/cockpit/briefing', { cache: 'no-store' })
      if (res.status === 401 || res.status === 403) { setHidden(true); return }
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Could not load the briefing')
      setData(body)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the briefing')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])
  return { data, error, hidden, loading, reload: load }
}

function Card({ href, children, className, tone = 'paper' }: { href?: string; children: ReactNode; className?: string; tone?: 'paper' | 'hero' }) {
  const body = (
    <div
      className={cn(
        'relative h-full overflow-hidden rounded-2xl p-5 transition-shadow',
        tone === 'hero' ? 'text-[#FBF3E8] shadow-lg' : 'card hover:shadow-md',
        className,
      )}
      style={tone === 'hero' ? { background: 'linear-gradient(135deg, #5A0F15 0%, #7A1820 55%, #3B1C14 100%)' } : undefined}
    >
      {tone === 'hero'
        ? <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 90% 0%, rgba(255,255,255,0.16), transparent 55%)' }} />
        : <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-[0.07]" style={{ background: 'radial-gradient(circle, #C79A5B, transparent 70%)' }} />}
      <div className="relative flex h-full flex-col">{children}</div>
    </div>
  )
  return href ? <Link href={href} className="block h-full focus:outline-none focus-visible:ring-2 focus-visible:ring-rose rounded-2xl">{body}</Link> : body
}

function Kicker({ icon: Icon, children, light }: { icon: typeof Wallet; children: ReactNode; light?: boolean }) {
  return (
    <p className={cn('flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.18em]', light ? 'text-[#FBF3E8]/70' : 'text-taupe-500')}>
      <Icon className="h-3.5 w-3.5" /> {children}
    </p>
  )
}

function Big({ children, light, className }: { children: ReactNode; light?: boolean; className?: string }) {
  return <p className={cn('mt-1 text-4xl leading-none tabular-nums', light ? 'text-[#FBF3E8]' : 'text-ink', className)} style={DISPLAY}>{children}</p>
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join('') || '?'
}

/** The briefing as a deck of cards: swipe on phones, a grid on desktop. */
export function BriefingDeck({ data, compact = false }: { data: BriefingData; compact?: boolean }) {
  const cards: { key: string; node: ReactNode }[] = []
  const c = data.cash

  if (c) cards.push({
    key: 'cash',
    node: (
      <Card tone="hero" href="/finance">
        <Kicker icon={Wallet} light>Cash today</Kicker>
        <div className="mt-2 flex items-end gap-2">
          <ArrowDownRight className="mb-1 h-5 w-5 text-[#C79A5B]" />
          <Big light>{aedShort(c.inToday)}</Big>
        </div>
        <p className="mt-1 text-xs text-[#FBF3E8]/70">
          {c.inTodayCount ? `${plural(c.inTodayCount, 'payment')} in` : 'Nothing in yet today'} · yesterday {aedShort(c.inYesterday)}
        </p>
        <div className="mt-auto grid grid-cols-2 gap-3 border-t border-white/20 pt-3 text-sm">
          <div>
            <p className="text-[11px] uppercase tracking-widest text-[#FBF3E8]/60">Out today</p>
            <p className="flex items-center gap-1 tabular-nums"><ArrowUpRight className="h-3.5 w-3.5 text-[#E8A5A9]" />{aedShort(c.spentToday)}</p>
          </div>
          {c.salariesDue ? (
            <div>
              <p className="text-[11px] uppercase tracking-widest text-[#FBF3E8]/60">Salaries to pay</p>
              <p className="tabular-nums">{c.salariesDue.dueCount ? `${aedShort(c.salariesDue.dueAED)} · ${c.salariesDue.dueCount}` : 'All paid'}</p>
            </div>
          ) : null}
        </div>
      </Card>
    ),
  })

  if (data.overdue) {
    const o = data.overdue
    cards.push({
      key: 'overdue',
      node: (
        <Card href="/finance/invoices">
          <Kicker icon={AlertTriangle}>Overdue invoices</Kicker>
          <Big className={o.count ? 'text-[#B23A2E]' : ''}>{o.count ? aedShort(o.amount) : 'All clear'}</Big>
          <p className="mt-1 text-xs text-taupe-500">{o.count ? `${plural(o.count, 'invoice')} past due` : 'No client is late paying'}</p>
          {!compact && o.items.length > 0 && (
            <ul className="mt-3 space-y-1.5 text-sm">
              {o.items.slice(0, 3).map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2">
                  <span className="truncate text-umber-700">{i.client}</span>
                  <span className="shrink-0 tabular-nums text-taupe-600">{aedShort(i.owed)} · {i.days}d</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ),
    })
  }

  if (data.leads) {
    const l = data.leads
    cards.push({
      key: 'leads',
      node: (
        <Card href="/crm">
          <Kicker icon={UserPlus}>New leads · 24 h</Kicker>
          <Big>{l.count}</Big>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {Object.entries(l.bySource).slice(0, 4).map(([s, n]) => (
              <span key={s} className="badge bg-paper-100 text-umber-700 normal-case">{s} · {n}</span>
            ))}
            {!l.count && <span className="text-xs text-taupe-500">No new leads since yesterday</span>}
          </div>
          {!compact && l.items.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-umber-700">
              {l.items.slice(0, 3).map((x) => <li key={x.id} className="truncate">{x.name}</li>)}
            </ul>
          )}
        </Card>
      ),
    })
  }

  if (data.ads) {
    const a = data.ads
    cards.push({
      key: 'ads',
      node: (
        <Card href="/ads">
          <Kicker icon={Megaphone}>Ads · yesterday</Kicker>
          <Big>{aedShort(a.spend)}</Big>
          <p className="mt-1 text-xs text-taupe-500">
            {a.leads ? `${plural(a.leads, 'lead')} · ${aed(a.spend / a.leads)} each` : a.spend ? 'No leads from ads yesterday' : 'Nothing spent yesterday'}
          </p>
          {a.syncedAt && <p className="mt-auto pt-3 text-[11px] text-taupe-500">Synced {dayLabel(a.syncedAt)}</p>}
        </Card>
      ),
    })
  }

  if (data.working) {
    const w = data.working
    cards.push({
      key: 'working',
      node: (
        <Card href="/activity">
          <Kicker icon={Monitor}>Working now</Kicker>
          <Big>{w.length}</Big>
          {w.length ? (
            <ul className="mt-3 space-y-2">
              {w.slice(0, compact ? 3 : 5).map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-sm">
                  <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-50 text-[11px] font-semibold text-brand-700">
                    {p.avatar_url ? <img src={p.avatar_url} alt="" className="h-7 w-7 rounded-full object-cover" /> : initials(p.name)}
                    <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[#4F7A4A] ring-2 ring-white" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-umber-700">{p.name}{p.client ? <span className="text-taupe-500"> · {p.client}</span> : null}</span>
                  {p.since && <span className="shrink-0 text-xs tabular-nums text-taupe-500">{sinceLabel(p.since)}</span>}
                </li>
              ))}
              {w.length > (compact ? 3 : 5) && <li className="text-xs text-taupe-500">and {w.length - (compact ? 3 : 5)} more</li>}
            </ul>
          ) : <p className="mt-1 text-xs text-taupe-500">Nobody has a timer or Mesh Tracker running.</p>}
        </Card>
      ),
    })
  }

  if (data.approvals) {
    const p = data.approvals
    const rows = [
      { label: 'Expense requests', n: p.expenses, href: '/approvals' },
      { label: 'Time off', n: p.timeOff, href: '/approvals' },
      { label: 'Other requests', n: p.other, href: '/approvals' },
      { label: 'Content to review', n: p.content, href: '/content' },
      { label: 'Client requests', n: p.clientRequests, href: '/requests' },
    ].filter((r) => r.n > 0)
    cards.push({
      key: 'approvals',
      node: (
        <Card href="/approvals">
          <Kicker icon={CheckCircle2}>Waiting on you</Kicker>
          <Big>{p.total || 'None'}</Big>
          {rows.length ? (
            <ul className="mt-3 space-y-1.5 text-sm">
              {rows.slice(0, 4).map((r) => (
                <li key={r.label} className="flex justify-between gap-2"><span className="text-umber-700">{r.label}</span><span className="tabular-nums font-medium text-ink">{r.n}</span></li>
              ))}
            </ul>
          ) : <p className="mt-1 text-xs text-taupe-500">No approvals waiting.{p.contentWithClient ? ` ${p.contentWithClient} with clients.` : ''}</p>}
        </Card>
      ),
    })
  }

  if (data.alerts_total > 0) {
    cards.push({
      key: 'alerts',
      node: (
        <Card href="/briefing?tab=alerts">
          <Kicker icon={Sparkles}>Heads-up</Kicker>
          <Big>{data.alerts_total}</Big>
          <ul className="mt-3 space-y-1.5 text-sm">
            {data.alerts.slice(0, compact ? 2 : 3).map((a) => (
              <li key={a.id} className="flex gap-2">
                <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', a.severity === 'serious' ? 'bg-[#B23A2E]' : 'bg-[#C79A5B]')} />
                <span className="line-clamp-2 text-umber-700">{a.title}</span>
              </li>
            ))}
          </ul>
        </Card>
      ),
    })
  }

  if (!cards.length) {
    return (
      <div className="card px-5 py-10 text-center">
        <p className="text-xl text-ink" style={DISPLAY}>A quiet morning</p>
        <p className="mt-1 text-sm text-taupe-500">Nothing in your briefing needs you right now.</p>
      </div>
    )
  }

  return (
    <div
      className={cn(
        // Phones: a swipeable row of cards (snap). Tablet/desktop: a grid.
        '-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:snap-none sm:overflow-visible sm:px-0',
        compact ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-2 xl:grid-cols-3',
      )}
      style={{ scrollbarWidth: 'none' }}
    >
      {cards.map((c) => (
        <div key={c.key} className={cn('w-[82%] shrink-0 snap-center sm:w-auto', compact ? 'min-h-[190px]' : 'min-h-[220px]')}>{c.node}</div>
      ))}
    </div>
  )
}

export function BriefingSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="-mx-4 flex gap-3 overflow-hidden px-4 sm:mx-0 sm:grid sm:grid-cols-2 sm:px-0 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card h-[190px] w-[82%] shrink-0 animate-pulse p-5 sm:w-auto">
          <div className="h-3 w-24 rounded bg-paper-200" />
          <div className="mt-3 h-9 w-32 rounded bg-paper-200" />
          <div className="mt-3 h-3 w-40 rounded bg-paper-100" />
        </div>
      ))}
    </div>
  )
}
