'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { ArrowUpRight, FlaskConical, Loader2, RefreshCw, ThumbsDown, ThumbsUp, TrendingUp } from 'lucide-react'
import EmptyState from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { BarList, ClientSelect, DISPLAY, ErrorBar, SkeletonCards, StudioHeader, fmtNum, send, useClients, useJson, useMe } from '@/components/studio/shared'
import { cn } from '@/lib/utils'

type Group = { key: string; label: string; posts: number; avg_reach: number; avg_views: number; avg_engagement_rate: number; score: number }
type Stats = {
  window_days: number; posts: number
  totals: { reach: number; views: number; engagements: number }
  median: { reach: number; engagement_rate: number }
  formats: Group[]; deliverables: Group[]; hooks: Group[]; weekdays: Group[]; hours: Group[]; caption_length: Group[]
  best_slot: { weekday: string; hour: string } | null
  top_posts: { id: string; hook: string; format: string; reach: number; views: number; engagement_rate: number; permalink: string | null; thumbnail_url: string | null; posted_at: string; score: number }[]
  low_posts: { hook: string; format: string; reach: number; engagement_rate: number; permalink: string | null }[]
}
type Insights = {
  stats: Stats | null; bullets: { text: string; kind: 'win' | 'avoid' | 'try' }[]; headline: string | null
  posts_count: number; generated_at: string | null; connected: boolean; small_sample: boolean
  sync?: { account: string | null; posts: number; matched: number; error?: string; note?: string }[]
}

const BULLET = {
  win: { icon: ThumbsUp, tone: 'text-green-700 bg-green-50', label: 'Do more' },
  avoid: { icon: ThumbsDown, tone: 'text-red-600 bg-red-50', label: 'Do less' },
  try: { icon: FlaskConical, tone: 'text-brand-700 bg-brand-50', label: 'Try next' },
} as const
const pretty = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

