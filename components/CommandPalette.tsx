'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Search, ArrowRight, Loader2, Clock, X, Users, CheckSquare, FileText, FileSignature, Target, MessageSquare,
  UserCircle, FolderKanban, File, PenLine, ScrollText, BookOpen, Video, LayoutGrid, type LucideIcon,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'

type Result = { type: string; label: string; href: string; group: string; sub?: string; status?: string }

const PAGES: Result[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Morning briefing', href: '/briefing' },
  { label: 'Goals', href: '/goals' },
  { label: 'Culture & shout-outs', href: '/culture' },
  { label: 'Give a shout-out', href: '/culture?tab=shoutouts' },
  { label: 'Office TV links', href: '/culture?tab=tv' },
  { label: 'Recap reels', href: '/recap-reels' },
  { label: 'Profit per client', href: '/profit' },
  { label: 'Can I afford a hire?', href: '/hire' },
  { label: 'Referrals', href: '/referrals' },
  { label: 'Growth settings', href: '/settings/growth' },
  { label: 'Clients', href: '/clients' },
  { label: 'Projects', href: '/projects' },
  { label: 'Campaign Reports', href: '/campaign-reporting' },
  { label: 'Ads', href: '/ads' },
  { label: 'Creative Lab', href: '/creative-lab' },
  { label: 'Tasks', href: '/tasks' },
  { label: 'My day', href: '/tasks?view=myday' },
  { label: 'Task templates', href: '/tasks/templates' },
  { label: 'Time', href: '/time' },
  { label: 'Activity', href: '/activity' },
  { label: 'Leave', href: '/leave' },
  { label: 'Request leave', href: '/leave?new=1' },
  { label: 'Finance', href: '/finance' },
  { label: 'Invoices', href: '/finance/invoices' },
  { label: 'Quotations', href: '/finance/quotations' },
  { label: 'Document Studio', href: '/documents/studio' },
  { label: 'Expenses', href: '/finance/expenses' },
  { label: 'Salaries', href: '/finance/salaries' },
  { label: 'Bills & renewals', href: '/finance/bills' },
  { label: 'Contracts', href: '/contracts' },
  { label: 'Files', href: '/files' },
  { label: 'Team', href: '/team' },
  { label: 'Settings', href: '/settings' },
  { label: 'Chat', href: '/chat' },
  { label: 'Meetings', href: '/meetings' },
  { label: 'Knowledge Base', href: '/knowledge' },
  // Content Studio
  { label: 'Content Studio — monthly plan', href: '/studio' },
  { label: 'Find footage', href: '/studio/footage' },
  { label: 'What’s working (post performance)', href: '/studio/insights' },
  { label: 'Competitor watch', href: '/studio/competitors' },
  { label: 'UAE seasonal planner', href: '/studio/seasons' },
].map((p) => ({ ...p, type: 'Page', group: 'Pages' }))

const GROUP_ICON: Record<string, LucideIcon> = {
  Clients: Users, Tasks: CheckSquare, Invoices: FileText, Quotations: FileSignature, Leads: Target,
  Messages: MessageSquare, People: UserCircle, Projects: FolderKanban, Files: File, Documents: PenLine,
  Contracts: ScrollText, Knowledge: BookOpen, Meetings: Video, Pages: LayoutGrid, Recent: Clock,
}

const MAX_RECENT = 6
type Recent = Result & { q?: string }

function readRecent(key: string | null): Recent[] {
  if (!key) return []
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(list) ? list.slice(0, MAX_RECENT) : []
  } catch {
    return []
  }
}

