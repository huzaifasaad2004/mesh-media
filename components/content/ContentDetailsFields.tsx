'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { CONTENT_PLATFORMS, DELIVERABLE_LABEL, DELIVERABLE_TYPES, PLATFORM_LABEL } from '@/lib/deliverables'

/* Calendar + media details of a post (date, platform, deliverable type,
   media type, extra slides, thumbnail). Dates are entered in Dubai time. */

export type ContentDetails = {
  scheduled_for: string // datetime-local value, Dubai time ('' = not scheduled)
  platform: string
  deliverable_type: string
  media_type: string
  media_urls: string // one https link per line
  thumbnail_url: string
}

export const EMPTY_DETAILS: ContentDetails = { scheduled_for: '', platform: '', deliverable_type: '', media_type: '', media_urls: '', thumbnail_url: '' }

/** ISO → 'YYYY-MM-DDTHH:mm' in Dubai time (for <input type="datetime-local">). */
export function toDubaiLocal(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(new Date(iso).getTime() + 4 * 3600_000) // Dubai is UTC+4 all year
  return d.toISOString().slice(0, 16)
}

export function itemToDetails(item: { scheduled_for?: string | null; platform?: string | null; deliverable_type?: string | null; media_type?: string | null; media_urls?: unknown; thumbnail_url?: string | null }): ContentDetails {
  return {
    scheduled_for: toDubaiLocal(item.scheduled_for),
    platform: item.platform ?? '',
    deliverable_type: item.deliverable_type ?? '',
    media_type: item.media_type ?? '',
    media_urls: Array.isArray(item.media_urls) ? item.media_urls.filter((u) => typeof u === 'string').join('\n') : '',
    thumbnail_url: item.thumbnail_url ?? '',
  }
}

/** Body for the API. `onlyFilled` (new posts) leaves empty fields out entirely. */
export function detailsToBody(d: ContentDetails, onlyFilled = false) {
  const body: Record<string, unknown> = {
    scheduled_for: d.scheduled_for ? `${d.scheduled_for}:00+04:00` : null,
    platform: d.platform || null,
    deliverable_type: d.deliverable_type || null,
    media_type: d.media_type || null,
    media_urls: d.media_urls.split(/\s+/).map((u) => u.trim()).filter(Boolean),
    thumbnail_url: d.thumbnail_url.trim() || null,
  }
  if (onlyFilled) {
    for (const k of Object.keys(body)) {
      const v = body[k]
      if (v === null || (Array.isArray(v) && !v.length)) delete body[k]
    }
  }
  return body
}

export default function ContentDetailsFields({ value, onChange, compact = false }: { value: ContentDetails; onChange: (v: ContentDetails) => void; compact?: boolean }) {
  const set = (patch: Partial<ContentDetails>) => onChange({ ...value, ...patch })
  return (
    <div className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-2'} gap-3`}>
      <label><span className="label">Post date &amp; time <span className="text-taupe-500 font-normal">(Dubai)</span></span>
        <input className="input" type="datetime-local" value={value.scheduled_for} onChange={(e) => set({ scheduled_for: e.target.value })} />
      </label>
      <label><span className="label">Platform</span>
        <select className="input" value={value.platform} onChange={(e) => set({ platform: e.target.value })}>
          <option value="">—</option>
          {CONTENT_PLATFORMS.map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
        </select>
      </label>
      <label><span className="label">Counts toward package as</span>
        <select className="input" value={value.deliverable_type} onChange={(e) => set({ deliverable_type: e.target.value })}>
          <option value="">Doesn’t count</option>
          {DELIVERABLE_TYPES.map((t) => <option key={t} value={t}>{DELIVERABLE_LABEL[t].one}</option>)}
        </select>
      </label>
      <label><span className="label">Media</span>
        <select className="input" value={value.media_type} onChange={(e) => set({ media_type: e.target.value })}>
          <option value="">Work it out from the link</option>
          <option value="image">Image</option>
          <option value="video">Video</option>
          <option value="carousel">Carousel</option>
          <option value="text">Text only</option>
        </select>
      </label>
      <label className={compact ? '' : 'sm:col-span-2'}><span className="label">More slides <span className="text-taupe-500 font-normal">(carousel — one https link per line)</span></span>
        <textarea className="input" rows={2} value={value.media_urls} onChange={(e) => set({ media_urls: e.target.value })} placeholder="https://…" />
      </label>
      <label className={compact ? '' : 'sm:col-span-2'}><span className="label">Thumbnail / cover <span className="text-taupe-500 font-normal">(optional https link)</span></span>
        <input className="input" type="url" value={value.thumbnail_url} onChange={(e) => set({ thumbnail_url: e.target.value })} placeholder="https://…" />
      </label>
    </div>
  )
}

/** Staff editor inside the post modal — PATCHes /api/content-items/[id]. */
export function ContentDetailsEditor({ itemId, initial, onSaved }: { itemId: string; initial: ContentDetails; onSaved?: () => void }) {
  const toast = useToast()
  const [value, setValue] = useState(initial)
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const res = await fetch(`/api/content-items/${itemId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(detailsToBody(value)),
    })
    const body = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(body.error ?? 'Couldn’t save'); return }
    toast.success('Post details saved'); onSaved?.()
  }
  return (
    <div className="space-y-3">
      <ContentDetailsFields value={value} onChange={setValue} />
      <div className="flex justify-end">
        <button type="button" className="btn-primary btn-sm" onClick={save} disabled={saving}>{saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save details</button>
      </div>
    </div>
  )
}
