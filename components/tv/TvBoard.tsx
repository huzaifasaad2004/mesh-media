'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

/**
 * Office TV — a full-screen, no-touch board for the big screen (designed at
 * 1920×1080, scales to any size). Panels rotate every 20 s; data refreshes
 * every minute. The secret key from the link is kept in this browser's
 * storage and removed from the address bar; /api/tv checks it every call.
 */

type Goal = { id: string; scope: string; label: string; team_name: string | null; team_color: string | null; unit: string; actual: number; target: number; progress: number; pace: string }
type Payload = {
  screen: string
  generated_at: string
  today: string
  culture_enabled: boolean
  show_revenue: boolean
  prayer: { hijri: string | null; times: Record<string, string> } | null
  leads: { today: number; week: number; latest: { source: string; campaign: string | null; at: string; owner: string | null; response_min: number | null } | null }
  deliveries: { done_today: number; by_type: { label: string; count: number }[]; clients: string[]; approvals: { id: string; title: string; client: string | null; platform: string | null; thumb: string | null }[] }
  goals: Goal[]
  working: { name: string; avatar_url: string | null; since: string | null }[]
  shoutouts: { from: string; to: string; to_avatar: string | null; note: string; tag: string | null; at: string }[]
  stars: { rank: number; name: string; avatar_url: string | null; display: string }[]
  agenda: { kind: 'meeting' | 'shoot'; title: string; client: string | null; at: string | null; day: string | null }[]
  revenue: { collected_month: number } | null
}

type PanelKey = 'today' | 'goals' | 'team' | 'agenda' | 'stars'
const ROTATE_MS = 20_000
const REFRESH_MS = 60_000
const KEY_STORE = 'mm-tv-key'

const C = {
  bg: '#0E0B09', panel: 'rgba(243,238,230,0.04)', line: 'rgba(243,238,230,0.10)',
  text: '#F3EEE6', muted: 'rgba(243,238,230,0.62)', faint: 'rgba(243,238,230,0.38)',
  maroon: '#6E1318', maroonHi: '#B3343D', brass: '#C79A5B', gold: '#E7C48D', green: '#79C188', red: '#F0857A',
}
const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }

const dubaiTime = (d: Date | string, opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }) =>
  new Date(d).toLocaleTimeString('en-GB', { ...opts, timeZone: 'Asia/Dubai' })
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`
}
const compact = (n: number, unit: string) => {
  if (unit === 'AED') return `AED ${n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : Math.round(n).toLocaleString('en-AE')}`
  if (unit === 'h') return `${Math.round(n)} h`
  return Math.round(n).toLocaleString('en-AE')
}
const initials = (name: string) => name.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase()

function Face({ name, url, size }: { name: string; url: string | null; size: string }) {
  return (
    <span className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold"
      style={{ width: size, height: size, background: C.maroon, color: C.text, fontSize: `calc(${size} * 0.36)`, boxShadow: `0 0 0 0.15rem ${C.bg}, 0 0 0 0.3rem ${C.brass}55` }}>
      {url ? <img src={url} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : initials(name)}
    </span>
  )
}

function Ring({ progress, color, size = 13 }: { progress: number; color: string; size?: number }) {
  const r = 42
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(1, progress || 0))
  return (
    <svg viewBox="0 0 100 100" style={{ width: `${size}rem`, height: `${size}rem` }} className="-rotate-90">
      <circle cx="50" cy="50" r={r} fill="none" stroke={C.line} strokeWidth="7" />
      <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - p)} style={{ transition: 'stroke-dashoffset 1.6s cubic-bezier(.2,.8,.2,1)' }} />
    </svg>
  )
}

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <p className="text-[1.05rem] font-medium uppercase tracking-[0.28em]" style={{ color: C.brass }}>{children}</p>
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-[1.6rem] p-[2rem] ${className}`} style={{ background: C.panel, border: `1px solid ${C.line}` }}>{children}</div>
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="text-[1.6rem]" style={{ color: C.faint, ...DISPLAY }}>{children}</p>
}

/* ───────────── Panels ───────────── */

