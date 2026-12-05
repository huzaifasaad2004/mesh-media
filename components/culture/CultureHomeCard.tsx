'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Flame, Megaphone } from 'lucide-react'
import ShoutoutComposer from './ShoutoutComposer'
import { DISPLAY, ShoutoutCard, badgeIcon, type CultureData } from './shared'

/** Dashboard card: my streak, the latest shout-out, and a way to give one.
 *  Hides itself when the owner has switched culture off. */
export default function CultureHomeCard() {
  const [data, setData] = useState<CultureData | null>(null)
  const [loading, setLoading] = useState(true)
  const [composing, setComposing] = useState(false)
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/culture?view=home', { cache: 'no-store' })
      if (res.ok) setData(await res.json())
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load() }, [load])

  if (loading && !data) {
    return (
      <div className="card mb-8 grid gap-4 p-5 md:grid-cols-[200px_1fr]">
        <div className="h-20 animate-pulse rounded-xl bg-paper-100" />
        <div className="h-20 animate-pulse rounded-xl bg-paper-100" />
      </div>
    )
  }
  if (!data || !data.enabled) return null

  const s = data.stats
  const latest = data.shoutouts[0]
  const badge = data.new_badges?.[0]
  const BadgeIcon = badge ? badgeIcon(badge.icon) : null

  return (
    <div className="card mb-8 p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <p className="section-title !mb-0">Culture</p>
        <Link href="/culture" className="text-xs font-medium text-brand-600 hover:underline">Leaderboard & badges →</Link>
      </div>
      <div className="grid gap-4 md:grid-cols-[220px_1fr]">
        <Link href="/culture" className="flex items-center gap-4 rounded-xl p-4 text-paper-100" style={{ background: 'linear-gradient(135deg,#5A0F15,#6E1318 55%,#3B1C14)' }}>
          <Flame className="h-8 w-8 shrink-0" style={{ color: '#E7C48D' }} aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-5xl leading-none tabular-nums" style={DISPLAY}>{s?.streak ?? 0}</p>
            <p className="mt-1 text-xs uppercase tracking-widest text-paper-100/80">day streak</p>
            {s && s.on_time_rate !== null ? <p className="mt-1 text-xs text-paper-100/70">{Math.round(s.on_time_rate)}% on time this month</p> : null}
          </div>
        </Link>
        <div className="flex min-w-0 flex-col gap-3">
          {badge && BadgeIcon ? (
            <div className="flex items-center gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-ink">
              <BadgeIcon className="h-4 w-4 text-brand-600" aria-hidden="true" />
              <span>New badge: <strong className="font-semibold">{badge.label}</strong></span>
            </div>
          ) : null}
          {latest ? <ShoutoutCard s={latest} compact /> : (
            <div className="flex items-center gap-3 rounded-xl bg-paper-50 p-4 text-sm text-umber-700">
              <Megaphone className="h-5 w-5 shrink-0 text-brand-600" aria-hidden="true" />
              No shout-outs yet this month — be the first to thank someone.
            </div>
          )}
          {data.can.give ? (
            <div>
              <button type="button" className="btn-secondary btn-sm" onClick={() => setComposing(true)}>
                <Megaphone className="h-3.5 w-3.5" /> Give a shout-out
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {composing ? (
        <ShoutoutComposer open={composing} onClose={() => setComposing(false)} people={data.people} tags={data.value_tags} onSent={load} />
      ) : null}
    </div>
  )
}
