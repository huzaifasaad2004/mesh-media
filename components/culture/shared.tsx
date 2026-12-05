'use client'

import { Award, Check, Clock, Flame, Gift, Heart, Sparkles, Timer, Trophy, Zap, type LucideIcon } from 'lucide-react'
import { cn, getInitials } from '@/lib/utils'

/** Shapes returned by /api/culture (see app/api/culture/route.ts). */
export type CultureStats = {
  user_id: string; name: string; first_name: string; avatar_url: string | null
  streak: number; streak_days_month: number; best_streak_month: number
  tasks_counted: number; tasks_on_time: number; on_time_rate: number | null
  content_decided: number; first_time: number; first_time_rate: number | null
  leads_contacted: number; leads_fast: number; fastest_lead_min: number | null
  hours: number; shoutouts_received: number; shoutouts_given: number; points: number
}
export type Shoutout = {
  id: string
  from: { id: string; name: string; avatar_url: string | null }
  to: { id: string; name: string; avatar_url: string | null }
  note: string; value_tag: string | null; value_label: string | null; created_at: string; can_remove: boolean
}
export type BadgeView = { key: string; label: string; description: string; icon: string; earned: boolean; awarded_at: string | null; detail: string | null }
export type Board = {
  key: string; label: string; hint: string; join: string
  top: { rank: number; user_id: string; name: string; avatar_url: string | null; display: string; mine: boolean }[]
  me: { rank: number; display: string } | null
}
export type Person = { id: string; name: string; avatar_url: string | null }
export type CultureData = {
  enabled: boolean
  settings: { enabled: boolean; leaderboard_enabled: boolean; peer_shoutouts: boolean; tv_show_revenue?: boolean }
  can: { admin: boolean; manage: boolean; give: boolean }
  month: string; this_month: string; me: string; opted_out: boolean
  stats: CultureStats | null
  boards?: Board[] | null
  badges: BadgeView[]
  shoutouts: Shoutout[]
  people: Person[]
  value_tags?: Record<string, string>
  new_badges?: BadgeView[]
  points?: Record<string, number>
}

export const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }

export async function send<T = any>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong')
  return json as T
}

const BADGE_ICONS: Record<string, LucideIcon> = { flame: Flame, timer: Timer, check: Check, sparkles: Sparkles, zap: Zap, clock: Clock, heart: Heart, gift: Gift, trophy: Trophy }
export const badgeIcon = (name: string) => BADGE_ICONS[name] ?? Award

export function Avatar({ name, url, size = 32, className }: { name: string; url?: string | null; size?: number; className?: string }) {
  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-brand-600 font-semibold text-paper-100', className)}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }}
      aria-hidden="true"
    >
      {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : getInitials(name)}
    </span>
  )
}

export const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 7) return `${d} ${d === 1 ? 'day' : 'days'} ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Dubai' })
}

export const monthLabel = (ym: string) =>
  new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export const shiftMonth = (ym: string, n: number) =>
  new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7)

export const fmtMinutes = (m: number | null) => {
  if (m === null) return '—'
  if (m < 1) return '< 1 min'
  if (m < 60) return `${Math.round(m)} min`
  const h = Math.floor(m / 60)
  return `${h} h${Math.round(m % 60) ? ` ${Math.round(m % 60)} m` : ''}`
}

/** One shout-out as a quiet editorial card. */
export function ShoutoutCard({ s, onRemove, compact }: { s: Shoutout; onRemove?: (s: Shoutout) => void; compact?: boolean }) {
  return (
    <div className={cn('relative rounded-xl border border-sand-300 bg-paper-50', compact ? 'p-3' : 'p-4')}>
      <div className="flex items-center gap-2.5">
        <div className="relative">
          <Avatar name={s.to.name} url={s.to.avatar_url} size={compact ? 32 : 40} />
          <span className="absolute -bottom-1 -right-1 rounded-full border-2 border-white" style={{ lineHeight: 0 }}>
            <Avatar name={s.from.name} url={s.from.avatar_url} size={compact ? 16 : 20} />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-ink">
            <span className="font-semibold">{s.from.name.split(' ')[0]}</span>
            <span className="text-taupe-500"> → </span>
            <span className="font-semibold">{s.to.name}</span>
          </p>
          <p className="text-[11px] text-taupe-500">
            {s.value_label ? <span className="font-medium uppercase tracking-widest text-brand-600">{s.value_label}</span> : null}
            {s.value_label ? ' · ' : ''}{ago(s.created_at)}
          </p>
        </div>
        {onRemove && s.can_remove ? (
          <button type="button" onClick={() => onRemove(s)} className="text-xs text-taupe-500 hover:text-red-600" aria-label="Remove shout-out">Remove</button>
        ) : null}
      </div>
      <p className={cn('mt-2 text-ink', compact ? 'line-clamp-2 text-sm' : 'text-lg leading-snug')} style={compact ? undefined : DISPLAY}>
        “{s.note}”
      </p>
    </div>
  )
}
