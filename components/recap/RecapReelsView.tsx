'use client'

import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Clapperboard, Download, Play, Send, Trash2, Undo2 } from 'lucide-react'
import EmptyState from '@/components/ui/EmptyState'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import RecapGenerator from './RecapGenerator'

type Reel = { id: string; status: 'draft' | 'shared'; mime_type: string; size_bytes: number | null; updated_at: string; shared_at: string | null }
type Row = { id: string; name: string; status: string; approved: number; reel: Reel | null }
type ListData = { month: string; this_month: string; clients: Row[]; can: { generate: boolean; share: boolean } }

const monthLabel = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const shift = (m: string, d: number) => {
  const [y, mo] = m.split('-').map(Number)
  const dt = new Date(Date.UTC(y, mo - 1 + d, 1))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
}
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Dubai' })
const mb = (n: number | null) => (n ? `${(n / 1_048_576).toFixed(1)} MB` : '')

/** Month-end recap reels: one 30-second video per client, made in the browser. */
export default function RecapReelsView({ initialMonth }: { initialMonth?: string }) {
  const toast = useToast()
  const [month, setMonth] = useState<string | undefined>(initialMonth)
  const [data, setData] = useState<ListData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [making, setMaking] = useState<Row | null>(null)
  const [watching, setWatching] = useState<Row | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/recap-reels${month ? `?month=${month}` : ''}`, { cache: 'no-store' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Couldn’t load')
      setData(body)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load')
    } finally {
      setLoading(false)
    }
  }, [month])
  useEffect(() => { load() }, [load])

  const go = (m: string) => {
    setMonth(m)
    const url = new URL(window.location.href)
    url.searchParams.set('month', m)
    window.history.replaceState(null, '', url.toString())
  }

  const current = data?.month ?? month
  const made = data?.clients.filter((c) => c.reel).length ?? 0
  const shared = data?.clients.filter((c) => c.reel?.status === 'shared').length ?? 0

  return (
    <div>
      <div className="page-header flex-wrap gap-3">
        <div>
          <h1>Recap reels</h1>
          <p className="mt-0.5 text-sm text-taupe-600">A 30-second month-in-review video for each client — made free in your browser.</p>
        </div>
        {current ? (
          <div className="flex items-center gap-1 rounded-xl border border-sand-300 bg-white p-1">
            <button type="button" className="rounded-lg p-1.5 text-taupe-600 hover:bg-paper-100" aria-label="Previous month" onClick={() => go(shift(current, -1))}><ChevronLeft className="h-4 w-4" /></button>
            <span className="min-w-[8.5rem] text-center text-sm font-medium text-ink">{monthLabel(current)}</span>
            <button type="button" className="rounded-lg p-1.5 text-taupe-600 hover:bg-paper-100 disabled:opacity-30" aria-label="Next month"
              disabled={!data || current >= data.this_month} onClick={() => go(shift(current, 1))}><ChevronRight className="h-4 w-4" /></button>
          </div>
        ) : null}
      </div>

      {data && data.clients.length ? (
        <p className="mb-4 text-sm text-taupe-600">
          <span className="font-medium text-ink">{made}</span> of {data.clients.length} made · <span className="font-medium text-ink">{shared}</span> shared with clients
          {data.month === data.this_month ? ' · this month isn’t over yet' : ''}
        </p>
      ) : null}

      {loading && !data ? (
        <div className="card divide-y divide-sand-200">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 p-4">
              <div className="h-4 w-40 animate-pulse rounded bg-paper-100" />
              <div className="ml-auto h-8 w-28 animate-pulse rounded-lg bg-paper-100" />
            </div>
          ))}
        </div>
      ) : error && !data ? (
        <div className="card flex items-center justify-between gap-3 p-5 text-sm">
          <span className="text-taupe-600">{error}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      ) : data && !data.clients.length ? (
        <div className="card">
          <EmptyState icon={Clapperboard} title="No clients for this month" helper="Active clients and anyone with approved content that month show up here." />
        </div>
      ) : data ? (
        <div className={`card divide-y divide-sand-200 ${loading ? 'opacity-60' : ''}`}>
          {data.clients.map((c) => (
            <div key={c.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-ink">{c.name}</p>
                <p className="text-xs text-taupe-500">
                  {c.approved} approved post{c.approved === 1 ? '' : 's'}
                  {c.reel ? ` · ${c.reel.status === 'shared' && c.reel.shared_at ? `shared ${day(c.reel.shared_at)}` : `draft from ${day(c.reel.updated_at)}`}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {c.reel ? (
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${c.reel.status === 'shared' ? 'bg-green-50 text-green-700' : 'bg-paper-100 text-taupe-600'}`}>
                    {c.reel.status === 'shared' ? 'Shared' : 'Draft'}
                  </span>
                ) : null}
                {c.reel ? (
                  <button type="button" className="btn-secondary btn-sm" onClick={() => setWatching(c)}><Play className="h-3.5 w-3.5" /> Watch</button>
                ) : null}
                {data.can.generate ? (
                  <button type="button" className={c.reel ? 'btn-secondary btn-sm' : 'btn-primary btn-sm'} onClick={() => setMaking(c)}>
                    <Clapperboard className="h-3.5 w-3.5" /> {c.reel ? 'Make again' : 'Generate recap reel'}
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {making && data ? (
        <RecapGenerator clientId={making.id} clientName={making.name} month={data.month} monthLabel={monthLabel(data.month)}
          onClose={() => setMaking(null)} onSaved={load} />
      ) : null}
      {watching?.reel && data ? (
        <ReelViewer row={watching} canShare={data.can.share} monthLabel={monthLabel(data.month)}
          onClose={() => setWatching(null)}
          onChanged={(msg) => { toast.success(msg); setWatching(null); load() }}
          onError={(msg) => toast.error(msg)} />
      ) : null}
    </div>
  )
}

function ReelViewer({ row, canShare, monthLabel, onClose, onChanged, onError }: {
  row: Row; canShare: boolean; monthLabel: string; onClose: () => void; onChanged: (msg: string) => void; onError: (msg: string) => void
}) {
  const reel = row.reel!
  const [urls, setUrls] = useState<{ url: string; download_url: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    fetch(`/api/recap-reels/${reel.id}`, { cache: 'no-store' })
      .then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error ?? 'Couldn’t load'); return b })
      .then((b) => { if (alive) setUrls({ url: b.url, download_url: b.download_url }) })
      .catch((e) => onError(e instanceof Error ? e.message : 'Couldn’t load'))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per reel
  }, [reel.id])

  const act = async (method: 'PATCH' | 'DELETE', body?: object) => {
    setBusy(true)
    try {
      const res = await fetch(`/api/recap-reels/${reel.id}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      const b = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(b.error ?? 'Something went wrong')
      onChanged(method === 'DELETE' ? 'Reel deleted' : (body as any)?.action === 'share' ? `Shared with ${row.name}` : 'Hidden from the client again')
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal isOpen onClose={onClose} title={`${row.name} · ${monthLabel}`} size="xl">
      <div className="grid gap-6 sm:grid-cols-[minmax(0,260px)_1fr]">
        <div className="mx-auto w-full max-w-[260px] overflow-hidden rounded-2xl bg-[#0E0B09] shadow-lg" style={{ aspectRatio: '9 / 16' }}>
          {urls ? <video src={urls.url} className="h-full w-full object-cover" controls autoPlay muted loop playsInline /> : <div className="h-full w-full animate-pulse bg-[#1a1512]" />}
        </div>
        <div className="space-y-4">
          <div>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${reel.status === 'shared' ? 'bg-green-50 text-green-700' : 'bg-paper-100 text-taupe-600'}`}>
              {reel.status === 'shared' ? 'Shared with client' : 'Draft — only the team can see it'}
            </span>
            <p className="mt-2 text-xs text-taupe-500">{reel.mime_type === 'video/mp4' ? 'MP4' : 'WebM'} {mb(reel.size_bytes) ? `· ${mb(reel.size_bytes)}` : ''}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canShare && reel.status !== 'shared' ? (
              <button type="button" className="btn-primary" disabled={busy} onClick={() => act('PATCH', { action: 'share' })}><Send className="h-4 w-4" /> Share with client</button>
            ) : null}
            {canShare && reel.status === 'shared' ? (
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => act('PATCH', { action: 'unshare' })}><Undo2 className="h-4 w-4" /> Hide from client</button>
            ) : null}
            {urls ? <a className="btn-secondary" href={urls.download_url}><Download className="h-4 w-4" /> Download</a> : null}
          </div>
          {canShare && reel.status !== 'shared' ? (
            <p className="text-xs text-taupe-500">Sharing puts it in {row.name}’s portal and app with download and share buttons, and lets them know.</p>
          ) : null}
          {!canShare ? <p className="text-xs text-taupe-500">A manager shares reels with clients.</p> : null}
          {canShare ? (
            <button type="button" className="inline-flex items-center gap-1.5 text-xs text-red-600 hover:underline" disabled={busy}
              onClick={() => { if (confirm('Delete this reel? You can make it again any time.')) act('DELETE') }}>
              <Trash2 className="h-3.5 w-3.5" /> Delete reel
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
