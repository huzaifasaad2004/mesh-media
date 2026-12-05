'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import EmptyState from '@/components/ui/EmptyState'
import { BriefingDeck, BriefingSkeleton, useBriefing, type BriefingAlert } from '@/components/cockpit/BriefingDeck'
import GoalRings from '@/components/cockpit/GoalRings'
import WeeklyPlayer from '@/components/cockpit/WeeklyPlayer'
import { DISPLAY, dubaiTime } from '@/components/cockpit/format'

type Tab = 'today' | 'alerts' | 'weekly'

const KIND: Record<string, string> = {
  content_waiting: 'Content', overdue_tasks: 'Workload', invoice_overdue: 'Invoices',
  lead_uncontacted: 'Leads', client_idle: 'Clients', goal_behind: 'Goals',
}

function AlertsList({ alerts }: { alerts: BriefingAlert[] }) {
  if (!alerts.length) {
    return (
      <div className="card">
        <EmptyState icon={Sparkles} title="Nothing slipping" helper="Every afternoon we check for late invoices, uncontacted leads, quiet clients, waiting content, overloaded people and goals behind pace." />
      </div>
    )
  }
  return (
    <div className="card divide-y divide-paper-200 overflow-hidden">
      {alerts.map((a) => {
        const row = (
          <div className="flex items-start gap-3 px-5 py-4 hover:bg-paper-50">
            <span className={cn('mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full', a.severity === 'serious' ? 'bg-red-50 text-red-700' : 'bg-orange-50 text-orange-700')}>
              <AlertTriangle className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{a.title}</p>
              {a.body && <p className="mt-0.5 text-xs text-taupe-600">{a.body}</p>}
            </div>
            <span className="badge shrink-0 bg-paper-100 text-umber-700 normal-case">{KIND[a.kind] ?? 'Alert'}</span>
          </div>
        )
        return a.href ? <Link key={a.id} href={a.href} className="block">{row}</Link> : <div key={a.id}>{row}</div>
      })}
    </div>
  )
}

export default function BriefingPage() {
  const { data, error, hidden, loading, reload } = useBriefing()
  const [tab, setTab] = useState<Tab>('today')
  const [isAdmin, setIsAdmin] = useState(false)

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    if (t === 'alerts' || t === 'weekly') setTab(t)
    // Weekly summary is owner/admin only — probe quietly.
    fetch('/api/cockpit/weekly', { method: 'GET' }).then((r) => setIsAdmin(r.ok)).catch(() => {})
  }, [])

  const choose = (t: Tab) => {
    setTab(t)
    window.history.replaceState(null, '', t === 'today' ? '/briefing' : `/briefing?tab=${t}`)
  }

  if (hidden) {
    return (
      <div className="card">
        <EmptyState icon={Sparkles} title="The briefing is for managers" helper="Owner, admins and managers get a morning briefing here and on their phone at 9:00." />
      </div>
    )
  }

  const dateLine = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Dubai' })
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: 'today', label: 'Today', show: true },
    { key: 'alerts', label: `Heads-up${data?.alerts_total ? ` · ${data.alerts_total}` : ''}`, show: true },
    { key: 'weekly', label: 'Weekly summary', show: isAdmin },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[220px] flex-1">
          <p className="section-title !mb-1">{dateLine}</p>
          <h1 className="text-4xl text-ink" style={DISPLAY}>Morning briefing</h1>
          <p className="mt-1 text-sm text-taupe-500">
            Money, leads, ads, people and approvals at a glance{data ? ` · updated ${dubaiTime(data.generatedAt)}` : ''}.
          </p>
        </div>
        <button className="btn-secondary btn-sm" onClick={reload} disabled={loading}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh
        </button>
      </div>

      <div className="flex gap-1 overflow-x-auto rounded-xl bg-paper-100 p-1 sm:inline-flex" role="tablist">
        {tabs.filter((t) => t.show).map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => choose(t.key)}
            className={cn('whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-medium transition-colors',
              tab === t.key ? 'bg-white text-ink shadow-sm' : 'text-taupe-600 hover:text-ink')}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'today' && (
        <>
          {loading && !data ? <BriefingSkeleton count={6} /> : error && !data ? (
            <div className="card flex items-center justify-between gap-3 p-5 text-sm">
              <span className="text-taupe-600">{error}</span>
              <button className="btn-secondary btn-sm" onClick={reload}>Try again</button>
            </div>
          ) : data ? <BriefingDeck data={data} /> : null}
          <GoalRings />
          {isAdmin && <WeeklyPlayer />}
        </>
      )}

      {tab === 'alerts' && (loading && !data ? <div className="card h-48 animate-pulse" /> : <AlertsList alerts={data?.alerts ?? []} />)}

      {tab === 'weekly' && isAdmin && <WeeklyPlayer large />}
    </div>
  )
}
