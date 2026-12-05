'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, Film, Image as ImageIcon, Layers, Camera, Clapperboard, Sparkles, CircleDot } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import type { PackageTracker } from '@/lib/clientPackages'
import { DISPLAY, ErrorCard, Eyebrow, HERO_BG, MonthSwitcher, ProgressRing, Shimmer, dubaiDate } from '@/components/portal/ui'

const TYPE_ICON: Record<string, typeof Film> = {
  short_video: Film, long_video: Clapperboard, static_post: ImageIcon, carousel: Layers, story: CircleDot, photo_shoot: Camera, other: Sparkles,
}

/**
 * "This month: 28 of 40 short videos delivered" — rings per deliverable,
 * then the delivered pieces. `endpoint` is /api/portal/package (client) or
 * /api/clients/[id]/package (staff, wraps the tracker in { tracker }).
 * Refreshes every minute, when the tab regains focus, and instantly when a
 * content item for this client changes (Supabase realtime, RLS-filtered).
 */
export default function PackageTrackerView({ endpoint, clientId, variant = 'full', itemHref, initialMonth, hideWhenEmpty = false }: {
  endpoint: string
  /** Render nothing when no package is set up and nothing was delivered (overview cards). */
  hideWhenEmpty?: boolean
  clientId?: string
  variant?: 'full' | 'summary'
  itemHref?: (item: PackageTracker['delivered'][number]) => string | null
  initialMonth?: string
}) {
  const [month, setMonth] = useState(initialMonth ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7))
  const [data, setData] = useState<PackageTracker | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const latest = useRef(month)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const res = await fetch(`${endpoint}?month=${month}`, { cache: 'no-store' })
      const body = await res.json()
      if (!res.ok) throw new Error(body?.error ?? 'Couldn’t load the package')
      if (latest.current === month) { setData((body.tracker ?? body) as PackageTracker); setError(null) }
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : 'Couldn’t load the package')
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [endpoint, month])

  useEffect(() => { latest.current = month; load() }, [load, month])

  useEffect(() => {
    const tick = setInterval(() => load(true), 60_000)
    const onFocus = () => load(true)
    window.addEventListener('focus', onFocus)
    const supabase = createClient()
    const channel = supabase.channel(`package-${clientId ?? 'me'}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'content_items', ...(clientId ? { filter: `client_id=eq.${clientId}` } : {}) }, () => load(true))
      .subscribe()
    return () => { clearInterval(tick); window.removeEventListener('focus', onFocus); supabase.removeChannel(channel) }
  }, [load, clientId])

  if (loading && !data) {
    if (hideWhenEmpty) return null
    return (
      <div className="space-y-4">
        <Shimmer className="h-44 rounded-2xl" />
        {variant === 'full' && <div className="grid grid-cols-2 sm:grid-cols-3 gap-3"><Shimmer className="h-24" /><Shimmer className="h-24" /><Shimmer className="h-24" /></div>}
      </div>
    )
  }
  if (error && !data) return hideWhenEmpty ? null : <ErrorCard message={error} onRetry={() => load()} />
  if (!data) return null
  if (hideWhenEmpty && !data.package && !data.totals.delivered) return null

  const pct = data.totals.planned ? data.totals.delivered_in_package / data.totals.planned : 0
  const lead = data.lines.slice().sort((a, b) => b.quantity - a.quantity)[0]
  const headline = lead ? `${lead.delivered} of ${lead.quantity} ${lead.label}` : data.totals.delivered ? `${data.totals.delivered} delivered` : 'Nothing delivered yet'

  return (
    <div className="space-y-4">
      {/* Hero */}
      <div className="rounded-2xl p-5 sm:p-6 text-white relative overflow-hidden" style={{ background: HERO_BG }}>
        <div className="flex flex-col sm:flex-row sm:items-center gap-5">
          <ProgressRing value={pct} size={variant === 'summary' ? 92 : 112} stroke={8} color="#D8AE6E" track="rgba(255,255,255,0.16)">
            <span className="text-3xl leading-none tabular-nums" style={DISPLAY}>{data.totals.planned ? `${Math.round(pct * 100)}%` : '—'}</span>
            <span className="text-[10px] uppercase tracking-widest text-white/60 mt-1">delivered</span>
          </ProgressRing>
          <div className="min-w-0 flex-1">
            <Eyebrow light>{data.is_current_month ? 'This month' : data.month_label}{data.package ? ` · ${data.package.name}` : ''}</Eyebrow>
            <p className="text-3xl sm:text-4xl leading-tight mt-1" style={DISPLAY}>{data.package ? headline : 'No package set up yet'}</p>
            <p className="text-sm text-white/75 mt-1">
              {data.package
                ? data.lines.length > 1
                  ? data.lines.filter((l) => l !== lead).map((l) => `${l.delivered} of ${l.quantity} ${l.label}`).join(' · ')
                  : `${data.totals.delivered} ${data.totals.delivered === 1 ? 'piece' : 'pieces'} delivered so far`
                : 'Your monthly package will appear here once your account team sets it up.'}
            </p>
          </div>
          {variant === 'full' && (
            <div className="sm:self-start">
              <MonthSwitcher month={month} onChange={setMonth} label={data.month_label} />
            </div>
          )}
        </div>
      </div>

      {variant === 'summary' ? null : (
        <>
          {/* Per-deliverable rings */}
          {data.lines.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {data.lines.map((l) => {
                const Icon = TYPE_ICON[l.deliverable_type] ?? Sparkles
                const done = l.delivered >= l.quantity
                return (
                  <div key={l.deliverable_type} className="card p-4 flex items-center gap-3">
                    <ProgressRing value={l.quantity ? l.delivered / l.quantity : 0} size={56} stroke={5} color={done ? 'var(--success)' : 'var(--primary)'}>
                      <Icon className="w-4 h-4" style={{ color: done ? 'var(--success)' : 'var(--primary)' }} />
                    </ProgressRing>
                    <div className="min-w-0">
                      <p className="text-2xl text-ink tabular-nums leading-none" style={DISPLAY}>{l.delivered}<span className="text-taupe-500 text-lg"> / {l.quantity}</span></p>
                      <p className="text-xs text-taupe-600 mt-1 capitalize truncate">{l.label}</p>
                      {typeof l.unit_price === 'number' && <p className="text-[11px] text-taupe-500">AED {l.unit_price.toLocaleString('en-AE')} each</p>}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {data.extras.length > 0 && (
            <p className="text-xs text-taupe-500 px-1">
              Also delivered this month: {data.extras.map((e) => `${e.delivered} ${e.label}`).join(', ')}.
            </p>
          )}

          {/* Delivered list */}
          <div className="card overflow-hidden">
            <div className="px-5 pt-4 pb-2 flex items-baseline justify-between">
              <h3 className="text-lg text-ink" style={DISPLAY}>Delivered in {data.month_label.split(' ')[0]}</h3>
              <span className="text-xs text-taupe-500">{data.totals.delivered} {data.totals.delivered === 1 ? 'piece' : 'pieces'}</span>
            </div>
            {data.delivered.length === 0 ? (
              <div className="px-5 pb-8 pt-4 text-center">
                <CheckCircle2 className="w-6 h-6 mx-auto text-taupe-500" />
                <p className="text-sm text-taupe-500 mt-2">{data.is_current_month ? 'Pieces appear here the moment they’re delivered.' : 'Nothing was delivered this month.'}</p>
              </div>
            ) : (
              <ul className="divide-y divide-paper-200">
                {data.delivered.map((d) => {
                  const Icon = TYPE_ICON[d.deliverable_type] ?? Sparkles
                  const href = itemHref?.(d) ?? null
                  const thumb = d.thumbnail_url ?? (d.file_url && /\.(png|jpe?g|webp|gif|avif)(\?|$)/i.test(d.file_url) ? d.file_url : null)
                  const inner = (
                    <div className="flex items-center gap-3 px-5 py-3">
                      <div className="w-11 h-11 rounded-lg overflow-hidden bg-paper-100 flex items-center justify-center flex-shrink-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {thumb ? <img src={thumb} alt="" className="w-full h-full object-cover" loading="lazy" /> : <Icon className="w-4 h-4 text-brand-600" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-ink truncate">{d.title}</p>
                        <p className="text-xs text-taupe-500 capitalize">{d.deliverable_type.replace('_', ' ')} · {dubaiDate(d.delivered_at)}</p>
                      </div>
                      <CheckCircle2 className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--success)' }} />
                    </div>
                  )
                  return <li key={`${d.kind}-${d.id}`}>{href ? <Link href={href} className="block hover:bg-paper-50">{inner}</Link> : inner}</li>
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}
