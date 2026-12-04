'use client'

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Pause, Play } from 'lucide-react'

/* ───────────────────────── recording ─────────────────────────
 * iPhones can't play WebM, so voice notes are recorded as AAC (.m4a) where the
 * browser can (Safari, Chrome/Edge 126+), and otherwise as 16 kHz mono WAV
 * (Firefox, older browsers) — both play everywhere, including the phone app. */

export const VOICE_MAX_SECONDS = 5 * 60
export const WAVEFORM_BARS = 48

export type VoiceClip = { file: File; duration: number; waveform: number[] }

function pickAacType() {
  if (typeof MediaRecorder === 'undefined') return null
  if (MediaRecorder.isTypeSupported('audio/mp4;codecs=mp4a.40.2')) return 'audio/mp4;codecs=mp4a.40.2'
  // Safari only records AAC-in-MP4 (and can't record WebM at all).
  if (MediaRecorder.isTypeSupported('audio/mp4') && !MediaRecorder.isTypeSupported('audio/webm')) return 'audio/mp4'
  return null
}

function encodeWav(chunks: Float32Array[], inputRate: number, outputRate = 16000) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const ratio = inputRate / outputRate
  const outLength = Math.floor(total / ratio)
  const merged = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length }
  const buffer = new ArrayBuffer(44 + outLength * 2)
  const view = new DataView(buffer)
  const write = (at: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)) }
  write(0, 'RIFF'); view.setUint32(4, 36 + outLength * 2, true); write(8, 'WAVE'); write(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, outputRate, true); view.setUint32(28, outputRate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, outLength * 2, true)
  for (let i = 0; i < outLength; i++) {
    // Average the input samples that fall into this output sample (cheap low-pass).
    const start = Math.floor(i * ratio)
    const end = Math.min(total, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += merged[j]
    const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)))
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

/** Squeeze any number of 0–100 levels into `bars` bars (peak of each slice). */
export function resampleLevels(levels: number[], bars = WAVEFORM_BARS) {
  if (!levels.length) return []
  return Array.from({ length: bars }, (_, i) => {
    const start = Math.floor((i * levels.length) / bars)
    const end = Math.max(start + 1, Math.floor(((i + 1) * levels.length) / bars))
    return Math.round(Math.max(...levels.slice(start, end)))
  })
}

type Session = {
  stream: MediaStream
  context: AudioContext
  recorder?: MediaRecorder
  chunks: Blob[]
  pcm: Float32Array[]
  processor?: ScriptProcessorNode
  timer: number
  startedAt: number
}

/**
 * Microphone recorder for voice messages: live timer, live level bars, a hard
 * 5-minute cap, cancel and finish. `finish()` resolves to the clip (or null).
 */
