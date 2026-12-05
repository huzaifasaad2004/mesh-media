'use client'

import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ExternalLink, Film, ImageIcon, Loader2, Search, Sparkles } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { ClientSelect, ErrorBar, StudioHeader, send, useClients, useJson, useMe } from '@/components/studio/shared'
import { cn } from '@/lib/utils'

type Hit = {
  id: string; source: 'file' | 'content_item'; client_name: string | null; title: string | null; kind: 'image' | 'video' | null
  thumbnail_url: string | null; media_url: string | null; open_url: string; description: string | null
  scene: string | null; place: string | null; time_of_day: string | null; shot_type: string | null; people: string | null; brand: string | null
  tags: string[]; score: number
}
type Result = { hits: Hit[]; mode: 'semantic' | 'keyword' | 'recent'; counts: { tagged: number; skipped: number; errors: number } | null }

const EXAMPLES = ['Store front at night', 'Drone shot over the city', 'Close-up of food being plated', 'Team in the office', 'Product on a white background', 'Sunset by the sea']

export default function FindFootagePage() {
  const params = useSearchParams()
  const toast = useToast()
  const { clients } = useClients()
  const { canOps } = useMe()
  const [input, setInput] = useState(params?.get('q') ?? '')
  const [q, setQ] = useState(params?.get('q') ?? '')
  const [clientId, setClientId] = useState(params?.get('client') ?? '')
  const [kind, setKind] = useState<'' | 'image' | 'video'>('')
  const [open, setOpen] = useState<Hit | null>(null)
  const [indexing, setIndexing] = useState(false)
  const nudged = useRef(false)

  const url = `/api/footage?${new URLSearchParams({ q, ...(clientId ? { client_id: clientId } : {}), ...(kind ? { kind } : {}), limit: '36' })}`
  const { data, error, loading, reload } = useJson<Result>(url)

  // Tag a few new uploads in the background once per visit (the daily job does the rest).
  useEffect(() => {
    if (!canOps || nudged.current) return
    nudged.current = true
    if (sessionStorage.getItem('footage-nudged')) return
    sessionStorage.setItem('footage-nudged', '1')
    send<{ tagged: number }>('/api/footage/process', 'POST', {}).then((r) => { if (r.tagged) reload() }).catch(() => {})
  }, [canOps, reload])

  async function indexMore() {
    setIndexing(true)
    try {
      const r = await send<{ tagged: number; skipped: number; errors: number; remaining: number }>('/api/footage/process', 'POST', { limit: 5 })
      toast.success(r.tagged ? `${r.tagged} more indexed${r.remaining ? ` · about ${r.remaining} still waiting` : ''}` : r.remaining ? 'Nothing indexed this time — try again in a minute' : 'Everything is indexed')
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t index right now')
    } finally {
      setIndexing(false)
    }
  }

  const submit = (text: string) => { setInput(text); setQ(text.trim()) }
  const hits = data?.hits ?? []
  const counts = data?.counts

  return (
    <div>
      <StudioHeader
        title="Find footage"
        subtitle="Describe the shot you need — place, subject, time of day, drone or close-up — and Aether finds it in client files and content."
        actions={canOps ? <button className="btn-secondary btn-sm" onClick={indexMore} disabled={indexing}>{indexing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Index more now</button> : undefined}
      />

      <form className="card mb-4 p-3" onSubmit={(e) => { e.preventDefault(); submit(input) }}>
        <div className="flex flex-col gap-2 md:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-taupe-500" />
            <input className="input !pl-9" value={input} onChange={(e) => setInput(e.target.value)} placeholder="e.g. the Moise store at night, drone shot" aria-label="Describe the footage" />
          </div>
          <ClientSelect clients={clients} value={clientId} onChange={setClientId} placeholder="All clients" className="md:!w-56" />
          <div className="flex gap-1 rounded-lg bg-paper-100 p-1" role="group" aria-label="Media type">
            {([['', 'All'], ['image', 'Photos'], ['video', 'Videos']] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setKind(k)} aria-pressed={kind === k}
                className={cn('rounded-md px-3 py-1.5 text-xs font-medium', kind === k ? 'bg-white text-ink shadow-sm' : 'text-taupe-600')}>{label}</button>
            ))}
          </div>
          <button className="btn-primary" type="submit">Search</button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {EXAMPLES.map((x) => <button key={x} type="button" className="rounded-full bg-paper-100 px-2.5 py-1 text-[11px] text-umber-700 hover:bg-paper-200" onClick={() => submit(x)}>{x}</button>)}
        </div>
      </form>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-taupe-500">
        <span>
          {q ? (loading ? 'Searching…' : `${hits.length} match${hits.length === 1 ? '' : 'es'}${data?.mode === 'keyword' ? ' · word match (meaning search unavailable)' : ''}`) : 'Recently indexed'}
        </span>
        {counts && <span>{counts.tagged.toLocaleString()} photos & videos indexed{counts.skipped ? ` · ${counts.skipped} links can’t be read (Drive / Dropbox)` : ''}</span>}
      </div>

      {error && <ErrorBar message={error} onRetry={reload} />}

      {loading && !data ? (
        <Grid>{Array.from({ length: 12 }, (_, i) => <div key={i} className="aspect-square animate-pulse rounded-xl bg-paper-100" />)}</Grid>
      ) : hits.length === 0 ? (
        <div className="card">
          <EmptyState icon={Film} title={q ? 'No footage matches that' : 'Nothing indexed yet'}
            helper={q ? 'Try fewer words, or describe the place or shot type differently.' : 'New photos and videos uploaded to client files and content are tagged automatically every night.'}
            action={!q && canOps ? <button className="btn-primary btn-sm" onClick={indexMore} disabled={indexing}>Index some now</button> : undefined} />
        </div>
      ) : (
        <Grid>
          {hits.map((h) => (
            <button key={h.id} onClick={() => setOpen(h)} className={cn('group relative overflow-hidden rounded-xl border border-sand-300 bg-paper-100 text-left transition-opacity', loading && 'opacity-60')}>
              <Thumb hit={h} className="aspect-square w-full object-cover transition-transform group-hover:scale-[1.03]" />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-2 pt-6">
                <p className="truncate text-xs font-medium text-white">{h.title ?? h.description ?? 'Untitled'}</p>
                <p className="truncate text-[10px] text-white/80">{[h.client_name, h.shot_type, h.time_of_day].filter(Boolean).join(' · ')}</p>
              </div>
              {h.kind === 'video' && <span className="absolute right-2 top-2 rounded-full bg-black/60 p-1"><Film className="h-3 w-3 text-white" /></span>}
            </button>
          ))}
        </Grid>
      )}

      {open && (
        <Modal isOpen onClose={() => setOpen(null)} title={open.title ?? 'Footage'} size="xl">
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl bg-black">
              {open.kind === 'video' && open.media_url && /\.(mp4|mov|webm|m4v)(\?|$)/i.test(open.media_url)
                ? <video src={open.media_url} poster={open.thumbnail_url ?? undefined} controls playsInline className="max-h-[60vh] w-full" />
                : <Thumb hit={open} className="max-h-[60vh] w-full object-contain" />}
            </div>
            {open.description && <p className="text-sm text-umber-700">{open.description}</p>}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
              {([['Client', open.client_name], ['Shot', open.shot_type], ['Time', open.time_of_day], ['Place', open.place], ['Scene', open.scene], ['People', open.people], ['Brand', open.brand]] as const)
                .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-taupe-500">{k}</dt><dd className="text-ink">{v}</dd></div>)}
            </dl>
            {open.tags.length > 0 && <div className="flex flex-wrap gap-1">{open.tags.map((t) => <button key={t} className="badge bg-paper-100 text-umber-700 hover:bg-paper-200" onClick={() => { setOpen(null); submit(t) }}>{t}</button>)}</div>}
            <div className="flex justify-end">
              <a href={open.open_url} target={open.source === 'file' ? '_blank' : undefined} rel="noreferrer" className="btn-primary btn-sm">
                <ExternalLink className="h-3.5 w-3.5" /> {open.source === 'file' ? 'Open file' : 'Open content item'}
              </a>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">{children}</div>
}

function Thumb({ hit, className }: { hit: Hit; className?: string }) {
  const [broken, setBroken] = useState(false)
  const src = hit.thumbnail_url ?? (hit.kind === 'image' ? hit.media_url : null)
  if (!src || broken) {
    return (
      <div className={cn('flex items-center justify-center bg-paper-200 text-taupe-500', className)}>
        {hit.kind === 'video' ? <Film className="h-8 w-8" /> : <ImageIcon className="h-8 w-8" />}
      </div>
    )
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={hit.description ?? hit.title ?? ''} loading="lazy" className={className} onError={() => setBroken(true)} />
}
