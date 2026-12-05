'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, CheckSquare, CalendarDays, MessageCircle, Smartphone, Sparkles, X } from 'lucide-react'
import { cn } from '@/lib/utils'

const SLIDES = [
  { icon: Sparkles, kicker: 'Welcome', title: 'One place for the whole agency', body: 'Clients, projects, tasks, content, chat and money all live here — on the web and in the Mesh Media phone app.' },
  { icon: CheckSquare, kicker: 'Your day', title: 'Tasks and time', body: 'Your tasks are on the dashboard. Start the timer (or Mesh Tracker on your computer) while you work — it fills your timesheet for you.' },
  { icon: CalendarDays, kicker: 'Ask', title: 'Leave and approvals', body: 'Request leave, claim expenses and send content for review. Managers approve straight from the notification — no chasing.' },
  { icon: MessageCircle, kicker: 'Talk', title: 'Chat and mentions', body: '@mention someone to get their attention. Turn on notifications so you never miss a task, a reply or a decision.' },
  { icon: Smartphone, kicker: 'Shortcuts', title: 'Find anything fast', body: 'Press ⌘K (Ctrl K on Windows) to jump anywhere. On your phone, the same lives under Search.' },
]

/** 5-slide swipeable tour for new starters. */
export default function AppTour({ onClose, onFinish }: { onClose: () => void; onFinish: () => void }) {
  const [i, setI] = useState(0)
  const touch = useRef<number | null>(null)
  const last = i === SLIDES.length - 1
  const s = SLIDES[i]
  const Icon = s.icon

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setI((x) => Math.min(SLIDES.length - 1, x + 1))
      if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1))
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 bg-gray-900/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="App tour"
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl overflow-hidden"
        style={{ boxShadow: 'var(--shadow-lg, 0 20px 50px rgba(0,0,0,.25))' }}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => { touch.current = e.touches[0].clientX }}
        onTouchEnd={(e) => {
          if (touch.current == null) return
          const dx = e.changedTouches[0].clientX - touch.current
          if (dx < -40) setI((x) => Math.min(SLIDES.length - 1, x + 1))
          if (dx > 40) setI((x) => Math.max(0, x - 1))
          touch.current = null
        }}>
        <div className="relative px-6 pt-10 pb-8 text-center" style={{ background: 'linear-gradient(160deg, #6E1318 0%, #4A0C10 100%)' }}>
          <button className="absolute top-3 right-3 p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10" onClick={onClose} aria-label="Close tour"><X className="w-4 h-4" /></button>
          <div className="w-14 h-14 mx-auto rounded-2xl bg-white/10 flex items-center justify-center"><Icon className="w-7 h-7 text-[#F3E9DC]" /></div>
          <p className="mt-4 text-[11px] uppercase tracking-[0.2em] text-[#F3E9DC]/70">{s.kicker} · {i + 1} of {SLIDES.length}</p>
        </div>
        <div className="px-6 pt-6 pb-5 min-h-[170px]">
          <h2 className="text-ink" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 28, lineHeight: 1.1 }}>{s.title}</h2>
          <p className="text-sm text-umber-700 mt-3 leading-relaxed">{s.body}</p>
        </div>
        <div className="px-6 pb-6 flex items-center gap-3">
          <div className="flex gap-1.5 flex-1" aria-hidden>
            {SLIDES.map((_, k) => <span key={k} className={cn('h-1.5 rounded-full transition-all', k === i ? 'w-5 bg-brand-600' : 'w-1.5 bg-sand-300')} />)}
          </div>
          {i > 0 && <button className="btn-ghost !px-2.5" onClick={() => setI(i - 1)} aria-label="Previous"><ChevronLeft className="w-4 h-4" /></button>}
          <button className="btn-primary" onClick={() => (last ? onFinish() : setI(i + 1))}>
            {last ? 'Done' : <>Next <ChevronRight className="w-4 h-4" /></>}
          </button>
        </div>
      </div>
    </div>
  )
}
