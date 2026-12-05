'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Clapperboard, Loader2 } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { createClient } from '@/lib/supabase/client'
import type { RecapData } from '@/lib/recapReels'
import { DURATION, FPS, H, W, drawRecap, loadRecapAssets, type RecapAssets } from './scene'
import { renderEngine, renderVideo } from './render'

type Phase = 'loading' | 'ready' | 'rendering' | 'uploading' | 'done' | 'error'

/**
 * "Generate recap reel": gathers the month, draws the 30-second reel in this
 * browser, uploads it to private storage and saves it as a draft for review.
 * Nothing reaches the client until someone presses "Share with client".
 */
export default function RecapGenerator({
  clientId, clientName, month, monthLabel, onClose, onSaved,
}: {
  clientId: string
  clientName: string
  month: string
  monthLabel: string
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const assetsRef = useRef<RecapAssets | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [step, setStep] = useState('Gathering this month’s work…')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<{ used: number; skipped: number; engine: 'webcodecs' | 'mediarecorder' | null } | null>(null)
  const [result, setResult] = useState<string | null>(null)

  const paint = useCallback((t: number) => {
    const ctx = canvasRef.current?.getContext('2d')
    if (ctx && assetsRef.current) drawRecap(ctx, t, assetsRef.current)
  }, [])

  // Load data + media, then show a still from the montage.
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const res = await fetch(`/api/recap-reels/data?client_id=${clientId}&month=${month}`, { cache: 'no-store' })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(json.error ?? 'Couldn’t load this month')
        const data = json as RecapData
        setStep(data.media.length ? `Loading ${Math.min(6, data.media.length)} highlights…` : 'Preparing…')
        const assets = await loadRecapAssets(data, (done, total) => { if (alive) setProgress(total ? done / total : 1) })
        if (!alive) return
        assetsRef.current = assets
        const engine = await renderEngine(W, H, FPS)
        setInfo({ used: assets.media.length, skipped: assets.skipped, engine })
        setProgress(0)
        setPhase('ready')
        requestAnimationFrame(() => paint(assets.media.length ? 9 : 1.6))
      } catch (e) {
        if (!alive) return
        setError(e instanceof Error ? e.message : 'Something went wrong')
        setPhase('error')
      }
    })()
    return () => { alive = false; abortRef.current?.abort() }
  }, [clientId, month, paint])

  // Free the preview video's memory when we're done.
  useEffect(() => () => { if (result) URL.revokeObjectURL(result) }, [result])

  async function generate() {
    const canvas = canvasRef.current
    const assets = assetsRef.current
    if (!canvas || !assets) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setError(null)
    setPhase('rendering')
    setProgress(0)
    try {
      const out = await renderVideo({ canvas, draw: paint, duration: DURATION, fps: FPS, onProgress: setProgress, signal: ctrl.signal })
      setPhase('uploading')
      setStep('Uploading…')

      const up = await fetch('/api/recap-reels/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, month, mime_type: out.mime }),
      })
      const slot = await up.json().catch(() => ({}))
      if (!up.ok) throw new Error(slot.error ?? 'Couldn’t start the upload')
      const { error: upErr } = await createClient().storage.from(slot.bucket).uploadToSignedUrl(slot.path, slot.token, out.blob, { contentType: out.mime })
      if (upErr) throw new Error(upErr.message)

      const s = assets.data.stats
      const save = await fetch('/api/recap-reels', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: clientId, month, path: slot.path, mime_type: out.mime, size_bytes: out.blob.size,
          duration_seconds: DURATION, width: W, height: H,
          summary: {
            delivered: s.delivered, planned: s.planned, in_package: s.in_package, approved: s.approved, first_time: s.first_time,
            reach: s.ads?.reach ?? null, leads: s.ads?.leads ?? null, impressions: s.ads?.impressions ?? null,
            highlights: assets.media.length, skipped: info?.skipped ?? 0, engine: out.engine,
          },
        }),
      })
      const saved = await save.json().catch(() => ({}))
      if (!save.ok) throw new Error(saved.error ?? 'Couldn’t save the reel')

      setResult(URL.createObjectURL(out.blob))
      setPhase('done')
      toast.success('Recap reel saved as a draft')
      onSaved()
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') { setPhase('ready'); return }
      setError(e instanceof Error ? e.message : 'Something went wrong')
      setPhase('error')
    } finally {
      abortRef.current = null
    }
  }

  const busy = phase === 'rendering' || phase === 'uploading'
  const close = () => {
    if (busy && !window.confirm('Stop making this reel?')) return
    abortRef.current?.abort()
    onClose()
  }

  return (
    <Modal isOpen onClose={close} title={`Recap reel · ${clientName}`} size="xl">
      <div className="grid gap-6 sm:grid-cols-[minmax(0,240px)_1fr]">
        <div className="mx-auto w-full max-w-[240px]">
          <div className="relative overflow-hidden rounded-2xl bg-[#0E0B09] shadow-lg ring-1 ring-black/5" style={{ aspectRatio: '9 / 16' }}>
            {phase === 'done' && result ? (
              <video src={result} className="h-full w-full object-cover" controls autoPlay muted loop playsInline />
            ) : (
              <canvas ref={canvasRef} width={W} height={H} className="h-full w-full" aria-label="Reel preview" />
            )}
            {phase === 'loading' ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-paper-100">
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
              </div>
            ) : null}
          </div>
          <p className="mt-2 text-center text-xs text-taupe-500">1080 × 1920 · {DURATION}s · silent</p>
        </div>

        <div className="min-w-0 space-y-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-brand-600">{monthLabel}</p>
            <h3 className="font-display text-3xl text-ink">{clientName}</h3>
          </div>

          {phase === 'loading' ? (
            <div className="space-y-2">
              <p className="text-sm text-taupe-600">{step}</p>
              <Bar value={progress} />
            </div>
          ) : null}

          {info && phase !== 'loading' ? (
            <ul className="space-y-1 text-sm text-taupe-700">
              <li>{info.used ? `${info.used} highlight${info.used === 1 ? '' : 's'} from this month’s approved content` : 'No pictures we can use — the reel shows the numbers instead'}</li>
              {info.skipped ? <li className="text-taupe-500">{info.skipped} item{info.skipped === 1 ? '' : 's'} skipped (hosted somewhere that doesn’t allow it)</li> : null}
            </ul>
          ) : null}

          {phase === 'ready' ? (
            <div className="space-y-3">
              {info?.engine === 'mediarecorder' ? (
                <p className="flex gap-2 rounded-lg bg-orange-50 p-3 text-sm text-orange-700">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  This browser records in real time — keep this tab open and in front for about 30 seconds.
                </p>
              ) : null}
              {info?.engine === null ? (
                <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">This browser can’t make videos. Please use Chrome, Edge or Safari on a computer.</p>
              ) : (
                <button type="button" className="btn-primary" onClick={generate}>
                  <Clapperboard className="h-4 w-4" /> Generate recap reel
                </button>
              )}
              <p className="text-xs text-taupe-500">Made in your browser for free. It’s saved as a draft — the client sees nothing until you share it.</p>
            </div>
          ) : null}

          {busy ? (
            <div className="space-y-2">
              <p className="text-sm text-taupe-700">{phase === 'rendering' ? `Making the video… ${Math.round(progress * 100)}%` : step}</p>
              <Bar value={phase === 'uploading' ? 1 : progress} pulse={phase === 'uploading'} />
              {phase === 'rendering' ? <button type="button" className="btn-secondary btn-sm" onClick={() => abortRef.current?.abort()}>Cancel</button> : null}
            </div>
          ) : null}

          {phase === 'done' ? (
            <div className="space-y-3">
              <p className="flex items-center gap-2 text-sm text-green-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Saved as a draft. Watch it, then share it with the client from the list.</p>
              <button type="button" className="btn-secondary" onClick={onClose}>Done</button>
            </div>
          ) : null}

          {phase === 'error' ? (
            <div className="space-y-3">
              <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>
              {assetsRef.current ? <button type="button" className="btn-secondary" onClick={() => setPhase('ready')}>Try again</button> : null}
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}

function Bar({ value, pulse }: { value: number; pulse?: boolean }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-paper-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <div className={`h-full rounded-full bg-brand-600 transition-[width] duration-200 ${pulse ? 'animate-pulse' : ''}`} style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </div>
  )
}
