'use client'

import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'

/* Small shared pieces for the client portal (and the staff previews of it).
   Colours come from the brand tokens + CSS variables so dark mode works. */

export const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
export const HERO_BG = 'linear-gradient(135deg, #4E0E12 0%, #6E1318 55%, #3B1C14 100%)'

export function Eyebrow({ children, light }: { children: ReactNode; light?: boolean }) {
  return (
    <p className={`text-[11px] font-medium uppercase tracking-[0.18em] ${light ? 'text-white/70' : 'text-taupe-500'}`}>{children}</p>
  )
}

/** Circular progress ring with a centred label. */
export function ProgressRing({ value, size = 88, stroke = 7, color = 'var(--primary)', track, children }: {
  value: number; size?: number; stroke?: number; color?: string; track?: string; children?: ReactNode
}) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, value))
  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track ?? 'var(--border)'} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - v)} style={{ transition: 'stroke-dashoffset .6s ease' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  )
}

/** ‹ December 2026 › — never past the current month. */
export function MonthSwitcher({ month, onChange, label, max }: { month: string; onChange: (m: string) => void; label: string; max?: string }) {
  const shift = (d: number) => {
    const [y, m] = month.split('-').map(Number)
    const next = new Date(Date.UTC(y, m - 1 + d, 1))
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`
  }
  const limit = max ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7)
  const canNext = shift(1) <= limit
  return (
    <div className="inline-flex items-center gap-1 rounded-full border border-sand-300 bg-white px-1 py-1">
      <button type="button" onClick={() => onChange(shift(-1))} aria-label="Previous month"
        className="w-8 h-8 rounded-full flex items-center justify-center text-taupe-600 hover:bg-paper-100 hover:text-ink">
        <ChevronLeft className="w-4 h-4" />
      </button>
      <span className="text-sm font-medium text-ink min-w-[128px] text-center">{label}</span>
      <button type="button" onClick={() => canNext && onChange(shift(1))} disabled={!canNext} aria-label="Next month"
        className="w-8 h-8 rounded-full flex items-center justify-center text-taupe-600 hover:bg-paper-100 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent">
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  )
}

export function Shimmer({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-paper-100 ${className}`} />
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="card p-6 text-center">
      <p className="font-display text-xl text-ink" style={DISPLAY}>Couldn’t load this</p>
      <p className="text-sm text-taupe-500 mt-1">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn-secondary btn-sm mt-4 inline-flex">
          <RefreshCw className="w-3.5 h-3.5" /> Try again
        </button>
      )}
    </div>
  )
}

/** "+12% vs Nov" chip. `goodWhenUp` false for costs (cost per lead). */
export function Delta({ value, goodWhenUp = true, neutral = false }: { value: number | null | undefined; goodWhenUp?: boolean; neutral?: boolean }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const up = value > 0
  const flat = Math.abs(value) < 0.5
  const good = flat || neutral ? null : up === goodWhenUp
  return (
    <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
      style={{
        background: good === null ? 'var(--surface-cream)' : good ? 'var(--success-bg)' : 'var(--danger-bg)',
        color: good === null ? 'var(--text-muted)' : good ? 'var(--success)' : 'var(--danger)',
      }}>
      {flat ? '±0%' : `${up ? '+' : '−'}${Math.abs(value).toFixed(Math.abs(value) < 10 ? 1 : 0)}%`}
    </span>
  )
}

export const aed = (n: number | null | undefined, dp = 0) =>
  n === null || n === undefined ? '—' : `AED ${Number(n).toLocaleString('en-AE', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`
export const money = (n: number | null | undefined, currency = 'AED', dp = 0) =>
  n === null || n === undefined ? '—' : `${currency} ${Number(n).toLocaleString('en-AE', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`
export const compact = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 10_000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : Math.round(n).toLocaleString('en-AE')

export function dubaiDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-GB', { ...opts, timeZone: 'Asia/Dubai' })
}
export function dubaiDateTime(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })
}