function TodayPanel({ d }: { d: Payload }) {
  const l = d.leads.latest
  return (
    <div className="grid h-full grid-cols-3 gap-[2rem]">
      <Card className="flex flex-col">
        <Eyebrow>New leads today</Eyebrow>
        <p className="mt-[1rem] text-[11rem] leading-[0.9] tabular-nums" style={DISPLAY}>{d.leads.today}</p>
        <p className="text-[1.5rem]" style={{ color: C.muted }}>{d.leads.week} in the last 7 days</p>
        <div className="mt-auto rounded-[1.2rem] p-[1.4rem]" style={{ background: 'rgba(110,19,24,0.35)' }}>
          {l ? (
            <>
              <p className="text-[1rem] uppercase tracking-[0.24em]" style={{ color: C.gold }}>Latest lead · {ago(l.at)}</p>
              <p className="mt-[0.4rem] text-[2.2rem] leading-tight" style={DISPLAY}>{l.source}{l.campaign ? ` · ${l.campaign}` : ''}</p>
              <p className="mt-[0.3rem] text-[1.35rem]" style={{ color: C.muted }}>
                {l.response_min !== null ? `Answered in ${l.response_min < 1 ? 'under a minute' : `${l.response_min} min`}` : 'Waiting for a reply'}
                {l.owner ? ` · ${l.owner}` : ''}
              </p>
            </>
          ) : <Quiet>No leads yet — the day is young.</Quiet>}
        </div>
      </Card>

      <Card className="flex flex-col">
        <Eyebrow>Delivered today</Eyebrow>
        <p className="mt-[1rem] text-[11rem] leading-[0.9] tabular-nums" style={DISPLAY}>{d.deliveries.done_today}</p>
        <p className="text-[1.5rem]" style={{ color: C.muted }}>{d.deliveries.done_today === 1 ? 'piece of work finished' : 'pieces of work finished'}</p>
        <div className="mt-[1.6rem] flex flex-wrap gap-[0.7rem]">
          {d.deliveries.by_type.map((t) => (
            <span key={t.label} className="rounded-full px-[1.1rem] py-[0.45rem] text-[1.25rem]" style={{ border: `1px solid ${C.brass}66`, color: C.gold }}>
              {t.count} × {t.label}
            </span>
          ))}
        </div>
        {d.deliveries.clients.length ? (
          <p className="mt-auto text-[1.35rem] leading-snug" style={{ color: C.muted }}>For {d.deliveries.clients.join(' · ')}</p>
        ) : null}
      </Card>

      <Card className="flex flex-col">
        <Eyebrow>Client approvals today</Eyebrow>
        {d.deliveries.approvals.length ? (
          <div className="mt-[1.2rem] grid flex-1 grid-cols-2 gap-[1rem]">
            {d.deliveries.approvals.slice(0, 4).map((a) => (
              <div key={a.id} className="relative overflow-hidden rounded-[1rem]" style={{ background: 'rgba(243,238,230,0.06)', minHeight: '12rem' }}>
                {a.thumb ? <img src={a.thumb} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} /> : null}
                <div className="absolute inset-0" style={{ background: 'linear-gradient(to top, rgba(14,11,9,.92), rgba(14,11,9,.15) 65%)' }} />
                <div className="absolute inset-x-0 bottom-0 p-[0.9rem]">
                  <p className="truncate text-[1rem] uppercase tracking-[0.18em]" style={{ color: C.gold }}>{a.client ?? 'Client'}</p>
                  <p className="line-clamp-2 text-[1.35rem] leading-tight">{a.title}</p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 items-center"><Quiet>Approvals will appear here as clients sign off.</Quiet></div>
        )}
      </Card>
    </div>
  )
}

function GoalsPanel({ d }: { d: Payload }) {
  const color = (g: Goal) => (g.pace === 'behind' ? C.red : g.pace === 'done' || g.pace === 'ahead' ? C.green : g.scope === 'team' && g.team_color ? g.team_color : C.gold)
  const goals = d.goals.slice(0, 8)
  return (
    <div className="flex h-full flex-col">
      {d.revenue ? (
        <div className="mb-[1.6rem] flex items-baseline gap-[1.2rem]">
          <Eyebrow>Collected this month</Eyebrow>
          <span className="text-[3.6rem] tabular-nums" style={DISPLAY}>{compact(d.revenue.collected_month, 'AED')}</span>
        </div>
      ) : null}
      {goals.length ? (
        <div className="grid flex-1 content-center gap-[2rem]" style={{ gridTemplateColumns: `repeat(${Math.min(4, goals.length)}, minmax(0, 1fr))` }}>
          {goals.map((g) => (
            <div key={g.id} className="flex flex-col items-center text-center">
              <div className="relative">
                <Ring progress={g.progress} color={color(g)} size={goals.length > 4 ? 11 : 15} />
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className={`${goals.length > 4 ? 'text-[3.4rem]' : 'text-[4.6rem]'} leading-none tabular-nums`} style={DISPLAY}>{Math.min(999, Math.round(g.progress * 100))}%</span>
                </div>
              </div>
              <p className="mt-[1rem] text-[1rem] uppercase tracking-[0.24em]" style={{ color: g.scope === 'team' && g.team_color ? g.team_color : C.brass }}>{g.scope === 'company' ? 'Company' : g.team_name ?? 'Team'}</p>
              <p className="text-[1.7rem]">{g.label}</p>
              <p className="text-[1.3rem] tabular-nums" style={{ color: C.muted }}>{compact(g.actual, g.unit)} of {compact(g.target, g.unit)}</p>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center"><Quiet>No goals set for this month yet.</Quiet></div>
      )}
    </div>
  )
}

function TeamPanel({ d }: { d: Payload }) {
  return (
    <div className="grid h-full gap-[2rem]" style={{ gridTemplateColumns: d.culture_enabled ? '1fr 1.25fr' : '1fr' }}>
      <Card className="flex flex-col">
        <Eyebrow>Working right now</Eyebrow>
        <p className="mt-[0.6rem] text-[5rem] leading-none tabular-nums" style={DISPLAY}>{d.working.length}</p>
        {d.working.length ? (
          <div className="mt-[1.6rem] grid grid-cols-3 gap-x-[1rem] gap-y-[1.4rem]">
            {d.working.slice(0, 12).map((w) => (
              <div key={w.name + (w.since ?? '')} className="flex flex-col items-center text-center">
                <Face name={w.name} url={w.avatar_url} size="4.6rem" />
                <p className="mt-[0.5rem] text-[1.3rem]">{w.name}</p>
                {w.since ? <p className="text-[1rem]" style={{ color: C.faint }}>since {dubaiTime(w.since)}</p> : null}
              </div>
            ))}
          </div>
        ) : <div className="mt-[1rem]"><Quiet>Timers and Mesh Tracker show up here.</Quiet></div>}
      </Card>
      {d.culture_enabled ? (
        <Card className="flex flex-col">
          <Eyebrow>Shout-outs</Eyebrow>
          {d.shoutouts.length ? (
            <div className="mt-[1.2rem] flex flex-col gap-[1.2rem]">
              {d.shoutouts.slice(0, 3).map((s, i) => (
                <div key={i} className="flex gap-[1.2rem] rounded-[1.2rem] p-[1.2rem]" style={{ background: i === 0 ? 'rgba(110,19,24,0.35)' : 'transparent', border: i === 0 ? 'none' : `1px solid ${C.line}` }}>
                  <Face name={s.to} url={s.to_avatar} size={i === 0 ? '5rem' : '3.6rem'} />
                  <div className="min-w-0">
                    <p className="text-[1.05rem] uppercase tracking-[0.2em]" style={{ color: C.gold }}>{s.from} → {s.to}{s.tag ? ` · ${s.tag}` : ''}</p>
                    <p className={`${i === 0 ? 'text-[2.3rem]' : 'text-[1.6rem]'} line-clamp-3 leading-snug`} style={DISPLAY}>“{s.note}”</p>
                  </div>
                </div>
              ))}
            </div>
          ) : <div className="flex flex-1 items-center"><Quiet>Thank someone today — it shows up here.</Quiet></div>}
        </Card>
      ) : null}
    </div>
  )
}

function AgendaPanel({ d }: { d: Payload }) {
  const label = (a: Payload['agenda'][number]) => {
    const day = a.at ? new Date(a.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }) : a.day!
    const rel = day === d.today ? 'Today' : new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    return { rel, time: a.at ? dubaiTime(a.at) : 'All day' }
  }
  return (
    <Card className="h-full">
      <Eyebrow>Shoots & client meetings</Eyebrow>
      {d.agenda.length ? (
        <div className="mt-[1.2rem] divide-y" style={{ borderColor: C.line }}>
          {d.agenda.slice(0, 6).map((a, i) => {
            const t = label(a)
            return (
              <div key={i} className="flex items-center gap-[2rem] py-[1.1rem]" style={{ borderColor: C.line }}>
                <div className="w-[12rem] shrink-0">
                  <p className="text-[1.1rem] uppercase tracking-[0.2em]" style={{ color: t.rel === 'Today' ? C.gold : C.muted }}>{t.rel}</p>
                  <p className="text-[2.4rem] leading-none tabular-nums" style={DISPLAY}>{t.time}</p>
                </div>
                <span className="h-[3.2rem] w-[0.25rem] rounded-full" style={{ background: a.kind === 'shoot' ? C.gold : C.maroonHi }} />
                <div className="min-w-0">
                  <p className="truncate text-[2rem]" style={DISPLAY}>{a.title}</p>
                  <p className="text-[1.3rem]" style={{ color: C.muted }}>{a.kind === 'shoot' ? 'Shoot' : 'Meeting'}{a.client ? ` · ${a.client}` : ''}</p>
                </div>
              </div>
            )
          })}
        </div>
      ) : <div className="mt-[1rem]"><Quiet>Nothing booked for the next few days.</Quiet></div>}
    </Card>
  )
}

function StarsPanel({ d }: { d: Payload }) {
  const order = [d.stars[1], d.stars[0], d.stars[2]]
  const month = new Date(`${d.today}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })
  return (
    <div className="flex h-full flex-col items-center justify-center">
      <Eyebrow>Stars of {month}</Eyebrow>
      <div className="mt-[2.4rem] grid w-full max-w-[90rem] grid-cols-3 items-end gap-[2.4rem]">
        {order.map((s, i) => (
          <div key={i} className="flex flex-col items-center text-center">
            {s ? (
              <>
                <Face name={s.name} url={s.avatar_url} size={i === 1 ? '11rem' : '8.5rem'} />
                <p className={`mt-[1.2rem] ${i === 1 ? 'text-[3.4rem]' : 'text-[2.6rem]'}`} style={DISPLAY}>{s.name.split(' ')[0]}</p>
                <p className="text-[1.4rem] tabular-nums" style={{ color: C.muted }}>{s.display}</p>
              </>
            ) : null}
            <div className="mt-[1.2rem] flex w-full items-start justify-center rounded-t-[1rem] pt-[0.8rem]"
              style={{ height: ['9rem', '13rem', '6rem'][i], background: i === 1 ? `linear-gradient(180deg, ${C.maroon}, #3B1C14)` : 'rgba(243,238,230,0.07)' }}>
              <span className="text-[3.6rem] leading-none" style={{ ...DISPLAY, color: i === 1 ? C.gold : C.muted }}>{s ? s.rank : ''}</span>
            </div>
          </div>
        ))}
      </div>
      <p className="mt-[1.6rem] text-[1.2rem]" style={{ color: C.faint }}>On-time work, first-time approvals, streaks, fast replies and shout-outs.</p>
    </div>
  )
}

const PANELS: Record<PanelKey, { title: string; render: (d: Payload) => React.ReactNode; show: (d: Payload) => boolean }> = {
  today: { title: 'Today', render: (d) => <TodayPanel d={d} />, show: () => true },
  goals: { title: 'Goals this month', render: (d) => <GoalsPanel d={d} />, show: (d) => d.goals.length > 0 || !!d.revenue },
  team: { title: 'The team', render: (d) => <TeamPanel d={d} />, show: (d) => d.working.length > 0 || (d.culture_enabled && d.shoutouts.length > 0) },
  agenda: { title: 'Coming up', render: (d) => <AgendaPanel d={d} />, show: (d) => d.agenda.length > 0 },
  stars: { title: 'Stars of the month', render: (d) => <StarsPanel d={d} />, show: (d) => d.culture_enabled && d.stars.length > 0 },
}

/* ───────────── Board ───────────── */

export default function TvBoard() {
  const [key, setKey] = useState<string | null | undefined>(undefined)
  const [data, setData] = useState<Payload | null>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'revoked' | 'offline'>('loading')
  const [idx, setIdx] = useState(0)
  const [now, setNow] = useState(() => new Date())

  // Take the key from the link once, keep it, and hide it from the address bar.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('key')
    if (fromUrl) {
      try { localStorage.setItem(KEY_STORE, fromUrl) } catch { /* private mode — keep it in memory */ }
      window.history.replaceState(null, '', '/tv')
      setKey(fromUrl)
    } else {
      let stored: string | null = null
      try { stored = localStorage.getItem(KEY_STORE) } catch { /* ignore */ }
      setKey(stored)
    }
  }, [])

  const load = useCallback(async () => {
    if (!key) return
    try {
      const res = await fetch('/api/tv', { headers: { 'x-tv-key': key }, cache: 'no-store' })
      if (res.status === 401) {
        setState('revoked')
        try { localStorage.removeItem(KEY_STORE) } catch { /* ignore */ }
        return
      }
      if (!res.ok) throw new Error('bad')
      setData(await res.json())
      setState('ok')
    } catch {
      setState((s) => (s === 'ok' ? 'ok' : 'offline')) // keep showing the last good data
    }
  }, [key])

  useEffect(() => {
    if (!key) return
    load()
    const t = setInterval(load, REFRESH_MS)
    return () => clearInterval(t)
  }, [key, load])

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    // Pick up new releases: a quiet full reload every 6 hours.
    const r = setTimeout(() => window.location.reload(), 6 * 3600_000)
    // Keep the screen awake where the browser allows it.
    let lock: { release: () => Promise<void> } | null = null
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }
    nav.wakeLock?.request('screen').then((l) => { lock = l }).catch(() => {})
    return () => { clearInterval(t); clearTimeout(r); lock?.release().catch(() => {}) }
  }, [])

  const panels = useMemo(() => (data ? (Object.keys(PANELS) as PanelKey[]).filter((k) => PANELS[k].show(data)) : []), [data])
  useEffect(() => {
    if (panels.length < 2) return
    const t = setInterval(() => setIdx((i) => (i + 1) % panels.length), ROTATE_MS)
    return () => clearInterval(t)
  }, [panels.length])
  const current = panels[idx % Math.max(1, panels.length)] ?? 'today'

  const nextPrayer = useMemo(() => {
    const times = data?.prayer?.times
    if (!times) return null
    const hm = dubaiTime(now, { hour: '2-digit', minute: '2-digit', hour12: false })
    const upcoming = Object.entries(times).find(([, t]) => t > hm)
    return upcoming ? `${upcoming[0]} ${upcoming[1]}` : times.Fajr ? `Fajr ${times.Fajr}` : null
  }, [data?.prayer?.times, now])

  const dateLine = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Dubai' })

  return (
    <div className="fixed inset-0 overflow-hidden" style={{ background: C.bg, color: C.text, fontFamily: 'var(--font-inter), system-ui, sans-serif' }}>
      {/* Scale everything (rem) to the screen: 16px at 1920×1080. */}
      <style>{`html{font-size:min(calc(100vw / 120), calc(100vh / 67.5))}body{background:${C.bg}}
        @keyframes tvIn{from{opacity:0;transform:translateY(1.2rem)}to{opacity:1;transform:none}}
        @keyframes tvBar{from{transform:scaleX(0)}to{transform:scaleX(1)}}
        @media (prefers-reduced-motion: reduce){.tv-in{animation:none!important}}`}</style>
      <div className="pointer-events-none absolute -left-[20rem] -top-[20rem] h-[60rem] w-[60rem] rounded-full" style={{ background: 'radial-gradient(circle, rgba(110,19,24,.45), transparent 65%)' }} />
      <div className="pointer-events-none absolute -bottom-[25rem] -right-[15rem] h-[60rem] w-[60rem] rounded-full" style={{ background: 'radial-gradient(circle, rgba(199,154,91,.12), transparent 65%)' }} />

      <div className="relative flex h-full flex-col px-[4rem] pb-[2.4rem] pt-[2.6rem]">
        {/* Header */}
        <header className="flex items-start justify-between">
          <div className="flex items-center gap-[1.2rem]">
            <img src="/brand/mm_mark_cream.png" alt="" className="h-[3.6rem] w-auto" />
            <div>
              <p className="text-[1.15rem] font-medium uppercase tracking-[0.34em]">Mesh Media</p>
              <p className="text-[1rem] uppercase tracking-[0.28em]" style={{ color: C.faint }}>{data?.screen ?? 'Office TV'}</p>
            </div>
          </div>
          <div className="text-center">
            <p className="text-[3rem] leading-none" style={DISPLAY}>{data ? PANELS[current].title : ' '}</p>
            <div className="mt-[0.8rem] flex justify-center gap-[0.5rem]">
              {panels.map((p) => <span key={p} className="h-[0.45rem] rounded-full transition-all" style={{ width: p === current ? '2.2rem' : '0.45rem', background: p === current ? C.gold : C.line }} />)}
            </div>
          </div>
          <div className="text-right">
            <p className="text-[4.2rem] leading-none tabular-nums" style={DISPLAY}>{dubaiTime(now, { hour: '2-digit', minute: '2-digit', hour12: false })}</p>
            <p className="mt-[0.3rem] text-[1.15rem]" style={{ color: C.muted }}>{dateLine}{data?.prayer?.hijri ? ` · ${data.prayer.hijri}` : ''}</p>
            {nextPrayer ? <p className="text-[1.05rem] uppercase tracking-[0.2em]" style={{ color: C.brass }}>Next prayer · {nextPrayer}</p> : null}
          </div>
        </header>

        {/* Body */}
        <main className="relative mt-[2.4rem] min-h-0 flex-1">
          {key === null || state === 'revoked' ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="text-[4rem]" style={DISPLAY}>{state === 'revoked' ? 'This TV link was turned off' : 'Open this screen with its TV link'}</p>
              <p className="mt-[1rem] max-w-[60rem] text-[1.5rem]" style={{ color: C.muted }}>
                A manager can create a new link in Agency OS → Culture → Office TV, then open it here in full screen.
              </p>
            </div>
          ) : !data ? (
            <div className="grid h-full grid-cols-3 gap-[2rem]">
              {[0, 1, 2].map((i) => <div key={i} className="animate-pulse rounded-[1.6rem]" style={{ background: C.panel }} />)}
            </div>
          ) : (
            <div key={current} className="tv-in h-full" style={{ animation: 'tvIn .9s cubic-bezier(.2,.8,.2,1) both' }}>
              {PANELS[current].render(data)}
            </div>
          )}
        </main>

        {/* Footer: rotation timer + freshness */}
        <footer className="mt-[1.6rem] flex items-center gap-[1.6rem]">
          <div className="h-[0.2rem] flex-1 overflow-hidden rounded-full" style={{ background: C.line }}>
            {panels.length > 1 ? <div key={`${current}-${idx}`} className="h-full origin-left" style={{ background: C.brass, animation: `tvBar ${ROTATE_MS}ms linear both` }} /> : null}
          </div>
          <p className="text-[1rem] uppercase tracking-[0.2em]" style={{ color: state === 'offline' ? C.red : C.faint }}>
            {state === 'offline' ? 'Reconnecting…' : data ? `Updated ${dubaiTime(data.generated_at)}` : 'Loading'}
          </p>
        </footer>
      </div>
    </div>
  )
}
