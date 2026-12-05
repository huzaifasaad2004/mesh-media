'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Pause, Play, RotateCcw, Square, Mic } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/lib/utils'
import { DISPLAY, dayLabel } from './format'

type Summary = { id: string; week_start: string; week_end: string; script: string; model: string | null; created_at: string }

/** Pick a natural English voice the browser has (premium/neural first). */
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'))
  const score = (v: SpeechSynthesisVoice) =>
    (/(natural|neural|premium|enhanced|siri)/i.test(v.name) ? 4 : 0)
    + (/en-gb/i.test(v.lang) ? 2 : /en-us/i.test(v.lang) ? 1 : 0)
    + (v.localService ? 1 : 0)
  return voices.sort((a, b) => score(b) - score(a))[0] ?? null
}

/**
 * The Sunday voice note, read aloud in the browser (speechSynthesis — on the
 * device, nothing is uploaded). Owner/admin only; hides itself for others.
 */
export default function WeeklyPlayer({ large = false }: { large?: boolean }) {
  const toast = useToast()
  const [state, setState] = useState<'loading' | 'hidden' | 'error' | 'ready'>('loading')
  const [latest, setLatest] = useState<Summary | null>(null)
  const [recent, setRecent] = useState<Summary[]>([])
  const [chosen, setChosen] = useState<string | null>(null)
  const [playing, setPlaying] = useState<'idle' | 'playing' | 'paused'>('idle')
  const [charIndex, setCharIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [supported, setSupported] = useState(true)
  const utter = useRef<SpeechSynthesisUtterance | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/cockpit/weekly', { cache: 'no-store' })
    if (res.status === 401 || res.status === 403) { setState('hidden'); return }
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { setState('error'); return }
    setLatest(body.latest)
    setRecent(body.recent ?? [])
    setState('ready')
  }, [])

  useEffect(() => {
    load()
    setSupported(typeof window !== 'undefined' && 'speechSynthesis' in window)
    // Voices load lazily in Chrome.
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.getVoices()
    return () => { if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel() }
  }, [load])

  const summary = recent.find((s) => s.id === chosen) ?? latest

  const stop = () => {
    window.speechSynthesis.cancel()
    setPlaying('idle')
    setCharIndex(0)
  }

  const play = () => {
    if (!summary) return
    const synth = window.speechSynthesis
    if (playing === 'paused') { synth.resume(); setPlaying('playing'); return }
    if (playing === 'playing') { synth.pause(); setPlaying('paused'); return }
    synth.cancel()
    const u = new SpeechSynthesisUtterance(summary.script)
    const voice = pickVoice()
    if (voice) { u.voice = voice; u.lang = voice.lang } else u.lang = 'en-GB'
    u.rate = 1
    u.onboundary = (e) => setCharIndex(e.charIndex)
    u.onend = () => { setPlaying('idle'); setCharIndex(summary.script.length) }
    u.onerror = () => setPlaying('idle')
    utter.current = u
    setCharIndex(0)
    synth.speak(u)
    setPlaying('playing')
  }

  const regenerate = async () => {
    setBusy(true)
    stop()
    const res = await fetch('/api/cockpit/weekly', { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(body.error ?? 'Could not write the summary'); return }
    toast.success('Fresh summary written')
    setChosen(null)
    load()
  }

  if (state === 'hidden') return null
  if (state === 'loading') return <div className={cn('card animate-pulse', large ? 'h-72' : 'h-40')} />
  if (state === 'error') {
    return (
      <div className="card flex items-center justify-between gap-3 p-5 text-sm">
        <span className="text-taupe-600">The weekly summary couldn’t load.</span>
        <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
      </div>
    )
  }

  const progress = summary ? Math.min(1, charIndex / Math.max(1, summary.script.length)) : 0
  const minutes = summary ? Math.max(1, Math.round(summary.script.split(/\s+/).length / 150)) : 1

  return (
    <div className="relative overflow-hidden rounded-2xl p-6 text-[#FBF3E8] shadow-lg" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
      <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 10% 0%, rgba(199,154,91,0.28), transparent 55%)' }} />
      <div className="relative">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#FBF3E8]/70"><Mic className="h-3.5 w-3.5" /> Weekly summary</p>
        {summary ? (
          <>
            <h3 className="mt-1 text-3xl leading-tight" style={DISPLAY}>Your week in {minutes === 1 ? 'a minute' : `${minutes} minutes`}</h3>
            <p className="text-sm text-[#FBF3E8]/70">{dayLabel(summary.week_start)} – {dayLabel(summary.week_end)}{summary.model === 'template' ? ' · plain version' : ''}</p>

            <div className="mt-5 flex items-center gap-4">
              <button
                type="button" onClick={play} disabled={!supported}
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#FBF3E8] text-[#6E1318] shadow-md transition-transform hover:scale-105 disabled:opacity-50"
                aria-label={playing === 'playing' ? 'Pause' : 'Play the weekly summary'}
              >
                {playing === 'playing' ? <Pause className="h-6 w-6" /> : <Play className="ml-0.5 h-6 w-6" />}
              </button>
              <div className="min-w-0 flex-1">
                <div className="h-1.5 overflow-hidden rounded-full bg-white/20">
                  <div className="h-full rounded-full bg-[#C79A5B] transition-[width] duration-300" style={{ width: `${progress * 100}%` }} />
                </div>
                {/* Equaliser-style bars while it speaks */}
                <div className="mt-2 flex h-5 items-end gap-[3px]" aria-hidden>
                  {Array.from({ length: 28 }).map((_, i) => (
                    <span key={i} className={cn('w-[3px] rounded-full bg-[#FBF3E8]/50', playing === 'playing' && 'animate-pulse')}
                      style={{ height: `${30 + ((i * 37) % 70)}%`, animationDelay: `${(i % 7) * 120}ms` }} />
                  ))}
                </div>
              </div>
              {playing !== 'idle' && (
                <button type="button" onClick={stop} className="rounded-full p-2 text-[#FBF3E8]/80 hover:bg-white/10" aria-label="Stop"><Square className="h-4 w-4" /></button>
              )}
            </div>
            {!supported && <p className="mt-2 text-xs text-[#FBF3E8]/70">This browser can’t read aloud — the text is below.</p>}

            {large && (
              <p className="mt-5 text-[15px] leading-relaxed text-[#FBF3E8]/90">
                <span>{summary.script.slice(0, charIndex)}</span>
                <span className={playing !== 'idle' ? 'text-[#FBF3E8]/55' : ''}>{summary.script.slice(charIndex)}</span>
              </p>
            )}

            {large && (
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-white/15 pt-4">
                {recent.length > 1 && (
                  <select
                    className="rounded-lg border border-white/25 bg-transparent px-2 py-1.5 text-sm text-[#FBF3E8]"
                    value={summary.id} onChange={(e) => { stop(); setChosen(e.target.value) }} aria-label="Pick a week"
                  >
                    {recent.map((s) => <option key={s.id} value={s.id} className="text-ink">Week of {dayLabel(s.week_start)}</option>)}
                  </select>
                )}
                <button type="button" onClick={regenerate} disabled={busy}
                  className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-white/25 px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-50">
                  <RotateCcw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} /> {busy ? 'Writing…' : 'Write it again'}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <h3 className="mt-1 text-3xl leading-tight" style={DISPLAY}>Your first summary arrives Sunday</h3>
            <p className="mt-1 text-sm text-[#FBF3E8]/75">Every Sunday at 8:00 a one-minute voice note sums up the week — wins, money, leads, delivery and risks.</p>
            <button type="button" onClick={regenerate} disabled={busy}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#FBF3E8] px-4 py-2 text-sm font-medium text-[#6E1318] disabled:opacity-60">
              <Mic className="h-4 w-4" /> {busy ? 'Writing…' : 'Make last week’s now'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
