'use client'

import Link from 'next/link'
import { CalendarHeart, ChevronRight } from 'lucide-react'
import { DISPLAY, thisMonth, useJson } from '@/components/studio/shared'

type SeasonLite = {
  key: string; name: string; date: string; dates_label: string; estimate: boolean; category_label: string
  running?: boolean; prep_now?: boolean; days_until?: number
  template: { summary: string }; clients: { id: string; name: string }[]; all_clients: boolean
}

/**
 * Dashboard: UAE / Gulf occasions in the next 6 weeks (plus ones whose prep
 * window is already open) and which clients they suit — one tap into a plan.
 * Self-hides for anyone who can't read it (non-staff) or when nothing's due.
 */
export default function ComingUpCard() {
  const { data, loading, error } = useJson<{ seasons: SeasonLite[] }>('/api/seasons')
  if (error) return null
  const list = (data?.seasons ?? []).slice(0, 4)
  if (!loading && !list.length) return null
  const month = (d: string) => (d.slice(0, 7) < thisMonth() ? thisMonth() : d.slice(0, 7))

  return (
    <div className="card mb-8">
      <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
        <h3 className="flex items-center gap-2"><CalendarHeart className="h-4 w-4 text-brand-600" /> Coming up in the next 6 weeks</h3>
        <Link href="/studio/seasons" className="text-xs font-medium text-brand-600 hover:underline">Full calendar →</Link>
      </div>
      {loading ? (
        <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-paper-100" />)}</div>
      ) : (
        <div className="grid grid-cols-1 divide-y divide-gray-100 sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4">
          {list.map((s) => {
            const first = s.clients[0]
            return (
              <div key={s.key} className="flex flex-col px-5 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-taupe-500">
                  {s.running ? 'On now' : typeof s.days_until === 'number' ? `In ${s.days_until} day${s.days_until === 1 ? '' : 's'}` : s.dates_label}
                  {s.prep_now && !s.running ? <span className="ml-1.5 rounded-full bg-brand-50 px-1.5 py-0.5 normal-case tracking-normal text-brand-700">prep now</span> : null}
                </p>
                <p className="mt-0.5 text-xl leading-tight text-ink" style={DISPLAY}>{s.name}</p>
                <p className="text-[11px] text-taupe-500">{s.dates_label}{s.estimate ? ' · est.' : ''}</p>
                <p className="mt-1 line-clamp-2 text-xs text-umber-700">{s.template.summary}</p>
                <p className="mt-1 text-[11px] text-taupe-500">{s.all_clients ? 'Suits every client' : s.clients.length ? `For ${s.clients.slice(0, 2).map((c) => c.name).join(', ')}${s.clients.length > 2 ? ` +${s.clients.length - 2}` : ''}` : ''}</p>
                <Link href={first && !s.all_clients ? `/studio?client=${first.id}&month=${month(s.date)}&season=${s.key}` : `/studio?month=${month(s.date)}&season=${s.key}`}
                  className="mt-auto inline-flex items-center gap-1 pt-2 text-xs font-medium text-brand-700">
                  Build into a plan <ChevronRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
