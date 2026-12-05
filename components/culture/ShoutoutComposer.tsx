'use client'

import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/lib/utils'
import { Avatar, send, type Person } from './shared'

const DEFAULT_TAGS: Record<string, string> = {
  above_beyond: 'Above & beyond', team_player: 'Team player', client_hero: 'Client hero',
  creative_spark: 'Creative spark', fast_mover: 'Fast mover', detail: 'Eye for detail',
}

/** "Give a shout-out": pick a teammate, an optional value, a short note. */
export default function ShoutoutComposer({
  open, onClose, people, tags, onSent, initialTo,
}: {
  open: boolean
  onClose: () => void
  people: Person[]
  tags?: Record<string, string>
  onSent?: () => void
  initialTo?: string
}) {
  const toast = useToast()
  const [to, setTo] = useState<string>(initialTo ?? '')
  const [tag, setTag] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? people.filter((p) => p.name.toLowerCase().includes(q)) : people
  }, [people, query])
  const picked = people.find((p) => p.id === to)

  const submit = async () => {
    if (!to) return toast.error('Choose who it’s for')
    if (!note.trim()) return toast.error('Add a short note')
    setSaving(true)
    try {
      await send('/api/culture/shoutouts', 'POST', { to_user: to, note: note.trim(), value_tag: tag })
      toast.success(`Shout-out sent to ${picked?.name.split(' ')[0] ?? 'them'}`)
      setNote(''); setTag(null); setTo(''); setQuery('')
      onSent?.()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t send')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal isOpen={open} onClose={onClose} title="Give a shout-out" size="md">
      <div className="space-y-4">
        <div>
          <label className="label">Who for?</label>
          {picked ? (
            <div className="flex items-center gap-3 rounded-lg border border-sand-300 bg-paper-50 px-3 py-2">
              <Avatar name={picked.name} url={picked.avatar_url} size={32} />
              <span className="flex-1 text-sm font-medium text-ink">{picked.name}</span>
              <button type="button" className="text-xs text-brand-600 hover:underline" onClick={() => setTo('')}>Change</button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-taupe-500" />
                <input className="input pl-9" placeholder="Search the team" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
              </div>
              <div className="mt-2 grid max-h-52 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
                {shown.map((p) => (
                  <button key={p.id} type="button" onClick={() => setTo(p.id)}
                    className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-ink hover:bg-paper-100" style={{ minHeight: 44 }}>
                    <Avatar name={p.name} url={p.avatar_url} size={28} />
                    <span className="truncate">{p.name}</span>
                  </button>
                ))}
                {!shown.length && <p className="px-2 py-3 text-sm text-taupe-500">No one matches.</p>}
              </div>
            </>
          )}
        </div>

        <div>
          <label className="label">For being… <span className="font-normal text-taupe-500">(optional)</span></label>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(tags ?? DEFAULT_TAGS).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTag(tag === k ? null : k)}
                className={cn('rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  tag === k ? 'border-brand-600 bg-brand-600 text-paper-100' : 'border-sand-300 text-umber-700 hover:border-brand-300')}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="label" htmlFor="shoutout-note">Your note</label>
          <textarea id="shoutout-note" className="input min-h-[96px]" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="Thank you for staying late to finish the Emaar edit — the client loved it." />
          <p className="mt-1 text-right text-[11px] tabular-nums text-taupe-500">{note.length}/280</p>
        </div>

        <p className="text-xs text-taupe-500">Everyone sees it on their home screen, and {picked ? picked.name.split(' ')[0] : 'they'} get a notification.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={submit} disabled={saving || !to || !note.trim()}>{saving ? 'Sending…' : 'Send shout-out'}</button>
        </div>
      </div>
    </Modal>
  )
}