export function useVoiceRecorder(onLimit: () => void) {
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [levels, setLevels] = useState<number[]>([])
  const session = useRef<Session | null>(null)
  const allLevels = useRef<number[]>([])
  const onLimitRef = useRef(onLimit)
  onLimitRef.current = onLimit

  const teardown = useCallback((current: Session | null = session.current) => {
    if (session.current === current) session.current = null
    if (!current) return
    window.clearInterval(current.timer)
    current.processor?.disconnect()
    current.stream.getTracks().forEach((track) => track.stop())
    current.context.close().catch(() => {})
    setRecording(false)
  }, [])

  useEffect(() => () => teardown(), [teardown])

  const start = useCallback(async () => {
    if (session.current) return true
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser can’t record audio')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    const AudioCtx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext
    const context = new AudioCtx()
    const source = context.createMediaStreamSource(stream)
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    source.connect(analyser)
    const samples = new Uint8Array(analyser.fftSize)
    const next: Session = { stream, context, chunks: [], pcm: [], timer: 0, startedAt: Date.now() }

    const aac = pickAacType()
    if (aac) {
      const recorder = new MediaRecorder(stream, { mimeType: aac, audioBitsPerSecond: 64000 })
      recorder.ondataavailable = (event) => { if (event.data.size) next.chunks.push(event.data) }
      recorder.start(1000)
      next.recorder = recorder
    } else {
      const processor = context.createScriptProcessor(4096, 1, 1)
      processor.onaudioprocess = (event) => next.pcm.push(new Float32Array(event.inputBuffer.getChannelData(0)))
      source.connect(processor)
      processor.connect(context.destination)
      next.processor = processor
    }

    allLevels.current = []
    setLevels([])
    setSeconds(0)
    next.timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(samples)
      let sum = 0
      for (let i = 0; i < samples.length; i++) { const v = (samples[i] - 128) / 128; sum += v * v }
      const rms = Math.sqrt(sum / samples.length)
      const level = Math.min(100, Math.round(Math.pow(Math.min(1, rms * 3.2), 0.7) * 100))
      allLevels.current.push(level)
      setLevels((current) => [...current.slice(-59), level])
      const elapsed = (Date.now() - next.startedAt) / 1000
      setSeconds(Math.floor(elapsed))
      if (elapsed >= VOICE_MAX_SECONDS) { window.clearInterval(next.timer); onLimitRef.current() }
    }, 100)
    session.current = next
    setRecording(true)
    return true
  }, [])

  const cancel = useCallback(() => {
    const current = session.current
    if (current?.recorder && current.recorder.state !== 'inactive') current.recorder.stop()
    teardown(current)
  }, [teardown])

  const finish = useCallback(async (): Promise<VoiceClip | null> => {
    const current = session.current
    if (!current) return null
    // Detach first so a second finish/cancel can't reuse this recording.
    session.current = null
    window.clearInterval(current.timer)
    const duration = Math.min(VOICE_MAX_SECONDS, Math.max(1, Math.round((Date.now() - current.startedAt) / 1000)))
    const waveform = resampleLevels(allLevels.current)
    let blob: Blob
    if (current.recorder) {
      const recorder = current.recorder
      blob = await new Promise<Blob>((resolve) => {
        recorder.onstop = () => resolve(new Blob(current.chunks, { type: 'audio/mp4' }))
        if (recorder.state === 'inactive') resolve(new Blob(current.chunks, { type: 'audio/mp4' }))
        else recorder.stop()
      })
    } else {
      blob = encodeWav(current.pcm, current.context.sampleRate)
    }
    teardown(current)
    if (blob.size < 1200 || duration < 1) return null
    const isWav = blob.type === 'audio/wav'
    const file = new File([blob], `voice-message.${isWav ? 'wav' : 'm4a'}`, { type: isWav ? 'audio/wav' : 'audio/mp4' })
    return { file, duration, waveform }
  }, [teardown])

  return { recording, seconds, levels, start, cancel, finish }
}

/* ───────────────────────── playback ─────────────────────────
 * One shared <audio> for the page so only one voice note plays at a time. */

type PlayerState = { id: string | null; playing: boolean; current: number; duration: number; rate: number; error: string | null }
let player: PlayerState = { id: null, playing: false, current: 0, duration: 0, rate: 1, error: null }
const listeners = new Set<() => void>()
const emit = (patch: Partial<PlayerState>) => { player = { ...player, ...patch }; listeners.forEach((listener) => listener()) }
let audio: HTMLAudioElement | null = null

function element() {
  if (audio) return audio
  audio = new Audio()
  audio.preload = 'auto'
  audio.addEventListener('timeupdate', () => emit({ current: audio!.currentTime }))
  audio.addEventListener('loadedmetadata', () => { if (Number.isFinite(audio!.duration)) emit({ duration: audio!.duration }) })
  audio.addEventListener('play', () => emit({ playing: true, error: null }))
  audio.addEventListener('pause', () => emit({ playing: false }))
  audio.addEventListener('ended', () => emit({ playing: false, current: 0 }))
  audio.addEventListener('error', () => emit({ playing: false, error: 'This voice message can’t play here' }))
  return audio
}

export function toggleVoice(id: string, url: string, onFirstPlay?: () => void) {
  const el = element()
  if (player.id === id) {
    if (el.paused) el.play().catch(() => emit({ error: 'This voice message can’t play here' }))
    else el.pause()
    return
  }
  el.pause()
  el.src = url
  el.playbackRate = player.rate
  emit({ id, current: 0, duration: 0, playing: false, error: null })
  el.play().then(() => onFirstPlay?.()).catch(() => emit({ error: 'This voice message can’t play here' }))
}

export function seekVoice(id: string, fraction: number) {
  const el = element()
  if (player.id !== id || !Number.isFinite(el.duration)) return
  el.currentTime = Math.max(0, Math.min(el.duration, fraction * el.duration))
}

export function cycleVoiceRate() {
  const rate = player.rate === 1 ? 1.5 : player.rate === 1.5 ? 2 : 1
  if (audio) audio.playbackRate = rate
  emit({ rate })
}

export function stopVoice() { audio?.pause() }

