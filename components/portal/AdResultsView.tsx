'use client'

import { useCallback, useEffect, useState } from 'react'
import { BarChart3, Info, Megaphone, Trophy } from 'lucide-react'
import type { AdResults } from '@/lib/clientAdResults'
import { DISPLAY, Delta, ErrorCard, Eyebrow, HERO_BG, MonthSwitcher, Shimmer, compact, dubaiDateTime, money } from '@/components/portal/ui'

/**
 * A client's own paid-ads month, honestly: only synced numbers, the sync
 * time on top, a like-for-like month-over-month comparison, and plain
 * notes where a number has a caveat. `endpoint`: /api/portal/ad-results
 * (client) or /api/clients/[id]/ad-results (staff preview).
 */
export default function AdResultsView({ endpoint, variant = 'full' }: { endpoint: string; variant?: 'full' | 'summary' }) {
  const [month, setMonth] = useState(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7))
  const [data, setData] = useState<AdResults | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hidden, setHidden] = useState(false)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`${endpoint}?month=${month}`, { cache: 'no-store' })
      const body = await res.json()
      if (res.status === 403 && body?.hidden) { setHidden(true); return }
      if (!res.ok) throw new Error(body?.error ?? 'Couldn’t load results')
      setData(body as AdResults); setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load results')
    } finally {
      setLoading(false)
    }
  }, [endpoint, month])

  useEffect(() => { load() }, [load])

  if (hidden) return null
  if (loading && !data) {
    return (
      <div className="space-y-4">
        <Shimmer className="h-40 rounded-2xl" />
        {variant === 'full' && <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{[0, 1, 2, 3].map((i) => <Shimmer key={i} className="h-24" />)}</div>}
      </div>
    )
  }
  if (error && !data) return <ErrorCard message={error} onRetry={load} />
  if (!data) return null

  const t = data.totals
  const cur = data.currency
  const prevLabel = data.previous?.label
  const synced = data.last_synced_at ? `Data synced ${dubaiDateTime(data.last_synced_at)}` : 'Not synced yet'

  const tiles: { label: string; value: string; delta?: number | null; goodWhenUp?: boolean; neutral?: boolean; note?: string }[] = [
    { label: 'Spend', value: money(t.spend, cur), delta: data.changes.spend, neutral: true },
    { label: 'Leads', value: compact(t.leads), delta: data.changes.leads },
    { label: 'Cost per lead', value: t.cpl === null ? '—' : money(t.cpl, cur, 2), delta: data.changes.cpl, goodWhenUp: false, note: t.cpl === null ? 'No leads recorded yet' : undefined },
    { label: 'Reach', value: compact(t.reach), delta: data.changes.reach, note: 'Added up day by day' },
  ]

  return (
    <div className="space-y-4">
      <div className="rounded-2xl p-5 sm:p-6 text-white" style={{ background: HERO_BG }}>
        <div className="flex flex-col sm:flex-row sm:items-start gap-4 justify-between">
          <div>
            <Eyebrow light>{data.is_current_month ? 'This month so far' : data.month_label} · paid campaigns</Eyebrow>
            {data.has_data ? (
              <>
                <p className="text-4xl sm:text-5xl leading-tight mt-1 tabular-nums" style={DISPLAY}>{compact(t.leads)} <span className="text-2xl text-white/75">leads</span></p>
                <p className="text-sm text-white/75 mt-1">
                  {money(t.spend, cur)} spent{t.cpl !== null ? ` · ${money(t.cpl, cur, 2)} per lead` : ''}
                </p>
              </>
            ) : (
              <p className="text-3xl leading-tight mt-1" style={DISPLAY}>No campaign data for {data.month_label}</p>
            )}
            <p className="text-xs text-white/60 mt-3">{synced}</p>
          </div>
          {variant === 'full' && <MonthSwitcher month={month} onChange={setMonth} label={data.month_label} />}
        </div>
      </div>

      {variant === 'summary' ? null : !data.has_data ? (
        <div className="card p-8 text-center">
          <Megaphone className="w-6 h-6 mx-auto text-taupe-500" />
          <p className="text-xl text-ink mt-2" style={DISPLAY}>Nothing to show for this month</p>
          <p className="text-sm text-taupe-500 mt-1 max-w-sm mx-auto">
            {data.connections.length ? 'No paid campaigns ran, or they haven’t synced yet. Results update every night.' : 'Your ad accounts aren’t connected yet — your account team will set this up.'}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {tiles.map((tile) => (
              <div key={tile.label} className="card p-4">
                <p className="text-xs text-taupe-500">{tile.label}</p>
                <p className="text-2xl sm:text-3xl text-ink tabular-nums mt-1 leading-none" style={DISPLAY}>{tile.value}</p>
                <div className="mt-2 flex items-center gap-1.5 flex-wrap min-h-[20px]">
                  <Delta value={tile.delta} goodWhenUp={tile.goodWhenUp} neutral={tile.neutral} />
                  {prevLabel && tile.delta !== null && tile.delta !== undefined && <span className="text-[11px] text-taupe-500">vs {prevLabel}</span>}
                  {tile.note && <span className="text-[11px] text-taupe-500">{tile.note}</span>}
                </div>
              </div>
            ))}
          </div>

          {data.best_ad && (
            <div className="card p-4 sm:p-5 flex flex-col sm:flex-row gap-4">
              <div className="w-full sm:w-40 aspect-square sm:aspect-auto sm:h-40 rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center" style={{ background: data.best_ad.thumbnail_url ? undefined : HERO_BG }}>
                {data.best_ad.thumbnail_url
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={data.best_ad.thumbnail_url} alt="" className="w-full h-full object-cover" />
                  : <Trophy className="w-8 h-8 text-white/80" />}
              </div>
              <div className="min-w-0 flex-1">
                <Eyebrow>Best ad this month</Eyebrow>
                <p className="text-2xl text-ink mt-1 leading-tight" style={DISPLAY}>{data.best_ad.name}</p>
                <p className="text-xs text-taupe-500 mt-0.5 truncate">{data.best_ad.campaign}</p>
                <div className="flex flex-wrap gap-x-6 gap-y-2 mt-3 text-sm">
                  <div><p className="text-xs text-taupe-500">Results</p><p className="text-ink font-medium tabular-nums">{compact(data.best_ad.results)}</p></div>
                  <div><p className="text-xs text-taupe-500">Clicks</p><p className="text-ink font-medium tabular-nums">{compact(data.best_ad.clicks)}</p></div>
                  <div><p className="text-xs text-taupe-500">Spend</p><p className="text-ink font-medium tabular-nums">{money(data.best_ad.spend, cur)}</p></div>
                  {data.best_ad.cost_per_result !== null && <div><p className="text-xs text-taupe-500">Per result</p><p className="text-ink font-medium tabular-nums">{money(data.best_ad.cost_per_result, cur, 2)}</p></div>}
                </div>
                <p className="text-[11px] text-taupe-500 mt-3">“Results” are leads or purchases, as the ad platform reports them.</p>
              </div>
            </div>
          )}

          {data.campaigns.length > 0 && (
            <div className="card overflow-hidden">
              <div className="px-5 pt-4 pb-2 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-brand-600" />
                <h3 className="text-lg text-ink" style={DISPLAY}>Campaigns</h3>
              </div>
              <div className="hidden md:grid grid-cols-[1fr_110px_80px_110px] gap-3 px-5 py-2 text-[11px] uppercase tracking-wider text-taupe-500 border-b border-paper-200">
                <span>Campaign</span><span className="text-right">Spend</span><span className="text-right">Leads</span><span className="text-right">Per lead</span>
              </div>
              <ul className="divide-y divide-paper-200">
                {data.campaigns.map((c) => (
                  <li key={`${c.provider}-${c.name}`} className="px-5 py-3 md:grid md:grid-cols-[1fr_110px_80px_110px] md:gap-3 md:items-center">
                    <div className="min-w-0">
                      <p className="text-sm text-ink truncate">{c.name}</p>
                      <p className="text-[11px] text-taupe-500">{c.provider === 'google_ads' ? 'Google Ads' : 'Meta'}</p>
                    </div>
                    <div className="flex md:contents gap-4 mt-1 text-xs md:text-sm tabular-nums">
                      <span className="md:text-right text-ink"><span className="md:hidden text-taupe-500">Spend </span>{money(c.spend, cur)}</span>
                      <span className="md:text-right text-ink"><span className="md:hidden text-taupe-500">Leads </span>{compact(c.leads)}</span>
                      <span className="md:text-right text-ink"><span className="md:hidden text-taupe-500">Per lead </span>{c.cpl === null ? '—' : money(c.cpl, cur, 2)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-start gap-2 text-[11px] text-taupe-500 px-1">
            <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
            <p>
              Numbers come straight from your connected ad accounts ({data.providers.map((p) => p.label).join(', ') || 'none'}) and update nightly.
              {data.previous?.partial ? ` This month is compared with the same days last month (${data.previous.label}).` : ''}
              {' '}Reach is added up day by day, so someone who saw your ads on two days counts twice.
              {data.other_currency_spend.length ? ` Spend in other currencies is not included above: ${data.other_currency_spend.map((o) => money(o.spend, o.currency)).join(', ')}.` : ''}
            </p>
          </div>
        </>
      )}
    </div>
  )
}
