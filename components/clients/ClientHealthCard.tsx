'use client'

import { useEffect, useState } from 'react'
import { Activity, TrendingDown, TrendingUp } from 'lucide-react'
import { CHURN_LEVEL_COLOR, CHURN_LEVEL_LABEL, type ChurnLevel } from '@/lib/churnRisk'

type Reason = { text: string; impact: number; area: string }
type Health = { score: number; level: ChurnLevel; reasons: Reason[]; trend: { date: string; score: number }[]; change_7d: number | null; scored_at: string | null; live: boolean; sentiment_note: string | null }

const BAR: Record<ChurnLevel, string> = { healthy: 'var(--success, #4F7A4A)', watch: 'var(--warning, #B8801F)', at_risk: 'var(--danger, #B23A2E)', critical: 'var(--danger, #B23A2E)' }
const AREA: Record<string, string> = { approvals: 'Approvals', payments: 'Payments', delivery: 'Delivery', results: 'Results', engagement: 'Engagement', tone: 'Tone', status: 'Status' }

/** Client health (0–100) with reasons and a 30-day trend — managers/finance. */
export default function ClientHealthCard({ clientId }: { clientId: string }) {
  const [h, setH] = useState<Health | null | undefined>(undefined)
  useEffect(() => {
    fetch(`/api/clients/health?client_id=${clientId}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((d) => setH(d?.health ?? null)).catch(() => setH(null))
  }, [clientId])

  if (h === undefined) return <div className="card p-5"><div className="h-4 w-28 bg-gray-100 rounded animate-pulse mb-3" /><div className="h-10 bg-gray-100 rounded animate-pulse" /></div>
  if (h === null) return null
  const pts = h.trend.length > 1 ? h.trend : null
  const path = pts ? pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i / (pts.length - 1)) * 100},${30 - (p.score / 100) * 28}`).join(' ') : ''
  const negatives = h.reasons.filter((r) => r.impact < 0)
  const positives = h.reasons.filter((r) => r.impact > 0)

  return (
    <div id="health" className="card p-5 scroll-mt-20">
      <div className="flex items-center justify-between mb-3">
        <h3 className="flex items-center gap-2"><Activity className="w-4 h-4 text-gray-400" /> Client health</h3>
        <span className={`badge ${CHURN_LEVEL_COLOR[h.level]}`}>{CHURN_LEVEL_LABEL[h.level]}</span>
      </div>
      <div className="flex items-end justify-between gap-3 mb-2">
        <div className="flex items-baseline gap-2">
          <span className="text-4xl tabular-nums text-umber-800" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>{h.score}</span>
          <span className="text-xs text-gray-400">/ 100</span>
          {h.change_7d !== null && h.change_7d !== 0 && (
            <span className={`text-xs flex items-center gap-0.5 tabular-nums ${h.change_7d < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
              {h.change_7d < 0 ? <TrendingDown className="w-3 h-3" /> : <TrendingUp className="w-3 h-3" />}{h.change_7d > 0 ? '+' : ''}{h.change_7d} this week
            </span>
          )}
        </div>
        {pts && (
          <svg viewBox="0 0 100 32" className="w-24 h-8" preserveAspectRatio="none" aria-label="30-day trend">
            <path d={path} fill="none" stroke={BAR[h.level]} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
      </div>
      <div className="w-full bg-gray-100 rounded-full h-1.5 mb-3">
        <div className="h-1.5 rounded-full" style={{ width: `${h.score}%`, background: BAR[h.level] }} />
      </div>
      {negatives.length === 0 ? <p className="text-xs text-gray-500">Nothing worrying right now.</p> : (
        <ul className="space-y-1.5">
          {negatives.map((r, i) => (
            <li key={i} className="text-xs text-gray-600 flex items-start justify-between gap-2">
              <span><span className="text-gray-400">{AREA[r.area] ?? r.area} · </span>{r.text}</span>
              <span className="tabular-nums text-red-600 shrink-0">{r.impact}</span>
            </li>
          ))}
        </ul>
      )}
      {positives.map((r, i) => <p key={i} className="text-xs text-emerald-700 mt-1.5">{r.text}</p>)}
      <p className="text-[11px] text-gray-400 mt-3">{h.live ? 'Live estimate — the daily check (with message tone) runs each morning.' : `Updated ${h.scored_at}`}</p>
    </div>
  )
}
