'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { CalendarDays, ChevronLeft, ChevronRight, Film, Image as ImageIcon, Layers, List, MessageSquare, Type } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { PLATFORM_LABEL, contentMedia, isPlatform } from '@/lib/deliverables'
import { DISPLAY, ErrorCard, Eyebrow, Shimmer } from '@/components/portal/ui'

/* Month / week / list calendar of a client's posts. Clients only ever see
   posts that have reached them (RLS + the status filter below); staff can
   pass a clientId to look at one client's calendar. */

type CalItem = {
  id: string
  title: string
  status: string
  client_id: string
  scheduled_for: string | null
  platform: string | null
  media_type: string | null
  file_url: string | null
  media_urls: unknown
  thumbnail_url: string | null
  created_at: string
}

const COLUMNS = 'id, title, status, client_id, scheduled_for, platform, media_type, file_url, media_urls, thumbnail_url, created_at'
const CLIENT_STAGES = ['pending_client', 'client_approved', 'client_declined']
const TZ = 'Asia/Dubai'
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const STATUS: Record<string, { label: string; clientLabel?: string; color: string }> = {
  planned: { label: 'Planned', color: 'var(--text-muted, #8A7F74)' },
  pending_manager: { label: 'Internal review', color: 'var(--warning)' },
  manager_rejected: { label: 'Back with team', color: 'var(--danger)' },
  pending_client: { label: 'Awaiting client', clientLabel: 'Needs your approval', color: 'var(--info)' },
  client_approved: { label: 'Approved', color: 'var(--success)' },
  client_declined: { label: 'Changes requested', color: 'var(--danger)' },
}

type View = 'month' | 'week' | 'list'

// ── Date helpers (calendar days are Dubai days, keyed YYYY-MM-DD) ──
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ })
const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ })
const fromKey = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)) }
const toKey = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (key: string, n: number) => { const d = fromKey(key); d.setUTCDate(d.getUTCDate() + n); return toKey(d) }
const mondayOf = (key: string) => addDays(key, -((fromKey(key).getUTCDay() + 6) % 7))
const startOfDubaiDay = (key: string) => new Date(`${key}T00:00:00+04:00`).toISOString()
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ })
const monthTitle = (key: string) => fromKey(key).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayTitle = (key: string) => fromKey(key).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })

function rangeFor(view: View, anchor: string) {
  if (view === 'week') { const start = mondayOf(anchor); return { start, end: addDays(start, 7) } }
  const first = `${anchor.slice(0, 7)}-01`
  const nextMonth = toKey(new Date(Date.UTC(fromKey(first).getUTCFullYear(), fromKey(first).getUTCMonth() + 1, 1)))
  if (view === 'list') return { start: first, end: nextMonth }
  const start = mondayOf(first)
  const end = addDays(mondayOf(addDays(nextMonth, -1)), 7)
  return { start, end }
}

function thumbOf(item: CalItem) {
  if (item.thumbnail_url) return item.thumbnail_url
  return contentMedia(item).find((m) => m.kind === 'image')?.url ?? null
}
const MediaIcon = ({ type, className }: { type: string | null; className?: string }) => {
  const Icon = type === 'video' ? Film : type === 'carousel' ? Layers : type === 'text' ? Type : ImageIcon
  return <Icon className={className} />
}
const platformName = (p: string | null) => (p && isPlatform(p) ? PLATFORM_LABEL[p] : null)

