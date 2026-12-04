'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Mic input for Aether. Uses the browser's built-in speech recognition
 * (Chrome, Edge, Safari) when it's there — free and instant. Otherwise
 * (Firefox, or if the browser's speech service fails) it records a short clip
 * and sends it to /api/ai/transcribe, which uses this repo's free-tier
 * Gemini key. Either way the final text goes to onFinal().
 */

export type VoiceState = 'idle' | 'listening' | 'recording' | 'transcribing'

const MAX_RECORD_MS = 60_000

function speechRecognitionCtor(): any {
  if (typeof window === 'undefined') return null
  const w = window as any
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

function canRecord() {
  return typeof window !== 'undefined' && typeof (window as any).MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

export function useVoiceInput(opts: { onFinal: (text: string) => void; onInterim?: (text: string) => void; onError?: (message: string) => void }) {
  const [state, setState] = useState<VoiceState>('idle')
  const [supported, setSupported] = useState(false)
  const recRef = useRef<any>(null)
  const mediaRef = useRef<MediaRecorder | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const forceRecorder = useRef(false)
  const cb = useRef(opts)
  useEffect(() => { cb.current = opts })

  useEffect(() => { setSupported(!!speechRecognitionCtor() || canRecord()) }, [])

  const startRecorder = useCallback(async () => {
    if (!canRecord()) { cb.current.onError?.('Voice input isn’t supported in this browser.'); setState('idle'); return }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      cb.current.onError?.('Microphone access was blocked — allow it in the browser’s site settings.')
      setState('idle')
      return
    }
    const MR = (window as any).MediaRecorder as typeof MediaRecorder
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MR.isTypeSupported?.(t)) ?? ''
    const rec = new MR(stream, mime ? { mimeType: mime } : undefined)
    const chunks: BlobPart[] = []
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop())
      if (timerRef.current) clearTimeout(timerRef.current)
      const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' })
      if (blob.size < 1200) { setState('idle'); return } // a tap, not speech
      setState('transcribing')
      try {
        const form = new FormData()
        form.append('audio', blob, blob.type.includes('mp4') ? 'voice.m4a' : 'voice.webm')
        const res = await fetch('/api/ai/transcribe', { method: 'POST', body: form })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? 'Couldn’t transcribe that')
        const text = String(data.text ?? '').trim()
        if (text) cb.current.onFinal(text)
        else cb.current.onError?.('I didn’t catch that — try again.')
      } catch (e: any) {
        cb.current.onError?.(e.message)
      } finally {
        setState('idle')
      }
    }
    mediaRef.current = rec
    rec.start()
    setState('recording')
    timerRef.current = setTimeout(() => { if (rec.state === 'recording') rec.stop() }, MAX_RECORD_MS)
  }, [])

  const start = useCallback(() => {
    const SR = speechRecognitionCtor()
    if (!SR || forceRecorder.current) { void startRecorder(); return }
    const rec = new SR()
    rec.lang = navigator.language || 'en-US'
    rec.interimResults = true
    rec.continuous = false
    rec.maxAlternatives = 1
    let finalText = ''
    let fellBack = false
    rec.onresult = (e: any) => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText += r[0].transcript
        else interim += r[0].transcript
      }
      cb.current.onInterim?.((finalText + interim).trim())
    }
    rec.onerror = (e: any) => {
      // Some browsers expose the API but their speech service is unreachable —
      // fall back to recording + server transcription from now on.
      if (['network', 'service-not-allowed', 'language-not-supported'].includes(e.error) && canRecord()) {
        forceRecorder.current = true
        fellBack = true
        void startRecorder()
      } else if (e.error === 'not-allowed') {
        cb.current.onError?.('Microphone access was blocked — allow it in the browser’s site settings.')
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        cb.current.onError?.(`Voice input error: ${e.error}`)
      }
    }
    rec.onend = () => {
      recRef.current = null
      if (fellBack) return
      setState('idle')
      const text = finalText.trim()
      if (text) cb.current.onFinal(text)
    }
    recRef.current = rec
    setState('listening')
    try { rec.start() } catch { setState('idle') }
  }, [startRecorder])

  const stop = useCallback(() => {
    if (recRef.current) { try { recRef.current.stop() } catch { /* already stopped */ } }
    if (mediaRef.current && mediaRef.current.state === 'recording') mediaRef.current.stop()
  }, [])

  useEffect(() => () => {
    try { recRef.current?.abort?.() } catch { /* noop */ }
    if (mediaRef.current?.state === 'recording') mediaRef.current.stop()
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  return { state, supported, start, stop, active: state !== 'idle' }
}
