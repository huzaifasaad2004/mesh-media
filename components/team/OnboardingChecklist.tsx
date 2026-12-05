'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import AppTour from '@/components/team/AppTour'
import { cn, getInitials } from '@/lib/utils'

type Step = { key: 'profile' | 'notifications' | 'apps' | 'handbook' | 'team' | 'tour'; title: string; helper: string; done: boolean; auto: boolean }
type State = {
  status: 'active' | 'done' | 'skipped' | 'unavailable'; steps: Step[]; done: number; total: number
  links: { tracker_mac: string | null; tracker_win: string | null; app_ios: string | null; app_android: string | null }
  team: { id: string; name: string; avatar_url: string | null; role: string }[]
}
const TOUR_SEEN = 'mesh.onboarding.tourShown'

function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4)
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(window.atob(base64), (c) => c.charCodeAt(0))
}

/** New-starter checklist on the dashboard. Hidden once everything is done
 *  (and for people who were on the team before it shipped). */
export default function OnboardingChecklist() {
  const toast = useToast()
  const [state, setState] = useState<State | null>(null)
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [tour, setTour] = useState(false)
  const [teamOpen, setTeamOpen] = useState(false)
  const [appsOpen, setAppsOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/team-onboarding/me').catch(() => null)
    if (!res?.ok) return
    const d: State = await res.json()
    setState(d)
    // First visit: open the tour once.
    if (d.status === 'active' && !d.steps.find((s) => s.key === 'tour')?.done && !localStorage.getItem(TOUR_SEEN)) {
      localStorage.setItem(TOUR_SEEN, '1')
      setTour(true)
    }
  }, [])
  useEffect(() => { load() }, [load])

  const tick = async (step: Step['key']) => {
    setBusy(step)
    const res = await fetch('/api/team-onboarding/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ step }) })
    setBusy(null)
    if (res.ok) {
      const d: State = await res.json()
      setState(d)
      if (d.status === 'done') toast.success('You’re all set — welcome to Mesh Media')
    }
  }

  const enablePush = async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return toast.error('This browser can’t show notifications — use the phone app instead')
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') return toast.error('Notifications were not allowed')
      const config = await fetch('/api/push').then((r) => r.json())
      if (!config.enabled) return toast.error('Notifications aren’t set up yet — ask an admin')
      const registration = await navigator.serviceWorker.register('/push-sw.js').then(() => navigator.serviceWorker.ready)
      const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(config.publicKey) })
      const res = await fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub) })
      if (!res.ok) throw new Error('Could not save the subscription')
      toast.success('Notifications on'); load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not turn on notifications')
    }
  }

  if (!state || state.status !== 'active') {
    return tour ? <AppTour onClose={() => setTour(false)} onFinish={() => { setTour(false); tick('tour') }} /> : null
  }
  const pct = state.total ? Math.round((state.done / state.total) * 100) : 0

  const action = (s: Step) => {
    if (s.done) return null
    switch (s.key) {
      case 'profile': return <Link href="/profile" className="btn-secondary btn-sm">Open profile</Link>
      case 'notifications': return <button className="btn-secondary btn-sm" onClick={enablePush}>Turn on</button>
      case 'apps': return <button className="btn-secondary btn-sm" onClick={() => setAppsOpen(true)}>Get the apps</button>
      case 'handbook': return <Link href="/knowledge" className="btn-secondary btn-sm" onClick={() => tick('handbook')}>Open</Link>
      case 'team': return <button className="btn-secondary btn-sm" onClick={() => setTeamOpen(true)}>Meet them</button>
      case 'tour': return <button className="btn-secondary btn-sm" onClick={() => setTour(true)}>Start</button>
    }
  }

  return (
    <div className="card mb-6 overflow-hidden">
      <button className="w-full flex items-center gap-4 px-5 py-4 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <div className="relative w-12 h-12 flex-shrink-0">
          <svg viewBox="0 0 36 36" className="w-12 h-12 -rotate-90" aria-hidden>
            <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--sand-300, #e5dccd)" strokeWidth="3" />
            <circle cx="18" cy="18" r="15.5" fill="none" stroke="#6E1318" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(pct / 100) * 97.4} 97.4`} />
          </svg>
          <span className="absolute inset-0 flex items-center justify-center stat-number !text-base text-ink">{state.done}/{state.total}</span>
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-ink" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 22, lineHeight: 1.1 }}>Welcome aboard</p>
          <p className="text-sm text-taupe-600 mt-0.5">A few things to get you set up — about ten minutes.</p>
        </div>
        {open ? <ChevronUp className="w-4 h-4 text-taupe-500" /> : <ChevronDown className="w-4 h-4 text-taupe-500" />}
      </button>
      {open && (
        <ul className="border-t border-paper-200 divide-y divide-paper-200">
          {state.steps.map((s) => (
            <li key={s.key} className="px-5 py-3 flex items-center gap-3">
              <span className={cn('w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 border',
                s.done ? 'bg-brand-600 border-brand-600 text-paper-100' : 'border-sand-300 text-transparent')}>
                {busy === s.key ? <Loader2 className="w-3 h-3 animate-spin text-taupe-500" /> : <Check className="w-3.5 h-3.5" />}
              </span>
              <div className="flex-1 min-w-0">
                <p className={cn('text-sm font-medium', s.done ? 'text-taupe-500 line-through' : 'text-ink')}>{s.title}</p>
                {!s.done && <p className="text-xs text-taupe-500">{s.helper}</p>}
              </div>
              {action(s)}
            </li>
          ))}
        </ul>
      )}

      <Modal isOpen={teamOpen} onClose={() => setTeamOpen(false)} title="Meet the team" size="lg">
        {state.team.length === 0 ? <p className="text-sm text-taupe-600">It’s just you for now.</p> : (
          <ul className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {state.team.map((p) => (
              <li key={p.id} className="rounded-xl border border-sand-300 p-3 text-center">
                {p.avatar_url ? <img src={p.avatar_url} alt="" className="w-14 h-14 rounded-full object-cover mx-auto" />
                  : <div className="w-14 h-14 rounded-full bg-paper-200 text-umber-700 font-semibold flex items-center justify-center mx-auto">{getInitials(p.name)}</div>}
                <p className="text-sm font-medium text-ink mt-2 truncate">{p.name}</p>
                <p className="text-xs text-taupe-500 capitalize">{p.role}</p>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2 mt-5">
          <Link href="/chat" className="btn-secondary flex-1 justify-center">Say hello in chat</Link>
          <button className="btn-primary flex-1 justify-center" onClick={() => { setTeamOpen(false); tick('team') }}>Done</button>
        </div>
      </Modal>

      <Modal isOpen={appsOpen} onClose={() => setAppsOpen(false)} title="Get the apps" size="md">
        <div className="space-y-4">
          <div>
            <p className="section-title">Phone app</p>
            <div className="flex flex-wrap gap-2">
              {state.links.app_ios && <a href={state.links.app_ios} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-sm">iPhone</a>}
              {state.links.app_android && <a href={state.links.app_android} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-sm">Android</a>}
              {!state.links.app_ios && !state.links.app_android && <p className="text-sm text-taupe-600">Ask your manager for the install link.</p>}
            </div>
          </div>
          <div>
            <p className="section-title">Mesh Tracker (computer)</p>
            <div className="flex flex-wrap gap-2">
              {state.links.tracker_mac && <a href={state.links.tracker_mac} className="btn-secondary btn-sm">Mac</a>}
              {state.links.tracker_win && <a href={state.links.tracker_win} className="btn-secondary btn-sm">Windows</a>}
              {!state.links.tracker_mac && !state.links.tracker_win && <p className="text-sm text-taupe-600">Ask your manager for the download.</p>}
            </div>
          </div>
          <p className="text-xs text-taupe-500">This ticks itself off once you sign in to the phone app or the tracker.</p>
        </div>
      </Modal>

      {tour && <AppTour onClose={() => setTour(false)} onFinish={() => { setTour(false); tick('tour') }} />}
    </div>
  )
}