export default function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [answeredFor, setAnsweredFor] = useState('')
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [recentKey, setRecentKey] = useState<string | null>(null)
  const [recent, setRecent] = useState<Recent[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  const router = useRouter()

  // Recent searches are kept per person on this browser (never shared
  // between two people who use the same computer).
  useEffect(() => {
    createClient().auth.getSession().then(({ data }) => {
      const id = data.session?.user.id
      if (id) setRecentKey(`mm:recent-search:${id}`)
    }).catch(() => {})
  }, [])
  useEffect(() => { setRecent(readRecent(recentKey)) }, [recentKey, open])

  const close = useCallback(() => {
    seq.current++
    setOpen(false)
    setQuery('')
    setResults([])
    setAnsweredFor('')
    setLoading(false)
    setFailed(false)
    setActiveIndex(0)
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      } else if (e.key === 'Escape') {
        close()
      }
    }
    const onOpenEvent = () => setOpen(true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mm:open-command-palette', onOpenEvent)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mm:open-command-palette', onOpenEvent)
    }
  }, [close])

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 10)
  }, [open])

  const term = query.trim()

  // Debounced search; only the newest answer is ever shown.
  useEffect(() => {
    const id = ++seq.current
    if (term.length < 2) { setLoading(false); setFailed(false); return }
    setLoading(true)
    const controller = new AbortController()
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: controller.signal })
        const data = await res.json()
        if (id !== seq.current) return
        if (!res.ok) throw new Error(data?.error ?? 'Search failed')
        setResults(Array.isArray(data) ? data : [])
        setAnsweredFor(term)
        setFailed(false)
      } catch {
        if (id !== seq.current || controller.signal.aborted) return
        setFailed(true)
      } finally {
        if (id === seq.current) setLoading(false)
      }
    }, 200)
    return () => { clearTimeout(handle); controller.abort() }
  }, [term])

  useEffect(() => setActiveIndex(0), [query])

  const matchingPages = useMemo(
    () => (term ? PAGES.filter((p) => p.label.toLowerCase().includes(term.toLowerCase())) : PAGES),
    [term],
  )

  // Older results stay on screen while the next ones load (no flicker).
  const shownResults = term.length >= 2 ? results : []
  const items: Result[] = useMemo(() => {
    if (!term) return [...recent.map((r) => ({ ...r, group: 'Recent' })), ...PAGES]
    return [...shownResults, ...matchingPages]
  }, [term, recent, shownResults, matchingPages])

  const remember = (r: Result) => {
    if (!recentKey || r.group === 'Recent') return
    const entry: Recent = { type: r.type, label: r.label, href: r.href, group: r.group, sub: r.sub, q: term || undefined }
    const next = [entry, ...readRecent(recentKey).filter((x) => x.href !== r.href || x.label !== r.label)].slice(0, MAX_RECENT)
    try { localStorage.setItem(recentKey, JSON.stringify(next)) } catch {}
    setRecent(next)
  }

  const clearRecent = () => {
    try {
      if (recentKey) localStorage.removeItem(recentKey)
    } catch {}
    setRecent([])
  }

  const go = (r: Result) => {
    remember(r)
    router.push(r.href)
    close()
  }

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!open) return null

  const noMatches = term.length >= 2 && !loading && !failed && answeredFor === term && items.length === 0

  return (
    <div className="fixed inset-0 z-[200] flex items-start justify-center pt-[10vh] px-4" onClick={close}>
      <div className="absolute inset-0 bg-black/40" />
      <div
        role="dialog"
        aria-label="Search"
        className="relative w-full max-w-xl bg-white rounded-xl shadow-lg overflow-hidden border border-gray-100"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, items.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); const r = items[activeIndex]; if (r) go(r) }
        }}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-100">
          {loading ? <Loader2 className="w-4 h-4 text-taupe-500 animate-spin flex-shrink-0" /> : <Search className="w-4 h-4 text-taupe-500 flex-shrink-0" />}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search clients, tasks, invoices, messages, people…"
            aria-label="Search"
            className="flex-1 text-sm focus:outline-none bg-transparent text-ink placeholder:text-gray-400"
          />
          {query && (
            <button onClick={() => { setQuery(''); inputRef.current?.focus() }} className="p-1 text-gray-400 hover:text-gray-600" aria-label="Clear search">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="text-[10px] text-gray-400 border border-gray-200 rounded px-1.5 py-0.5">Esc</kbd>
        </div>

        <div ref={listRef} className="max-h-[60vh] overflow-y-auto py-1.5">
          {failed && (
            <p className="px-4 py-3 text-sm text-red-600">Search isn&apos;t responding — try again in a moment.</p>
          )}
          {term.length === 1 && <p className="px-4 pt-2 pb-1 text-xs text-gray-400">Keep typing to search records…</p>}
          {noMatches ? (
            <div className="px-4 py-10 text-center">
              <p className="font-display text-lg text-ink">No results for “{term}”</p>
              <p className="text-sm text-gray-500 mt-1">Try a different spelling or a shorter word.</p>
            </div>
          ) : (
            items.map((r, i) => {
              const header = i === 0 || items[i - 1].group !== r.group
              const Icon = GROUP_ICON[r.group] ?? ArrowRight
              return (
                <div key={`${r.group}-${r.href}-${r.label}-${i}`}>
                  {header && (
                    <div className="flex items-center justify-between px-4 pt-3 pb-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-taupe-500">{r.group}</span>
                      {r.group === 'Recent' && (
                        <button onClick={clearRecent} className="text-[11px] text-gray-400 hover:text-brand-600">Clear</button>
                      )}
                    </div>
                  )}
                  <button
                    data-index={i}
                    onClick={() => go(r)}
                    onMouseEnter={() => setActiveIndex(i)}
                    className={`w-full flex items-center gap-3 px-4 py-2 text-left text-sm transition-colors ${i === activeIndex ? 'bg-brand-50' : ''}`}
                  >
                    <span className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${i === activeIndex ? 'bg-white' : 'bg-paper-100'}`}>
                      <Icon className="w-3.5 h-3.5 text-brand-600" />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block truncate text-gray-800">{r.label}</span>
                      {r.sub && <span className="block truncate text-xs text-gray-500">{r.sub}</span>}
                    </span>
                    {r.group === 'Recent' && <span className="text-[10px] uppercase tracking-wide text-gray-400 flex-shrink-0">{r.type}</span>}
                    {r.status && (
                      <span className="text-[10px] uppercase tracking-wide text-taupe-500 flex-shrink-0">{r.status.replace(/_/g, ' ')}</span>
                    )}
                    <ArrowRight className={`w-3 h-3 flex-shrink-0 ${i === activeIndex ? 'text-brand-600' : 'text-gray-300'}`} />
                  </button>
                </div>
              )
            })
          )}
        </div>

        <div className="hidden sm:flex items-center gap-4 px-4 py-2 border-t border-gray-100 text-[11px] text-gray-400">
          <span><kbd className="font-sans">↑↓</kbd> to move</span>
          <span><kbd className="font-sans">↵</kbd> to open</span>
          <span className="ml-auto">Typos are fine — “invioce” finds invoices</span>
        </div>
      </div>
    </div>
  )
}
