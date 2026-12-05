'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Clapperboard, Download, Loader2, Play, Share2 } from 'lucide-react'
import { DISPLAY, Eyebrow, HERO_BG } from './ui'

type Reel = {
  id: string
  month: string
  month_label: string
  mime_type: string
  size_bytes: number | null
  summary: { delivered?: number; reach?: number | null; leads?: number | null }
  shared_at: string | null
  url: string | null
  download_url: string | null
}

function useReels() {
  const [reels, setReels] = useState<Reel[] | null>(null)
  const [company, setCompany] = useState('')
  const [error, setError] = useState(false)
  useEffect(() => {
    fetch('/api/portal/recap-reels', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((b) => { setReels(b.reels ?? []); setCompany(b.company ?? '') })
      .catch(() => { setReels([]); setError(true) })
  }, [])
  return { reels, company, error }
}

/** Share the video file itself where the device allows it (phones), else download. */
async function shareReel(r: Reel, company: string) {
  const title = `${company} · ${r.month_label} recap`
  if (r.url && typeof navigator !== 'undefined' && 'share' in navigator) {
    try {
      const blob = await fetch(r.url).then((x) => x.blob())
      const ext = r.mime_type === 'video/mp4' ? 'mp4' : 'webm'
      const file = new File([blob], `${title.replace(/[^\w ·-]+/g, '')}.${ext}`, { type: r.mime_type })
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title })
        return
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return // they closed the share sheet
    }
  }
  if (r.download_url) window.location.href = r.download_url
}

function ReelActions({ r, company, compact }: { r: Reel; company: string; compact?: boolean }) {
  const [sharing, setSharing] = useState(false)
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className={compact ? 'btn-secondary btn-sm' : 'btn-primary'} disabled={sharing}
        onClick={async () => { setSharing(true); try { await shareReel(r, company) } finally { setSharing(false) } }}>
        {sharing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />} Share
      </button>
      {r.download_url ? <a className={compact ? 'btn-secondary btn-sm' : 'btn-secondary'} href={r.download_url}><Download className="h-4 w-4" /> Download</a> : null}
    </div>
  )
}

/** Portal home: the latest recap reel, if one has been shared. Hides itself otherwise. */
export function PortalRecapSummary() {
  const { reels } = useReels()
  const latest = reels?.[0]
  if (!latest) return null
  return (
    <Link href="/portal/recaps" className="flex items-center gap-4 overflow-hidden rounded-2xl p-4 text-white shadow-sm transition-transform hover:-translate-y-0.5" style={{ background: HERO_BG }}>
      <div className="relative h-24 w-[54px] shrink-0 overflow-hidden rounded-lg bg-black/30 ring-1 ring-white/20">
        {latest.url ? <video src={`${latest.url}#t=8`} className="h-full w-full object-cover" muted playsInline preload="metadata" /> : null}
        <div className="absolute inset-0 flex items-center justify-center"><Play className="h-5 w-5 fill-white text-white" aria-hidden="true" /></div>
      </div>
      <div className="min-w-0">
        <Eyebrow light>Your monthly recap</Eyebrow>
        <p className="text-2xl leading-tight" style={DISPLAY}>{latest.month_label} in 30 seconds</p>
        <p className="mt-0.5 text-xs text-white/75">Watch, download or share it →</p>
      </div>
    </Link>
  )
}

/** /portal/recaps — every shared recap reel, newest first. */
export function PortalRecapList() {
  const { reels, company, error } = useReels()
  if (!reels) {
    return (
      <div className="grid gap-6 md:grid-cols-[300px_1fr]">
        <div className="aspect-[9/16] animate-pulse rounded-2xl bg-paper-100" />
        <div className="space-y-3"><div className="h-8 w-48 animate-pulse rounded bg-paper-100" /><div className="h-4 w-64 animate-pulse rounded bg-paper-100" /></div>
      </div>
    )
  }
  if (!reels.length) {
    return (
      <div className="card px-5 py-14 text-center">
        <Clapperboard className="mx-auto h-8 w-8 text-brand-600" aria-hidden="true" />
        <h2 className="mt-3 text-2xl text-ink" style={DISPLAY}>{error ? 'Couldn’t load your recaps' : 'No recaps yet'}</h2>
        <p className="mt-1 text-sm text-taupe-600">{error ? 'Please refresh the page in a moment.' : 'At the end of each month your team sends a 30-second video of the month’s work. It will appear here.'}</p>
      </div>
    )
  }
  const [latest, ...older] = reels
  return (
    <div className="space-y-10">
      <div className="grid items-start gap-6 md:grid-cols-[300px_1fr]">
        <div className="mx-auto w-full max-w-[300px] overflow-hidden rounded-2xl bg-[#0E0B09] shadow-lg" style={{ aspectRatio: '9 / 16' }}>
          {latest.url ? <video src={latest.url} className="h-full w-full object-cover" controls playsInline preload="metadata" /> : null}
        </div>
        <div className="space-y-4">
          <div>
            <Eyebrow>Latest</Eyebrow>
            <h2 className="text-4xl text-ink" style={DISPLAY}>{latest.month_label}</h2>
            <SummaryLine r={latest} />
          </div>
          <ReelActions r={latest} company={company} />
          <p className="text-xs text-taupe-500">Made for you by the Mesh Media team. Post it, send it on WhatsApp, or keep it for your records.</p>
        </div>
      </div>
      {older.length ? (
        <div>
          <p className="section-title">Earlier months</p>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {older.map((r) => (
              <div key={r.id} className="space-y-2">
                <div className="overflow-hidden rounded-xl bg-[#0E0B09]" style={{ aspectRatio: '9 / 16' }}>
                  {r.url ? <video src={r.url} className="h-full w-full object-cover" controls playsInline preload="none" /> : null}
                </div>
                <p className="text-lg text-ink" style={DISPLAY}>{r.month_label}</p>
                <ReelActions r={r} company={company} compact />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function SummaryLine({ r }: { r: Reel }) {
  const bits = [
    r.summary.delivered ? `${r.summary.delivered} pieces delivered` : null,
    r.summary.reach ? `${Intl.NumberFormat('en', { notation: 'compact' }).format(r.summary.reach)} reached` : null,
    r.summary.leads ? `${r.summary.leads} leads` : null,
  ].filter(Boolean)
  return bits.length ? <p className="mt-1 text-sm text-taupe-600">{bits.join(' · ')}</p> : null
}