function usePlayer() {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => player,
    () => player,
  )
}

/** Stable pseudo-waveform for voice notes that were sent without one. */
function fallbackWave(seed: string) {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) }
  return Array.from({ length: WAVEFORM_BARS }, (_, i) => {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5
    const wobble = (Math.abs(h) % 60) + 20
    return Math.round(wobble * (0.55 + 0.45 * Math.sin((i / WAVEFORM_BARS) * Math.PI)))
  })
}

export const clock = (value: number) => {
  const total = Math.max(0, Math.round(value))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function Waveform({ bars, progress = 0, mine, live = false, onSeek }: { bars: number[]; progress?: number; mine: boolean; live?: boolean; onSeek?: (fraction: number) => void }) {
  return <div
    className={`flex items-center gap-[2px] h-8 ${onSeek ? 'cursor-pointer' : ''}`}
    onClick={onSeek ? (event) => { const box = event.currentTarget.getBoundingClientRect(); onSeek((event.clientX - box.left) / box.width) } : undefined}
    role={onSeek ? 'slider' : undefined}
    aria-label={onSeek ? 'Seek voice message' : undefined}
    aria-valuenow={onSeek ? Math.round(progress * 100) : undefined}
  >
    {bars.map((value, index) => {
      const played = (index + 0.5) / bars.length <= progress
      const color = live ? 'bg-red-400' : mine ? (played ? 'bg-white' : 'bg-white/40') : (played ? 'bg-brand-600' : 'bg-brand-200')
      return <span key={index} className={`w-[3px] rounded-full ${color} ${live ? 'transition-[height] duration-100' : ''}`} style={{ height: `${Math.max(12, value)}%` }} />
    })}
  </div>
}

type VoiceMessageProps = {
  id: string
  url?: string | null
  duration?: number | null
  waveform?: number[] | null
  mine: boolean
  pending?: boolean
  /** Recipients: has someone (me) already listened? Senders: has anyone? */
  played: boolean
  attachmentType?: string | null
  onPlayed?: () => void
  onUnavailable?: () => void
}

/** Voice message bubble: play/pause, scrubbable waveform, time, speed. */
export function VoiceMessage({ id, url, duration, waveform, mine, pending, played, attachmentType, onPlayed, onUnavailable }: VoiceMessageProps) {
  const state = usePlayer()
  const active = state.id === id
  const total = (active && state.duration) || duration || 0
  const progress = active && total ? Math.min(1, state.current / total) : 0
  const bars = waveform?.length ? resampleLevels(waveform, WAVEFORM_BARS) : fallbackWave(id)
  const unplayedForMe = !mine && !played
  const webmOnSafari = typeof navigator !== 'undefined' && /webm|ogg/.test(attachmentType ?? '') && /^((?!chrome|android).)*safari/i.test(navigator.userAgent)

  return <div className="flex items-center gap-2.5 min-w-[240px] py-0.5">
    <button
      type="button"
      disabled={pending || !url}
      onClick={() => { if (url) toggleVoice(id, url, onPlayed); else onUnavailable?.() }}
      className={`relative w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 transition-transform active:scale-95 ${mine ? 'bg-white text-brand-700' : 'bg-brand-600 text-white'} disabled:opacity-60`}
      aria-label={active && state.playing ? 'Pause voice message' : 'Play voice message'}
    >
      {pending ? <span className={`w-4 h-4 rounded-full border-2 border-t-transparent animate-spin ${mine ? 'border-brand-700' : 'border-white'}`} />
        : active && state.playing ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
      {unplayedForMe && !active && <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-rose border-2 border-white" />}
    </button>
    <div className="flex-1 min-w-0">
      <Waveform bars={bars} progress={progress} mine={mine} onSeek={active ? (fraction) => seekVoice(id, fraction) : undefined} />
      <div className={`flex items-center justify-between text-[10px] tabular-nums ${mine ? 'text-white/75' : 'text-gray-500'}`}>
        <span>{active && (state.playing || state.current > 0) ? clock(state.current) : clock(total)}{active && state.error ? ` · ${state.error}` : webmOnSafari ? ' · may not play in Safari' : ''}</span>
        {active ? <button type="button" onClick={cycleVoiceRate} className={`font-semibold rounded px-1 ${mine ? 'bg-white/20' : 'bg-gray-100'}`} aria-label="Playback speed">{state.rate}×</button>
          : mine && played ? <span>Played</span> : null}
      </div>
    </div>
  </div>
}
