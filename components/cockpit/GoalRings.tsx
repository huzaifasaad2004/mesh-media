'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Target } from 'lucide-react'
import { cn } from '@/lib/utils'
import ProgressRing from './ProgressRing'
import { DISPLAY, PACE, goalValue, monthLabel } from './format'

export type Goal = {
  id: string; scope: 'company' | 'team' | 'person'; team_id: string | null; team_name: string | null; team_color: string | null
  user_id: string | null; user_name: string | null; metric: string; label: string; unit: 'AED' | 'h' | ''; month: string
  target: number; actual: number; progress: number; expected: number | null; pace: string; note: string | null; can_edit: boolean; mine: boolean
}

export type GoalsData = {
  month: string; today: string; me: string; my_team_id: string | null
  can: { manage: boolean; finance: boolean }
  metrics: { key: string; label: string; unit: string; scopes: string[] }[]
  teams: { id: string; name: string; color: string; members: { id: string; name: string; avatar_url: string | null }[] }[]
  people: { id: string; name: string; avatar_url: string | null; role: string }[]
  goals: Goal[]
}

export function useGoals(month?: string) {
  const [data, setData] = useState<GoalsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/cockpit/goals${month ? `?month=${month}` : ''}`, { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Could not load goals')
      setData(body)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load goals')
    } finally {
      setLoading(false)
    }
  }, [month])
  useEffect(() => { load() }, [load])
  return { data, error, loading, reload: load }
}

export const scopeLabel = (g: Goal) => (g.scope === 'company' ? 'Company' : g.scope === 'team' ? g.team_name ?? 'Team' : g.user_name ?? 'Personal')

export function ringColor(g: Goal) {
  if (g.pace === 'behind') return '#B23A2E'
  if (g.pace === 'done' || g.pace === 'ahead') return '#4F7A4A'
  return g.scope === 'team' && g.team_color ? g.team_color : g.scope === 'person' ? '#C79A5B' : '#6E1318'
}

/** One goal as a ring + numbers. */
export function GoalRing({ goal, size = 92, onClick }: { goal: Goal; size?: number; onClick?: () => void }) {
  const pace = PACE[goal.pace] ?? PACE.on_track
  const body = (
    <div className="flex flex-col items-center text-center">
      <ProgressRing progress={goal.progress} size={size} stroke={Math.round(size / 11)} color={ringColor(goal)} label={`${goal.label}: ${Math.round(goal.progress * 100)}%`}>
        <span className="text-2xl leading-none tabular-nums text-ink" style={DISPLAY}>{Math.min(999, Math.round(goal.progress * 100))}%</span>
      </ProgressRing>
      <p className="mt-2 text-[11px] font-semibold uppercase tracking-widest text-taupe-500">{scopeLabel(goal)}</p>
      <p className="text-sm font-medium text-ink">{goal.label}</p>
      <p className="text-xs tabular-nums text-taupe-600">{goalValue(goal.actual, goal.unit)} / {goalValue(goal.target, goal.unit)}</p>
      <span className={cn('badge mt-1 normal-case', pace.bg)}>{pace.label}</span>
    </div>
  )
  return onClick ? <button type="button" onClick={onClick} className="rounded-xl p-1 hover:bg-paper-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose">{body}</button> : body
}

/** Dashboard block: company + my team + my own goals. */
export default function GoalRings() {
  const { data, error, loading, reload } = useGoals()
  if (loading && !data) {
    return (
      <div className="card mb-8 p-5">
        <div className="h-4 w-40 animate-pulse rounded bg-paper-200" />
        <div className="mt-4 flex gap-6 overflow-hidden">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-[92px] w-[92px] shrink-0 animate-pulse rounded-full bg-paper-100" />)}
        </div>
      </div>
    )
  }
  if (error) {
    return (
      <div className="card mb-8 flex items-center justify-between gap-3 p-5 text-sm">
        <span className="text-taupe-600">Goals couldn’t load: {error}</span>
        <button className="btn-secondary btn-sm" onClick={reload}>Try again</button>
      </div>
    )
  }
  if (!data) return null
  const mine = data.goals.filter((g) => g.mine)
  return (
    <div className="card mb-8 p-5">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <div>
          <p className="section-title !mb-0">Goals · {monthLabel(data.month)}</p>
          <h3 className="text-xl text-ink" style={DISPLAY}>How the month is going</h3>
        </div>
        <Link href="/goals" className="text-xs font-medium text-brand-600 hover:underline">{mine.length ? 'All goals →' : 'Set goals →'}</Link>
      </div>
      {mine.length ? (
        <div className="-mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-1 sm:grid sm:grid-cols-3 sm:overflow-visible lg:grid-cols-6" style={{ scrollbarWidth: 'none' }}>
          {mine.slice(0, 12).map((g) => <div key={g.id} className="shrink-0 snap-start"><GoalRing goal={g} /></div>)}
        </div>
      ) : (
        <div className="flex items-center gap-4 rounded-xl bg-paper-50 p-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50"><Target className="h-5 w-5 text-brand-600" /></div>
          <p className="text-sm text-umber-700">
            {data.can.manage
              ? 'No goals for this month yet. Set targets for revenue, leads, videos, tasks or hours — the rings fill up as the month goes.'
              : 'No goals for this month yet. You can set your own personal targets on the Goals page.'}
          </p>
        </div>
      )}
    </div>
  )
}