export default function InsightsPage() {
  const params = useSearchParams()
  const router = useRouter()
  const toast = useToast()
  const { clients, loading: clientsLoading } = useClients()
  const { canOps } = useMe()
  const [clientId, setClientId] = useState(params?.get('client') ?? '')
  const [refreshing, setRefreshing] = useState(false)
  const { data, error, loading, reload, setData } = useJson<Insights>(clientId ? `/api/content-insights?client_id=${clientId}` : null)

  const pickClient = (id: string) => {
    setClientId(id)
    router.replace(id ? `/studio/insights?client=${id}` : '/studio/insights', { scroll: false })
  }

  async function refresh() {
    setRefreshing(true)
    try {
      const r = await send<Insights>('/api/content-insights', 'POST', { client_id: clientId })
      setData(r)
      const note = r.sync?.find((s) => s.error || s.note)
      toast.success(note ? (note.error ?? note.note)! : `Updated from ${r.sync?.reduce((s, x) => s + x.posts, 0) ?? 0} posts`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t refresh')
    } finally {
      setRefreshing(false)
    }
  }

  const s = data?.stats
  const scoreLabel = (v: number) => `${v.toFixed(1)}×`
  const rows = (gs: Group[] | undefined, max = 6) => (gs ?? []).slice(0, max).map((g, i) => ({
    label: g.label, value: g.score, sub: `${g.posts} post${g.posts === 1 ? '' : 's'}`, highlight: i === 0 && g.posts >= 2,
  }))

  return (
    <div>
      <StudioHeader
        title="What’s working"
        subtitle="Real numbers from the client’s Instagram posts — which formats, hooks and posting times beat their usual post. Winners feed straight into the monthly plan."
        actions={clientId && canOps ? <button className="btn-secondary btn-sm" onClick={refresh} disabled={refreshing}>{refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Pull latest posts</button> : undefined}
      />
      <div className="mb-5 max-w-sm"><ClientSelect clients={clients} value={clientId} onChange={pickClient} /></div>

      {!clientId ? (
        <div className="card"><EmptyState icon={TrendingUp} title={clientsLoading ? 'Loading clients…' : 'Choose a client'} helper="Pick a client to see what’s working on their pages." /></div>
      ) : error ? <ErrorBar message={error} onRetry={reload} /> : loading && !data ? <SkeletonCards count={6} /> : !data?.connected && !data?.posts_count ? (
        <div className="card">
          <EmptyState icon={TrendingUp} title="No Instagram connected"
            helper="Connect this client’s Instagram under Campaign Reports. Post numbers then arrive every night and this page fills in."
            action={<Link href="/campaign-reporting" className="btn-primary btn-sm">Open Campaign Reports</Link>} />
        </div>
      ) : !s || !data.posts_count ? (
        <div className="card">
          <EmptyState icon={TrendingUp} title="No posts yet" helper="Instagram is connected but no posts have been pulled. Numbers arrive with tonight’s sync."
            action={canOps ? <button className="btn-primary btn-sm" onClick={refresh} disabled={refreshing}>Pull posts now</button> : undefined} />
        </div>
      ) : (
        <div className="space-y-4">
          {/* Headline */}
          <div className="card p-5">
            <p className="section-title">Last {s.window_days} days · {s.posts} posts</p>
            {data.headline && <p className="text-2xl leading-snug text-ink" style={DISPLAY}>{data.headline}</p>}
            {data.small_sample && <p className="mt-1 text-xs text-amber-700">Only a few posts so far — treat these as early signals, not rules.</p>}
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Total reach" value={fmtNum(s.totals.reach)} />
              <Stat label="Typical reach" value={fmtNum(s.median.reach)} />
              <Stat label="Typical engagement" value={`${s.median.engagement_rate}%`} />
              <Stat label="Best slot (Dubai)" value={s.best_slot ? `${s.best_slot.weekday.slice(0, 3)} ${s.best_slot.hour}` : '—'} />
            </div>
          </div>

          {/* Bullets */}
          {data.bullets.length > 0 && (
            <div className="card p-5">
              <p className="section-title">Aether’s read</p>
              <ul className="space-y-2">
                {data.bullets.map((b, i) => {
                  const m = BULLET[b.kind] ?? BULLET.try
                  return (
                    <li key={i} className="flex gap-3">
                      <span className={cn('flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full', m.tone)} title={m.label}><m.icon className="h-3.5 w-3.5" /></span>
                      <p className="pt-1 text-sm text-umber-700">{b.text}</p>
                    </li>
                  )
                })}
              </ul>
              <p className="mt-3 text-[11px] text-taupe-500">Written from the numbers below{data.generated_at ? ` · updated ${new Date(data.generated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}.</p>
            </div>
          )}

          {/* Charts */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <ChartCard title="Formats" rows={rows(s.formats)} fmt={scoreLabel} />
            <ChartCard title="Hook styles" rows={rows(s.hooks)} fmt={scoreLabel} />
            <ChartCard title="Day of week" rows={rows(s.weekdays, 7)} fmt={scoreLabel} />
            <ChartCard title="Time of day (Dubai)" rows={rows(s.hours, 7)} fmt={scoreLabel} />
            {s.deliverables.length > 0 && <ChartCard title="Deliverable types (matched to our content)" rows={rows(s.deliverables)} fmt={scoreLabel} />}
            <ChartCard title="Caption length" rows={rows(s.caption_length)} fmt={scoreLabel} />
          </div>
          <p className="text-[11px] text-taupe-500">Score: 1.0× is a typical post for this account (half reach, half engagement rate). Groups with one or two posts are weak signals.</p>

          {/* Top posts */}
          <div className="card p-5">
            <p className="section-title">Top posts</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {s.top_posts.map((p) => (
                <a key={p.id} href={p.permalink ?? undefined} target="_blank" rel="noreferrer" className="flex gap-3 rounded-xl border border-sand-300 p-2 hover:bg-paper-50">
                  {p.thumbnail_url
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={p.thumbnail_url} alt="" loading="lazy" className="h-16 w-16 flex-shrink-0 rounded-lg object-cover" />
                    : <div className="h-16 w-16 flex-shrink-0 rounded-lg bg-paper-200" />}
                  <div className="min-w-0">
                    <p className="line-clamp-2 text-xs text-ink">{p.hook}</p>
                    <p className="mt-1 text-[11px] text-taupe-500">{pretty(p.format)} · {fmtNum(p.reach)} reach · {p.engagement_rate}% eng.</p>
                    <p className="text-[11px] font-semibold text-brand-700">{p.score.toFixed(1)}× typical {p.permalink && <ArrowUpRight className="inline h-3 w-3" />}</p>
                  </div>
                </a>
              ))}
            </div>
            {s.low_posts.length > 0 && (
              <>
                <p className="section-title mt-5">Lowest</p>
                <ul className="space-y-1 text-xs text-taupe-600">
                  {s.low_posts.map((p, i) => <li key={i} className="truncate">{pretty(p.format)} · {fmtNum(p.reach)} reach · {p.engagement_rate}% — “{p.hook}”</li>)}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-taupe-500">{label}</p>
      <p className="text-3xl tabular-nums text-ink" style={DISPLAY}>{value}</p>
    </div>
  )
}

function ChartCard({ title, rows, fmt }: { title: string; rows: { label: string; value: number; sub?: string; highlight?: boolean }[]; fmt: (v: number) => string }) {
  return (
    <div className="card p-5">
      <p className="section-title">{title}</p>
      {rows.length ? <BarList rows={rows} valueLabel={fmt} /> : <p className="text-sm text-taupe-500">Not enough posts yet.</p>}
    </div>
  )
}
