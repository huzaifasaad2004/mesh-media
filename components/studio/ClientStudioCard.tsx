'use client'

import Link from 'next/link'
import { CalendarHeart, ChevronRight, Clapperboard, Eye, Search, TrendingUp } from 'lucide-react'
import { thisMonth, nextMonth, useJson } from '@/components/studio/shared'

type Cached = { headline: string | null; bullets: { text: string; kind: string }[]; posts_count: number; best_slot: { weekday: string; hour: string } | null; top_format: string | null }
type SeasonLite = { key: string; name: string; dates_label: string; estimate: boolean; prep_now?: boolean; running?: boolean; days_until?: number; all_clients?: boolean; clients?: { id: string }[] }
type Comp = { competitors: { id: string }[]; digest: { summary: { headline: string } | null; new_count: number } | null }

/**
 * Content Studio on the client page: what's working, occasions coming up
 * for this client, and the competitor headline — each linking to its page.
 * Reads cached summaries only (no AI call on page load).
 */
export default function ClientStudioCard({ clientId }: { clientId: string }) {
  const insights = useJson<Cached>(`/api/content-insights?client_id=${clientId}&cached=1`)
  const seasons = useJson<{ seasons: SeasonLite[] }>('/api/seasons')
  const comps = useJson<Comp>(`/api/competitors?client_id=${clientId}`)
  const day = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(8, 10))
  const planMonth = day >= 15 ? nextMonth() : thisMonth()

  const mine = (seasons.data?.seasons ?? []).filter((s) => s.all_clients || s.clients?.some((c) => c.id === clientId)).slice(0, 3)
  const ins = insights.data
  const win = ins?.bullets.find((b) => b.kind === 'win')
  const c = comps.data

  return (
    <div className="card">
      <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
        <h3 className="flex items-center gap-2"><Clapperboard className="h-4 w-4 text-brand-600" /> Content Studio</h3>
        <Link href={`/studio?client=${clientId}&month=${planMonth}`} className="btn-secondary btn-sm">Plan {new Date(`${planMonth}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })} content</Link>
      </div>
      <div className="grid grid-cols-1 divide-y divide-gray-100 md:grid-cols-3 md:divide-x md:divide-y-0">
        <Section href={`/studio/insights?client=${clientId}`} icon={TrendingUp} title="What’s working" loading={insights.loading}>
          {ins?.posts_count ? (
            <>
              <p className="text-sm text-ink">{ins.headline ?? `${ins.posts_count} posts analysed`}</p>
              {win && <p className="mt-1 text-xs text-taupe-600">↑ {win.text}</p>}
              {ins.best_slot && <p className="mt-1 text-[11px] text-taupe-500">Best slot: {ins.best_slot.weekday} {ins.best_slot.hour}</p>}
            </>
          ) : <p className="text-xs text-taupe-500">No post numbers yet — connect Instagram in Campaign Reports.</p>}
        </Section>
        <Section href="/studio/seasons" icon={CalendarHeart} title="Coming up" loading={seasons.loading}>
          {mine.length ? (
            <ul className="space-y-1">
              {mine.map((s) => (
                <li key={s.key} className="text-sm text-ink">
                  {s.name} <span className="text-[11px] text-taupe-500">· {s.running ? 'on now' : s.dates_label}{s.estimate ? ' (est.)' : ''}{s.prep_now && !s.running ? ' · prep now' : ''}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-taupe-500">No big occasions for this client in the next 6 weeks.</p>}
        </Section>
        <Section href={`/studio/competitors?client=${clientId}`} icon={Eye} title="Competitors" loading={comps.loading}>
          {c?.digest?.summary ? (
            <>
              <p className="text-sm text-ink">{c.digest.summary.headline}</p>
              <p className="mt-1 text-[11px] text-taupe-500">{c.digest.new_count} new ads this week</p>
            </>
          ) : <p className="text-xs text-taupe-500">{c?.competitors.length ? `${c.competitors.length} watched — summary arrives Monday.` : 'None added yet.'}</p>}
        </Section>
      </div>
      <div className="border-t border-gray-100 px-5 py-2.5">
        <Link href={`/studio/footage?client=${clientId}`} className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-700"><Search className="h-3.5 w-3.5" /> Find this client’s footage</Link>
      </div>
    </div>
  )
}

function Section({ href, icon: Icon, title, loading, children }: { href: string; icon: typeof Eye; title: string; loading: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} className="group block px-5 py-4 hover:bg-paper-50">
      <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-taupe-500">
        <Icon className="h-3.5 w-3.5" /> {title} <ChevronRight className="ml-auto h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
      </p>
      {loading ? <div className="h-10 animate-pulse rounded bg-paper-100" /> : children}
    </Link>
  )
}
