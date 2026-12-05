'use client'

import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Crown, EyeOff, Flame, Megaphone, Plus, Sparkles, Tv } from 'lucide-react'
import EmptyState from '@/components/ui/EmptyState'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/lib/utils'
import ShoutoutComposer from './ShoutoutComposer'
import {
  Avatar, DISPLAY, ShoutoutCard, ago, badgeIcon, fmtMinutes, monthLabel, send, shiftMonth,
  type Board, type CultureData, type Shoutout,
} from './shared'

type Tab = 'month' | 'leaderboard' | 'shoutouts' | 'settings' | 'tv'
const TABS: { key: Tab; label: string }[] = [
  { key: 'month', label: 'My month' },
  { key: 'leaderboard', label: 'Leaderboard' },
  { key: 'shoutouts', label: 'Shout-outs' },
  { key: 'settings', label: 'Settings' },
  { key: 'tv', label: 'Office TV' },
]

/**
 * Culture: streaks, badges, a friendly monthly leaderboard (top 3 + only
 * your own position — never anyone else's) and shout-outs. Owner/admin can
 * switch it all off; managers create the office TV links here too.
 */
export default function CultureView({ initialTab }: { initialTab?: string }) {
  const toast = useToast()
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.key === initialTab) ? (initialTab as Tab) : 'month')
  const [month, setMonth] = useState<string | undefined>(undefined)
  const [data, setData] = useState<CultureData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/culture${month ? `?month=${month}` : ''}`, { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Couldn’t load')
      setData(body)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load')
    } finally {
      setLoading(false)
    }
  }, [month])
  useEffect(() => { load() }, [load])

  const visibleTabs = TABS.filter((t) => (t.key === 'settings' ? true : t.key === 'tv' ? !!data?.can.manage : !!data?.enabled))
  const activeTab: Tab = data && !visibleTabs.some((t) => t.key === tab) ? (data.enabled ? 'month' : 'settings') : tab

  const switchTab = (t: Tab) => {
    setTab(t)
    const url = new URL(window.location.href)
    url.searchParams.set('tab', t)
    window.history.replaceState(null, '', url.toString())
  }

  const removeShoutout = async (s: Shoutout) => {
    if (!confirm('Remove this shout-out from everyone’s feed?')) return
    try {
      await send(`/api/culture/shoutouts/${s.id}`, 'DELETE')
      toast.success('Shout-out removed')
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t remove')
    }
  }

  return (
    <div>
      <div className="page-header flex-wrap gap-3">
        <div>
          <h1>Culture</h1>
          <p className="mt-0.5 text-sm text-taupe-600">Streaks, shout-outs and a little friendly momentum.</p>
        </div>
        {data?.can.give ? (
          <button type="button" className="btn-primary" onClick={() => setComposing(true)}>
            <Megaphone className="h-4 w-4" /> Give a shout-out
          </button>
        ) : null}
      </div>

      {data ? (
        <div className="mb-6 flex gap-1 overflow-x-auto border-b border-sand-300" role="tablist" style={{ scrollbarWidth: 'none' }}>
          {visibleTabs.map((t) => (
            <button key={t.key} role="tab" aria-selected={activeTab === t.key} type="button" onClick={() => switchTab(t.key)}
              className={cn('relative whitespace-nowrap px-3 py-2.5 text-sm transition-colors', activeTab === t.key ? 'font-medium text-ink' : 'text-taupe-500 hover:text-ink')}>
              {t.label}
              {activeTab === t.key && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-brand-600" />}
            </button>
          ))}
        </div>
      ) : null}

      {loading && !data ? (
        <div className="space-y-4">
          <div className="h-40 animate-pulse rounded-2xl bg-paper-100" />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-paper-100" />)}
          </div>
        </div>
      ) : error && !data ? (
        <div className="card flex items-center justify-between gap-3 p-5 text-sm">
          <span className="text-taupe-600">{error}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      ) : data ? (
        <>
          {!data.enabled && activeTab !== 'tv' ? (
            <div className="card mb-6">
              <EmptyState icon={Sparkles} title="Culture is switched off"
                helper={data.can.admin ? 'Streaks, badges, the leaderboard and shout-outs are hidden for everyone. Turn them back on below.' : 'The owner has paused streaks, badges, the leaderboard and shout-outs.'} />
            </div>
          ) : null}
          {activeTab === 'month' && data.enabled ? <MyMonth data={data} /> : null}
          {activeTab === 'leaderboard' && data.enabled ? (
            <Leaderboard data={data} month={data.month} onMonth={setMonth} onChanged={load} loading={loading} />
          ) : null}
          {activeTab === 'shoutouts' && data.enabled ? (
            <div>
              <p className="section-title">{monthLabel(data.month)}</p>
              {data.shoutouts.length ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {data.shoutouts.map((s) => <ShoutoutCard key={s.id} s={s} onRemove={removeShoutout} />)}
                </div>
              ) : (
                <div className="card">
                  <EmptyState icon={Megaphone} title="No shout-outs yet this month" helper="Thank someone for something specific — it lands on everyone’s home screen."
                    action={data.can.give ? <button className="btn-primary btn-sm" onClick={() => setComposing(true)}>Give a shout-out</button> : undefined} />
                </div>
              )}
            </div>
          ) : null}
          {activeTab === 'settings' ? <SettingsPanel data={data} onChanged={load} /> : null}
          {activeTab === 'tv' && data.can.manage ? <TvScreens canSeeRevenueToggle={data.can.admin} /> : null}
        </>
      ) : null}

      {composing && data ? (
        <ShoutoutComposer open={composing} onClose={() => setComposing(false)} people={data.people} tags={data.value_tags} onSent={load} />
      ) : null}
    </div>
  )
}

/* ───────────── My month ───────────── */

function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat-card">
      <p className="text-[11px] font-semibold uppercase tracking-widest text-taupe-500">{label}</p>
      <p className="text-3xl leading-tight tabular-nums text-ink" style={DISPLAY}>{value}</p>
      {sub ? <p className="text-xs text-taupe-600">{sub}</p> : null}
    </div>
  )
}

function MyMonth({ data }: { data: CultureData }) {
  const s = data.stats
  const momentum = data.boards?.find((b) => b.key === 'points')
  if (!s) return <div className="card"><EmptyState title="Nothing to show yet" helper="Your numbers appear as soon as you finish tasks, log time or get content approved." /></div>
  return (
    <div className="space-y-6">
      <div className="relative overflow-hidden rounded-2xl p-6 text-paper-100 sm:p-8" style={{ background: 'linear-gradient(135deg,#5A0F15 0%,#6E1318 55%,#3B1C14 100%)' }}>
        <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full" style={{ background: 'radial-gradient(circle, rgba(231,196,141,.22), transparent 70%)' }} />
        <div className="relative flex flex-wrap items-end justify-between gap-6">
          <div className="flex items-center gap-4">
            <Flame className="h-12 w-12 shrink-0" style={{ color: '#E7C48D' }} aria-hidden="true" />
            <div>
              <p className="text-7xl leading-none tabular-nums" style={DISPLAY}>{s.streak}</p>
              <p className="mt-1 text-xs uppercase tracking-[0.2em] text-paper-100/80">day on-time streak</p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-xs uppercase tracking-[0.2em] text-paper-100/70">{monthLabel(data.month)}</p>
            <p className="text-4xl tabular-nums" style={DISPLAY}>{s.points.toLocaleString('en-AE')} <span className="text-xl">pts</span></p>
            {momentum?.me ? <p className="text-sm text-paper-100/80">You’re #{momentum.me.rank} this month</p>
              : data.opted_out ? <p className="text-sm text-paper-100/70">Off the leaderboard (your choice)</p> : null}
          </div>
        </div>
        <p className="relative mt-5 text-sm text-paper-100/75">
          {s.streak > 0
            ? `${s.streak} working ${s.streak === 1 ? 'day' : 'days'} in a row with everything due done on time. Best this month: ${s.best_streak_month}.`
            : 'Finish everything due today on time to start a streak. Days off and quiet days never break it.'}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <StatTile label="On-time delivery" value={s.on_time_rate === null ? '—' : `${Math.round(s.on_time_rate)}%`} sub={s.tasks_counted ? `${s.tasks_on_time} of ${s.tasks_counted} tasks` : 'No tasks due yet'} />
        <StatTile label="First-time approved" value={s.first_time_rate === null ? '—' : `${Math.round(s.first_time_rate)}%`} sub={s.content_decided ? `${s.first_time} of ${s.content_decided} pieces` : 'No content decided yet'} />
        <StatTile label="Fastest lead reply" value={fmtMinutes(s.fastest_lead_min)} sub={s.leads_contacted ? `${s.leads_fast} of ${s.leads_contacted} within 15 min` : 'No new leads contacted'} />
        <StatTile label="Hours tracked" value={`${Math.round(s.hours)} h`} sub="Timers + Mesh Tracker" />
        <StatTile label="Shout-outs" value={String(s.shoutouts_received)} sub={`received · ${s.shoutouts_given} given`} />
        <StatTile label="Streak days" value={String(s.streak_days_month)} sub="this month, all on time" />
      </div>

      <div>
        <p className="section-title">Badges</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {data.badges.map((b) => {
            const Icon = badgeIcon(b.icon)
            return (
              <div key={b.key} className={cn('card flex flex-col items-center p-4 text-center', !b.earned && 'opacity-60')}>
                <span className={cn('flex h-14 w-14 items-center justify-center rounded-full', b.earned ? 'text-paper-100' : 'border border-dashed border-sand-400 text-taupe-500')}
                  style={b.earned ? { background: 'linear-gradient(135deg,#6E1318,#3B1C14)', boxShadow: '0 0 0 3px #E7C48D55' } : undefined}>
                  <Icon className="h-6 w-6" aria-hidden="true" />
                </span>
                <p className="mt-2 text-sm font-semibold text-ink">{b.label}</p>
                <p className="mt-0.5 text-xs text-taupe-600">{b.description}</p>
                {b.earned && b.awarded_at ? <p className="mt-1 text-[11px] text-brand-600">{b.detail ?? `Earned ${ago(b.awarded_at)}`}</p> : null}
              </div>
            )
          })}
        </div>
      </div>

      {data.points ? (
        <p className="text-xs text-taupe-500">
          Points: {data.points.on_time_task} per task on time · {data.points.first_time_content} per piece approved first time · {data.points.streak_day} per streak day ·
          {' '}{data.points.hour} per hour tracked (up to {data.points.hour_cap}) · {data.points.fast_lead} per lead answered within 15 min · {data.points.shoutout} per shout-out received.
          {' '}Private to-dos never count.
        </p>
      ) : null}
    </div>
  )
}

/* ───────────── Leaderboard ───────────── */

function Podium({ board }: { board: Board }) {
  const order = [board.top[1], board.top[0], board.top[2]]
  const heights = ['h-20', 'h-28', 'h-14']
  return (
    <div className="grid grid-cols-3 items-end gap-2 sm:gap-4">
      {order.map((e, i) => (
        <div key={e?.user_id ?? i} className="flex flex-col items-center text-center">
          {e ? (
            <>
              {e.rank === 1 ? <Crown className="mb-1 h-5 w-5" style={{ color: '#C79A5B' }} aria-hidden="true" /> : null}
              <Avatar name={e.name} url={e.avatar_url} size={i === 1 ? 64 : 52} className={e.mine ? 'ring-2 ring-offset-2 ring-brand-600' : ''} />
              <p className="mt-2 max-w-full truncate text-sm font-semibold text-ink">{e.name.split(' ')[0]}{e.mine ? ' (you)' : ''}</p>
              <p className="text-xs tabular-nums text-taupe-600">{e.display}</p>
            </>
          ) : <div className="h-16" />}
          <div className={cn('mt-2 flex w-full items-start justify-center rounded-t-lg pt-2', heights[i], i === 1 ? 'bg-brand-600 text-paper-100' : 'bg-paper-200 text-umber-700')}>
            <span className="text-2xl" style={DISPLAY}>{e ? e.rank : ''}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function Leaderboard({ data, month, onMonth, onChanged, loading }: { data: CultureData; month: string; onMonth: (m: string) => void; onChanged: () => void; loading: boolean }) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const toggleOptOut = async () => {
    setSaving(true)
    try {
      await send('/api/culture/prefs', 'PUT', { leaderboard_opt_out: !data.opted_out })
      toast.success(data.opted_out ? 'You’re back on the leaderboard' : 'You’re off the leaderboard')
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save')
    } finally {
      setSaving(false)
    }
  }
  const momentum = data.boards?.find((b) => b.key === 'points')
  const others = data.boards?.filter((b) => b.key !== 'points') ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button className="btn-ghost btn-sm" onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></button>
          <span className="min-w-[10rem] text-center text-xl text-ink" style={DISPLAY}>{monthLabel(month)}</span>
          <button className="btn-ghost btn-sm" onClick={() => onMonth(shiftMonth(month, 1))} disabled={month >= data.this_month} aria-label="Next month"><ChevronRight className="h-4 w-4" /></button>
          {loading ? <span className="text-xs text-taupe-500">Loading…</span> : null}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-umber-700">
          <input type="checkbox" className="h-4 w-4 accent-[#6E1318]" checked={!data.opted_out} onChange={toggleOptOut} disabled={saving} />
          Show me on the leaderboard
        </label>
      </div>

      {!data.boards ? (
        <div className="card"><EmptyState icon={EyeOff} title="The leaderboard is paused" helper="The owner has switched the leaderboard off. Your own numbers are still on “My month”." /></div>
      ) : (
        <>
          {momentum ? (
            <div className="card p-5 sm:p-6">
              <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="section-title !mb-0">{momentum.label}</p>
                  <h3 className="text-2xl text-ink" style={DISPLAY}>Stars of {monthLabel(month).split(' ')[0]}</h3>
                </div>
                <MyPosition board={momentum} optedOut={data.opted_out} />
              </div>
              {momentum.top.length ? <Podium board={momentum} /> : <p className="text-sm text-taupe-600">No one on the board yet this month.</p>}
              <p className="mt-4 text-xs text-taupe-500">{momentum.hint}</p>
            </div>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {others.map((b) => (
              <div key={b.key} className="card p-5">
                <p className="text-sm font-semibold text-ink">{b.label}</p>
                <p className="mb-3 text-xs text-taupe-500">{b.hint}</p>
                {b.top.length ? (
                  <ol className="space-y-2">
                    {b.top.map((e) => (
                      <li key={e.user_id} className={cn('flex items-center gap-3 rounded-lg px-2 py-1.5', e.mine && 'bg-brand-50')}>
                        <span className="w-5 text-center text-lg tabular-nums text-taupe-600" style={DISPLAY}>{e.rank}</span>
                        <Avatar name={e.name} url={e.avatar_url} size={28} />
                        <span className="flex-1 truncate text-sm text-ink">{e.name}{e.mine ? ' (you)' : ''}</span>
                        <span className="text-sm font-medium tabular-nums text-ink">{e.display}</span>
                      </li>
                    ))}
                  </ol>
                ) : <p className="text-sm text-taupe-600">No one yet — {b.join.charAt(0).toLowerCase() + b.join.slice(1)}</p>}
                <div className="mt-3 border-t border-paper-200 pt-3"><MyPosition board={b} optedOut={data.opted_out} /></div>
              </div>
            ))}
          </div>
          <p className="text-xs text-taupe-500">Only the top 3 and your own position are ever shown — no one can see anyone else’s rank. Private to-dos never count.</p>
        </>
      )}
    </div>
  )
}

function MyPosition({ board, optedOut }: { board: Board; optedOut: boolean }) {
  if (optedOut) return <p className="text-xs text-taupe-500">You’re off the leaderboard.</p>
  if (!board.me) return <p className="text-xs text-taupe-500">{board.join}</p>
  return (
    <p className="text-sm text-umber-700">
      You: <span className="font-semibold text-ink">#{board.me.rank}</span> · <span className="tabular-nums">{board.me.display}</span>
    </p>
  )
}

/* ───────────── Settings ───────────── */

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cn('flex items-start justify-between gap-4 py-3', disabled ? 'opacity-60' : 'cursor-pointer')}>
      <span>
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="block text-xs text-taupe-600">{hint}</span>
      </span>
      <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[#6E1318]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

function SettingsPanel({ data, onChanged }: { data: CultureData; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const set = async (patch: Record<string, boolean>) => {
    setBusy(true)
    try {
      await send('/api/culture/settings', 'PUT', patch)
      toast.success('Saved')
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save')
    } finally {
      setBusy(false)
    }
  }
  const optOut = async (v: boolean) => {
    try {
      await send('/api/culture/prefs', 'PUT', { leaderboard_opt_out: !v })
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save')
    }
  }
  const s = data.settings
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card p-5">
        <p className="section-title">For you</p>
        <div className="divide-y divide-paper-200">
          <Toggle label="Show me on the leaderboard" hint="Off = your name never appears on any board. You still see your own numbers and badges."
            checked={!data.opted_out} onChange={optOut} disabled={!data.enabled} />
        </div>
      </div>
      {data.can.admin ? (
        <div className="card p-5">
          <p className="section-title">For the whole agency (owner &amp; admins)</p>
          <div className="divide-y divide-paper-200">
            <Toggle label="Culture features" hint="Streaks, badges, the leaderboard and shout-outs. Off hides all of it for everyone, including the TV."
              checked={s.enabled} onChange={(v) => set({ enabled: v })} disabled={busy} />
            <Toggle label="Monthly leaderboard" hint="Top 3 + each person’s own position. Off keeps streaks, badges and shout-outs."
              checked={s.leaderboard_enabled} onChange={(v) => set({ leaderboard_enabled: v })} disabled={busy || !s.enabled} />
            <Toggle label="Peer shout-outs" hint="Off = only the owner, admins and managers can give shout-outs."
              checked={s.peer_shoutouts} onChange={(v) => set({ peer_shoutouts: v })} disabled={busy || !s.enabled} />
            <Toggle label="Show revenue on the office TV" hint="Off by default — the TV never shows money unless this is on."
              checked={!!s.tv_show_revenue} onChange={(v) => set({ tv_show_revenue: v })} disabled={busy} />
          </div>
        </div>
      ) : null}
    </div>
  )
}

/* ───────────── Office TV links ───────────── */

type Screen = { id: string; name: string; hint: string | null; created_at: string; last_seen_at: string | null; revoked_at: string | null; created_by: string | null }

function TvScreens({ canSeeRevenueToggle }: { canSeeRevenueToggle: boolean }) {
  const toast = useToast()
  const [screens, setScreens] = useState<Screen[] | null>(null)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('Studio TV')
  const [created, setCreated] = useState<{ name: string; url: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try { setScreens(await send<Screen[]>('/api/culture/tv-screens', 'GET')) } catch (e) { toast.error(e instanceof Error ? e.message : 'Couldn’t load'); setScreens([]) }
  }, [toast])
  useEffect(() => { load() }, [load])

  const create = async () => {
    setBusy(true)
    try {
      const r = await send<{ name: string; url: string }>('/api/culture/tv-screens', 'POST', { name })
      setCreated({ name: r.name, url: r.url })
      setNaming(false)
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t create')
    } finally {
      setBusy(false)
    }
  }
  const revoke = async (s: Screen) => {
    if (!confirm(`Turn off “${s.name}”? That TV goes dark within a minute.`)) return
    try {
      await send(`/api/culture/tv-screens/${s.id}`, 'DELETE')
      toast.success('TV link turned off')
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t turn off')
    }
  }
  const copy = async (url: string) => {
    try { await navigator.clipboard.writeText(url); toast.success('Link copied') } catch { toast.error('Copy failed — select the link and copy it') }
  }

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-4 p-5">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-brand-50"><Tv className="h-6 w-6 text-brand-600" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">Office TV dashboard</p>
          <p className="text-xs text-taupe-600">
            A full-screen board for the office screen: new leads, today’s deliveries and approvals, goal rings, who’s working, shout-outs and what’s coming up.
            It needs no staff login — open the secret link on the TV’s browser. No phone numbers, emails or private tasks are ever shown;
            revenue only if {canSeeRevenueToggle ? 'you switch it on in Settings' : 'the owner switches it on'}.
          </p>
        </div>
        <button className="btn-primary" onClick={() => setNaming(true)}><Plus className="h-4 w-4" /> New TV link</button>
      </div>

      <div className="card divide-y divide-paper-200">
        {screens === null ? (
          <div className="p-5"><div className="h-10 animate-pulse rounded bg-paper-100" /></div>
        ) : screens.length ? screens.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{s.name} <span className="text-xs font-normal text-taupe-500">…{s.hint}</span></p>
              <p className="text-xs text-taupe-500">
                Created {ago(s.created_at)}{s.created_by ? ` by ${s.created_by}` : ''} · {s.revoked_at ? `turned off ${ago(s.revoked_at)}` : s.last_seen_at ? `last on screen ${ago(s.last_seen_at)}` : 'not opened yet'}
              </p>
            </div>
            {s.revoked_at ? <span className="badge bg-gray-100 text-gray-600">Off</span> : (
              <button className="btn-secondary btn-sm" onClick={() => revoke(s)}>Turn off</button>
            )}
          </div>
        )) : <EmptyState icon={Tv} title="No TV links yet" helper="Create one, then open it on the office TV’s browser (full screen)." />}
      </div>

      <Modal isOpen={naming} onClose={() => setNaming(false)} title="New TV link" size="md">
        <label className="label" htmlFor="tv-name">Screen name</label>
        <input id="tv-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn-secondary" onClick={() => setNaming(false)}>Cancel</button>
          <button className="btn-primary" onClick={create} disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create link'}</button>
        </div>
      </Modal>

      <Modal isOpen={!!created} onClose={() => setCreated(null)} title={created ? `${created.name} is ready` : ''} size="md">
        {created ? (
          <div className="space-y-3">
            <p className="text-sm text-umber-700">Open this link on the TV’s browser and make it full screen. <strong>It’s shown only once</strong> — copy it now. Anyone with the link can see the board, so keep it on the TV.</p>
            <div className="break-all rounded-lg border border-sand-300 bg-paper-50 p-3 font-mono text-xs text-ink">{created.url}</div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => window.open(created.url, '_blank', 'noopener')}>Preview</button>
              <button className="btn-primary" onClick={() => copy(created.url)}><Copy className="h-4 w-4" /> Copy link</button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  )
}
