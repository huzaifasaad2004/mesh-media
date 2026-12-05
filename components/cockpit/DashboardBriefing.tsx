'use client'

import Link from 'next/link'
import { BriefingDeck, BriefingSkeleton, useBriefing } from './BriefingDeck'
import { DISPLAY } from './format'

/** Morning briefing strip on the dashboard (owner / admins / managers;
 *  hides itself for everyone else). */
export default function DashboardBriefing() {
  const { data, error, hidden, loading, reload } = useBriefing()
  if (hidden) return null
  const dateLine = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Dubai' })
  return (
    <section className="mb-8" aria-label="Morning briefing">
      <div className="mb-3 flex items-end justify-between gap-3">
        <div>
          <p className="section-title !mb-0">{dateLine}</p>
          <h2 className="text-2xl text-ink" style={DISPLAY}>Your briefing</h2>
        </div>
        <Link href="/briefing" className="text-xs font-medium text-brand-600 hover:underline">Open briefing →</Link>
      </div>
      {loading && !data ? <BriefingSkeleton /> : error && !data ? (
        <div className="card flex items-center justify-between gap-3 p-5 text-sm">
          <span className="text-taupe-600">The briefing couldn’t load: {error}</span>
          <button className="btn-secondary btn-sm" onClick={reload}>Try again</button>
        </div>
      ) : data ? <BriefingDeck data={data} compact /> : null}
    </section>
  )
}
