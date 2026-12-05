'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarHeart, Clapperboard, Eye, Search, TrendingUp } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Shared bits for the Content Studio pages (/studio/*). */

export const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }

export async function send<T = any>(url: string, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong')
  return json as T
}

/** GET + loading / error / reload. `url` null = don't load yet. */
export function useJson<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(!!url)
  const seq = useRef(0)
  const load = useCallback(async () => {
    if (!url) { setLoading(false); return }
    const n = ++seq.current
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(url, { cache: 'no-store' })
      const json = await res.json().catch(() => ({}))
      if (n !== seq.current) return
      if (!res.ok) throw new Error(json.error ?? 'Couldn’t load this')
      setData(json as T)
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : 'Couldn’t load this')
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }, [url])
  useEffect(() => { load() }, [load])
  return { data, error, loading, reload: load, setData }
}

export type ClientLite = { id: string; company_name: string; status: string; industry: string | null }

export function useClients() {
  const q = useJson<ClientLite[]>('/api/clients')
  const list = (q.data ?? []).filter((c) => c.status !== 'churned' && c.status !== 'archived').sort((a, b) => a.company_name.localeCompare(b.company_name))
  return { clients: list, loading: q.loading, error: q.error }
}

const TABS = [
  { href: '/studio', label: 'Monthly plan', icon: Clapperboard, match: (p: string) => p === '/studio' || p.startsWith('/studio/plan') },
  { href: '/studio/footage', label: 'Find footage', icon: Search, match: (p: string) => p.startsWith('/studio/footage') },
  { href: '/studio/insights', label: 'What’s working', icon: TrendingUp, match: (p: string) => p.startsWith('/studio/insights') },
  { href: '/studio/competitors', label: 'Competitors', icon: Eye, match: (p: string) => p.startsWith('/studio/competitors') },
  { href: '/studio/seasons', label: 'Seasons', icon: CalendarHeart, match: (p: string) => p.startsWith('/studio/seasons') },
]

export function StudioHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  const pathname = usePathname() ?? ''
  return (
    <div className="mb-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="section-title !mb-1">Content Studio</p>
          <h1 className="text-3xl leading-tight text-ink" style={DISPLAY}>{title}</h1>
          {subtitle && <p className="mt-1 max-w-2xl text-sm text-taupe-600">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      <nav className="-mx-1 mt-4 flex gap-1 overflow-x-auto border-b border-sand-300 px-1 pb-px" aria-label="Content Studio">
        {TABS.map((t) => {
          const active = t.match(pathname)
          return (
            <Link key={t.href} href={t.href} aria-current={active ? 'page' : undefined}
              className={cn('inline-flex flex-shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                active ? 'border-brand-600 text-brand-700' : 'border-transparent text-taupe-600 hover:text-ink')}>
              <t.icon className="h-4 w-4" /> {t.label}
            </Link>
          )
        })}
      </nav>
    </div>
  )
}

export function ClientSelect({ clients, value, onChange, placeholder = 'Choose a client', className }: {
  clients: ClientLite[]; value: string; onChange: (id: string) => void; placeholder?: string; className?: string
}) {
  return (
    <select className={cn('input', className)} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Client">
      <option value="">{placeholder}</option>
      {clients.map((c) => <option key={c.id} value={c.id}>{c.company_name}</option>)}
    </select>
  )
}

export function ErrorBar({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="mb-4 flex items-center gap-3 rounded-lg px-4 py-2.5 text-sm" style={{ color: 'var(--danger)', background: 'var(--danger-bg)' }}>
      <span className="flex-1">{message}</span>
      {onRetry && <button className="font-medium underline" onClick={onRetry}>Try again</button>}
    </div>
  )
}

export function SkeletonCards({ count = 3, className = 'h-40' }: { count?: number; className?: string }) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, i) => <div key={i} className={cn('card animate-pulse bg-paper-100', className)} />)}
    </div>
  )
}

/** Horizontal bar list for "what's working" style comparisons. */
export function BarList({ rows, valueLabel }: { rows: { label: string; value: number; sub?: string; highlight?: boolean }[]; valueLabel?: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="mb-0.5 flex items-baseline justify-between gap-2 text-xs">
            <span className={cn('truncate', r.highlight ? 'font-semibold text-ink' : 'text-umber-700')}>{r.label}</span>
            <span className="flex-shrink-0 tabular-nums text-taupe-600">{valueLabel ? valueLabel(r.value) : r.value}{r.sub ? <span className="text-taupe-500"> · {r.sub}</span> : null}</span>
          </div>
          <div className="h-2 rounded-full bg-paper-200">
            <div className="h-2 rounded-full transition-all" style={{ width: `${Math.max(3, (r.value / max) * 100)}%`, background: r.highlight ? 'var(--brand-600, #6E1318)' : 'var(--sand-400, #C9B9A3)' }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

export const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7)
export const nextMonth = (m = thisMonth()) => {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(Date.UTC(y, mo, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
export const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
export const dayLabel = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'No date')
export const fmtNum = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))

export type Me = { id: string; role: string; permissions: string[] }
/** The signed-in person (role + effective permissions) for hiding buttons they can't use. */
export function useMe() {
  const q = useJson<Me>('/api/profiles/me')
  const me = q.data
  const role = me?.role ?? ''
  return {
    me,
    canOps: ['owner', 'admin', 'manager', 'member'].includes(role),
    isManager: ['owner', 'admin', 'manager'].includes(role),
    canPlan: !!me && (['owner', 'admin'].includes(role) || (me.permissions ?? []).includes('tasks.manage')),
  }
}