export default function ContentCalendar({ mode, clientId, hrefFor, onOpen, commentCounts }: {
  mode: 'client' | 'staff'
  clientId?: string
  /** Where a post links to (client portal: /portal/content/<id>). */
  hrefFor?: (id: string) => string
  /** Or open it in place (staff modal). */
  onOpen?: (id: string) => void
  commentCounts?: Record<string, number>
}) {
  const supabase = useMemo(() => createClient(), [])
  const [view, setView] = useState<View>('month')
  const [anchor, setAnchor] = useState(todayKey())
  const [selected, setSelected] = useState<string>(todayKey())
  const [onlyReview, setOnlyReview] = useState(false)
  const [items, setItems] = useState<CalItem[]>([])
  const [unscheduled, setUnscheduled] = useState<CalItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const range = useMemo(() => rangeFor(view, anchor), [view, anchor])

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const scoped = () => {
      // Clients read the safe portal view (no internal manager notes).
      let q = supabase.from(mode === 'client' ? 'portal_content_items' : 'content_items').select(COLUMNS)
      if (mode === 'client') q = q.in('status', CLIENT_STAGES)
      if (clientId) q = q.eq('client_id', clientId)
      return q
    }
    const [dated, undated] = await Promise.all([
      scoped().gte('scheduled_for', startOfDubaiDay(range.start)).lt('scheduled_for', startOfDubaiDay(range.end)).order('scheduled_for').limit(500),
      scoped().is('scheduled_for', null).order('created_at', { ascending: false }).limit(30),
    ])
    if (dated.error || undated.error) {
      if (!quiet) setError((dated.error ?? undated.error)?.message ?? 'Couldn’t load the calendar')
    } else {
      setItems((dated.data ?? []) as CalItem[])
      setUnscheduled((undated.data ?? []) as CalItem[])
      setError(null)
    }
    if (!quiet) setLoading(false)
  }, [supabase, mode, clientId, range.start, range.end])

  useEffect(() => { load() }, [load])

  // Live: a post approved, rescheduled or added shows up without a refresh.
  useEffect(() => {
    const channel = supabase.channel(`calendar-${clientId ?? 'me'}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'content_items', ...(clientId ? { filter: `client_id=eq.${clientId}` } : {}) }, () => load(true))
      .subscribe()
    const onFocus = () => load(true)
    window.addEventListener('focus', onFocus)
    return () => { supabase.removeChannel(channel); window.removeEventListener('focus', onFocus) }
  }, [supabase, load, clientId])

  const visible = onlyReview ? items.filter((i) => i.status === 'pending_client') : items
  const visibleUnscheduled = onlyReview ? unscheduled.filter((i) => i.status === 'pending_client') : unscheduled
  const reviewCount = items.concat(unscheduled).filter((i) => i.status === 'pending_client').length

  const byDay = useMemo(() => {
    const map = new Map<string, CalItem[]>()
    for (const i of visible) {
      if (!i.scheduled_for) continue
      const k = dayKey(i.scheduled_for)
      map.set(k, [...(map.get(k) ?? []), i])
    }
    return map
  }, [visible])

  const shift = (dir: 1 | -1) => {
    if (view === 'week') { const next = addDays(anchor, 7 * dir); setAnchor(next); setSelected(next); return }
    const d = fromKey(`${anchor.slice(0, 7)}-01`)
    const next = toKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + dir, 1)))
    setAnchor(next); setSelected(next)
  }
  const goToday = () => { setAnchor(todayKey()); setSelected(todayKey()) }

  const title = view === 'week'
    ? `${fromKey(range.start).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })} – ${fromKey(addDays(range.end, -1)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
    : monthTitle(`${anchor.slice(0, 7)}-01`)

  const statusLabel = (st: string) => (mode === 'client' ? STATUS[st]?.clientLabel ?? STATUS[st]?.label : STATUS[st]?.label) ?? st
  const card = (item: CalItem, compact = false) => (
    <PostCard key={item.id} item={item} compact={compact} href={hrefFor?.(item.id)} onOpen={onOpen}
      label={statusLabel(item.status)} comments={commentCounts?.[item.id] ?? 0} />
  )

  const header = (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <Eyebrow>Content calendar</Eyebrow>
        <h2 className="text-3xl text-ink leading-tight mt-0.5" style={DISPLAY}>{title}</h2>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-full border border-sand-300 bg-white p-0.5" role="tablist" aria-label="Calendar view">
          {([['month', 'Month', CalendarDays], ['week', 'Week', CalendarDays], ['list', 'List', List]] as const).map(([v, label]) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${view === v ? 'text-white' : 'text-taupe-600 hover:text-ink'}`}
              style={view === v ? { background: 'var(--primary)' } : undefined}>
              {label}
            </button>
          ))}
        </div>
        <div className="inline-flex items-center gap-1 rounded-full border border-sand-300 bg-white p-0.5">
          <button type="button" onClick={() => shift(-1)} aria-label="Previous" className="w-8 h-8 rounded-full flex items-center justify-center text-taupe-600 hover:bg-paper-100 hover:text-ink"><ChevronLeft className="w-4 h-4" /></button>
          <button type="button" onClick={goToday} className="px-2 text-xs font-medium text-taupe-600 hover:text-ink">Today</button>
          <button type="button" onClick={() => shift(1)} aria-label="Next" className="w-8 h-8 rounded-full flex items-center justify-center text-taupe-600 hover:bg-paper-100 hover:text-ink"><ChevronRight className="w-4 h-4" /></button>
        </div>
        {reviewCount > 0 || onlyReview ? (
          <button type="button" onClick={() => setOnlyReview((v) => !v)}
            className="px-3 py-1.5 rounded-full text-xs font-medium border transition-colors"
            style={onlyReview ? { background: 'var(--info-bg)', color: 'var(--info)', borderColor: 'transparent' } : { borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
            {mode === 'client' ? 'Needs your approval' : 'Awaiting client'} · {reviewCount}
          </button>
        ) : null}
      </div>
    </div>
  )

  if (loading && !items.length && !unscheduled.length) {
    return (
      <div className="space-y-4">
        {header}
        <Shimmer className="h-[420px] rounded-2xl" />
      </div>
    )
  }
  if (error) return <div className="space-y-4">{header}<ErrorCard message={error} onRetry={() => load()} /></div>

  const today = todayKey()
  const monthPrefix = anchor.slice(0, 7)
  const nothingAtAll = !visible.length && !visibleUnscheduled.length

  // ── Month ──
  const monthView = () => {
    const days: string[] = []
    for (let k = range.start; k < range.end; k = addDays(k, 1)) days.push(k)
    const selectedItems = byDay.get(selected) ?? []
    return (
      <>
        <div className="card overflow-hidden">
          <div className="grid grid-cols-7 border-b border-paper-200">
            {WEEKDAYS.map((d) => <div key={d} className="px-2 py-2 text-[11px] uppercase tracking-wider text-taupe-500 text-center md:text-left">{d}</div>)}
          </div>
          <div className="grid grid-cols-7">
            {days.map((k) => {
              const list = byDay.get(k) ?? []
              const inMonth = k.startsWith(monthPrefix)
              const isToday = k === today
              const isSel = k === selected
              return (
                <button key={k} type="button" onClick={() => setSelected(k)}
                  className={`relative min-h-[56px] md:min-h-[112px] border-b border-r border-paper-200 p-1 md:p-1.5 text-left align-top transition-colors ${inMonth ? '' : 'opacity-45'} ${isSel ? 'bg-paper-100' : 'hover:bg-paper-50'}`}>
                  <span className={`inline-flex w-6 h-6 items-center justify-center rounded-full text-xs tabular-nums ${isToday ? 'text-white font-semibold' : 'text-taupe-600'}`}
                    style={isToday ? { background: 'var(--primary)' } : undefined}>
                    {Number(k.slice(8))}
                  </span>
                  {/* Phones: dots. Tablet/desktop: titled chips. */}
                  {list.length > 0 && (
                    <div className="flex flex-wrap gap-0.5 mt-1 md:hidden">
                      {list.slice(0, 4).map((i) => <span key={i.id} className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS[i.status]?.color ?? 'var(--text-muted)' }} />)}
                    </div>
                  )}
                  <div className="hidden md:block space-y-1 mt-1">
                    {list.slice(0, 3).map((i) => {
                      const thumb = thumbOf(i)
                      return (
                        <div key={i.id} className="flex items-center gap-1 rounded-md bg-white border border-paper-200 px-1 py-0.5" title={i.title}>
                          <span className="w-4 h-4 rounded overflow-hidden flex-shrink-0 bg-paper-100 flex items-center justify-center">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {thumb ? <img src={thumb} alt="" className="w-full h-full object-cover" /> : <MediaIcon type={i.media_type} className="w-2.5 h-2.5 text-brand-600" />}
                          </span>
                          <span className="text-[11px] text-ink truncate flex-1">{i.title}</span>
                          <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: STATUS[i.status]?.color ?? 'var(--text-muted)' }} />
                        </div>
                      )
                    })}
                    {list.length > 3 && <p className="text-[10px] text-taupe-500 px-1">+{list.length - 3} more</p>}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
        <div className="space-y-2">
          <p className="text-sm text-taupe-600 px-1">{dayTitle(selected)}</p>
          {selectedItems.length ? selectedItems.map((i) => card(i)) : (
            <p className="text-sm text-taupe-500 px-1">Nothing scheduled for this day.</p>
          )}
        </div>
      </>
    )
  }

  // ── Week ──
  const weekView = () => {
    const days: string[] = []
    for (let k = range.start; k < range.end; k = addDays(k, 1)) days.push(k)
    return (
      <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
        {days.map((k) => {
          const list = byDay.get(k) ?? []
          const isToday = k === today
          return (
            <div key={k} className={`rounded-xl border p-2 md:min-h-[260px] ${isToday ? 'border-brand-300' : 'border-paper-200'} bg-paper-50`}>
              <div className="flex items-baseline gap-1.5 px-1 pb-2">
                <span className="text-[11px] uppercase tracking-wider text-taupe-500">{WEEKDAYS[(fromKey(k).getUTCDay() + 6) % 7]}</span>
                <span className={`text-lg tabular-nums ${isToday ? 'text-brand-600' : 'text-ink'}`} style={DISPLAY}>{Number(k.slice(8))}</span>
              </div>
              <div className="space-y-1.5">
                {list.map((i) => card(i, true))}
                {!list.length && <p className="text-[11px] text-taupe-500 px-1 md:hidden">Nothing scheduled</p>}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  // ── List ──
  const listView = () => {
    const keys = Array.from(byDay.keys()).sort()
    if (!keys.length) return null
    return (
      <div className="space-y-5">
        {keys.map((k) => (
          <div key={k}>
            <p className={`text-sm px-1 mb-2 ${k === today ? 'text-brand-600 font-medium' : 'text-taupe-600'}`}>{k === today ? 'Today · ' : ''}{dayTitle(k)}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {(byDay.get(k) ?? []).map((i) => card(i))}
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {header}
      {view === 'month' && monthView()}
      {view === 'week' && weekView()}
      {view === 'list' && listView()}

      {nothingAtAll && view !== 'month' && (
        <div className="card p-8 text-center">
          <CalendarDays className="w-6 h-6 mx-auto text-taupe-500" />
          <p className="text-xl text-ink mt-2" style={DISPLAY}>{onlyReview ? 'Nothing waiting on you' : 'Nothing planned here yet'}</p>
          <p className="text-sm text-taupe-500 mt-1 max-w-sm mx-auto">
            {onlyReview ? 'You’re all caught up — new posts will appear here the moment they’re ready for you.'
              : mode === 'client' ? 'Posts appear here once your team shares them with you for approval.' : 'Give posts a publish date to place them on the calendar.'}
          </p>
        </div>
      )}

      {visibleUnscheduled.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm text-taupe-600 px-1">Date to be confirmed</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {visibleUnscheduled.map((i) => card(i))}
          </div>
        </div>
      )}
    </div>
  )
}

function PostCard({ item, compact, href, onOpen, label, comments }: {
  item: CalItem; compact: boolean; href?: string; onOpen?: (id: string) => void; label: string; comments: number
}) {
  const thumb = thumbOf(item)
  const color = STATUS[item.status]?.color ?? 'var(--text-muted)'
  const cls = 'flex items-center gap-3 rounded-xl border border-paper-200 bg-white p-2.5 hover:border-sand-300 transition-colors w-full text-left'
  const inner: ReactNode = (
    <>
      <div className={`${compact ? 'w-10 h-10' : 'w-14 h-14'} rounded-lg overflow-hidden bg-paper-100 flex items-center justify-center flex-shrink-0`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {thumb ? <img src={thumb} alt="" className="w-full h-full object-cover" loading="lazy" /> : <MediaIcon type={item.media_type} className="w-4 h-4 text-brand-600" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink truncate">{item.title}</p>
        <p className="text-xs text-taupe-500 truncate">
          {[item.scheduled_for ? timeOf(item.scheduled_for) : null, platformName(item.platform)].filter(Boolean).join(' · ') || 'Date to be confirmed'}
        </p>
        <span className="inline-flex items-center gap-1.5 text-[11px] mt-0.5" style={{ color }}>
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
          {label}
          {comments > 0 && <span className="inline-flex items-center gap-0.5 text-taupe-500 ml-1"><MessageSquare className="w-3 h-3" />{comments}</span>}
        </span>
      </div>
    </>
  )
  return href
    ? <Link href={href} className={cls}>{inner}</Link>
    : <button type="button" onClick={() => onOpen?.(item.id)} className={cls}>{inner}</button>
}
