'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, CheckCircle2, ChevronLeft, ChevronRight, Clock, CornerDownRight, ExternalLink, Loader2, MapPin, MessageSquare, RotateCcw, Send, Trash2, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useToast } from '@/components/ui/Toast'
import { PLATFORM_LABEL, contentMedia, deliverableLabel, isPlatform, type MediaSlide } from '@/lib/deliverables'
import { DISPLAY, Eyebrow, Shimmer, dubaiDateTime } from '@/components/portal/ui'

/** Same shape as lib/contentComments.ts → ContentComment. */
export type Comment = {
  id: string
  content_item_id: string
  parent_id: string | null
  author_id: string | null
  author_name: string
  author_kind: 'client' | 'staff'
  body: string
  media_index: number
  x_pct: number | null
  y_pct: number | null
  video_seconds: number | null
  resolved_at: string | null
  created_at: string
}

export type PostItem = {
  id: string
  title: string
  description: string | null
  file_url: string | null
  status: string
  client_id: string
  client_comment: string | null
  client_decided_at: string | null
  created_at: string
  scheduled_for: string | null
  platform: string | null
  media_type: string | null
  media_urls: unknown
  thumbnail_url: string | null
  deliverable_type: string | null
  client?: { company_name: string } | null
}

// Clients never get manager_comment (internal review note).
export const POST_COLUMNS = 'id, title, description, file_url, status, client_id, client_comment, client_decided_at, created_at, scheduled_for, platform, media_type, media_urls, thumbnail_url, deliverable_type'

const STATUS: Record<string, { label: string; bg: string; fg: string }> = {
  pending_manager: { label: 'In internal review', bg: 'var(--warning-bg)', fg: 'var(--warning)' },
  manager_rejected: { label: 'Back with the team', bg: 'var(--danger-bg)', fg: 'var(--danger)' },
  pending_client: { label: 'Awaiting your approval', bg: 'var(--info-bg)', fg: 'var(--info)' },
  client_approved: { label: 'Approved', bg: 'var(--success-bg)', fg: 'var(--success)' },
  client_declined: { label: 'Changes requested', bg: 'var(--danger-bg)', fg: 'var(--danger)' },
}
const STAFF_STATUS_LABEL: Record<string, string> = { pending_client: 'Awaiting client approval' }

const hostOf = (url: string) => { try { return new URL(url).hostname } catch { return url } }

export const fmtTime = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds)); const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

type Pending = { media_index: number; x_pct?: number; y_pct?: number; video_seconds?: number } | null

/**
 * One post, reviewed: media (image / carousel / video), caption, platform +
 * date, Approve / Request changes (client, while it's waiting on them), and
 * a threaded comment conversation pinned to spots on the image or moments in
 * the video. Used by the client portal and by staff on /content.
 */
export default function PostReview({ itemId, mode, onChanged, footer }: {
  itemId: string
  mode: 'client' | 'staff'
  onChanged?: () => void
  footer?: ReactNode
}) {
  const supabase = useMemo(() => createClient(), [])
  const toast = useToast()
  const [item, setItem] = useState<PostItem | null>(null)
  const [comments, setComments] = useState<Comment[]>([])
  const [error, setError] = useState<string | null>(null)
  const [me, setMe] = useState<string | null>(null)
  const [slide, setSlide] = useState(0)
  const [pending, setPending] = useState<Pending>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [deciding, setDeciding] = useState<'approve' | 'decline' | null>(null)
  const [needNote, setNeedNote] = useState(false)
  const [note, setNote] = useState('')
  const [focus, setFocus] = useState<string | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [videoTime, setVideoTime] = useState(0)
  const [duration, setDuration] = useState(0)

  const loadItem = useCallback(async () => {
    // Clients read the safe portal view (no internal manager notes).
    const { data, error: e } = mode === 'client'
      ? await supabase.from('portal_content_items').select(POST_COLUMNS).eq('id', itemId).maybeSingle()
      : await supabase.from('content_items').select(`${POST_COLUMNS}, client:clients(company_name)`).eq('id', itemId).maybeSingle()
    if (e) { setError(e.message); return }
    if (!data) { setError('This post isn’t available any more.'); return }
    setItem(data as unknown as PostItem); setError(null)
  }, [supabase, itemId, mode])

  const loadComments = useCallback(async () => {
    const res = await fetch(`/api/content-items/${itemId}/comments`, { cache: 'no-store' })
    if (res.ok) setComments(await res.json())
  }, [itemId])

  useEffect(() => {
    loadItem(); loadComments()
    supabase.auth.getUser().then(({ data }) => setMe(data.user?.id ?? null))
    const channel = supabase.channel(`post-${itemId}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'content_item_comments', filter: `content_item_id=eq.${itemId}` }, () => loadComments())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'content_items', filter: `id=eq.${itemId}` }, () => loadItem())
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [supabase, itemId, loadItem, loadComments])

  const media: MediaSlide[] = useMemo(() => (item ? contentMedia(item) : []), [item])
  const current = media[slide] ?? null
  const isVideo = current?.kind === 'video'
  const roots = comments.filter((c) => !c.parent_id)
  const repliesOf = (id: string) => comments.filter((c) => c.parent_id === id)
  const pinNumber = new Map(roots.filter((c) => c.x_pct !== null || c.video_seconds !== null).map((c, i) => [c.id, i + 1]))
  const openClientPins = roots.filter((c) => c.author_kind === 'client' && !c.resolved_at).length

  const canDecide = mode === 'client' && item?.status === 'pending_client'
  // Comments are a conversation with the client, so they open once the post
  // has reached the client — never during internal review (it would leak).
  const canComment = !!item && ['pending_client', 'client_approved', 'client_declined'].includes(item.status)

  const send = async (parentId?: string, text?: string) => {
    const body = (text ?? draft).trim()
    if (!body) return
    setSending(true)
    try {
      const res = await fetch(`/api/content-items/${itemId}/comments`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parentId ? { body, parent_id: parentId } : { body, ...(pending ?? { media_index: slide }) }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error ?? 'Couldn’t post your comment')
      setComments((cs) => (cs.some((c) => c.id === data.id) ? cs : [...cs, data]))
      if (!parentId) { setDraft(''); setPending(null) }
      return true
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t post your comment')
      return false
    } finally {
      setSending(false)
    }
  }

  const resolve = async (c: Comment) => {
    const res = await fetch(`/api/content-items/${itemId}/comments/${c.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolved: !c.resolved_at }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(data?.error ?? 'Couldn’t update'); return }
    setComments((cs) => cs.map((x) => (x.id === c.id ? { ...x, resolved_at: data.resolved_at } : x)))
  }

  const remove = async (c: Comment) => {
    if (!confirm('Delete this comment?')) return
    const res = await fetch(`/api/content-items/${itemId}/comments/${c.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(data?.error ?? 'Couldn’t delete'); return }
    setComments((cs) => cs.filter((x) => x.id !== c.id && x.parent_id !== c.id))
  }

  const decide = async (decision: 'approve' | 'decline') => {
    if (decision === 'decline' && !openClientPins && !note.trim()) { setNeedNote(true); return }
    setDeciding(decision)
    try {
      const res = await fetch(`/api/portal/content-items/${itemId}/respond`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, comment: note.trim() || undefined }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error ?? 'Couldn’t save your decision')
      toast.success(decision === 'approve' ? 'Approved — thank you' : 'Sent to the team — we’ll revise it')
      setNeedNote(false); setNote('')
      await loadItem(); onChanged?.()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t save your decision')
    } finally {
      setDeciding(null)
    }
  }

  const jumpTo = (c: Comment) => {
    setFocus(c.id)
    if (c.video_seconds !== null && videoRef.current) {
      const i = c.media_index ?? 0
      if (i !== slide) setSlide(i)
      videoRef.current.currentTime = Number(c.video_seconds); videoRef.current.pause()
    } else if (c.x_pct !== null) {
      setSlide(c.media_index ?? 0)
    }
    document.getElementById(`comment-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  if (error) return <div className="card p-8 text-center"><p className="text-xl text-ink" style={DISPLAY}>Couldn’t open this post</p><p className="text-sm text-taupe-500 mt-1">{error}</p></div>
  if (!item) {
    return (
      <div className="grid md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-5">
        <Shimmer className="aspect-[4/5] rounded-2xl" />
        <div className="space-y-3"><Shimmer className="h-6 w-1/2" /><Shimmer className="h-10 w-3/4" /><Shimmer className="h-28" /><Shimmer className="h-40" /></div>
      </div>
    )
  }

  const st = STATUS[item.status] ?? STATUS.pending_client
  const platform = item.platform && isPlatform(item.platform) ? PLATFORM_LABEL[item.platform] : null
  const slidePins = roots.filter((c) => c.x_pct !== null && c.y_pct !== null && (c.media_index ?? 0) === slide)
  const videoPins = roots.filter((c) => c.video_seconds !== null && (c.media_index ?? 0) === slide)

  return (
    <div className="grid md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-5 items-start">
      {/* ── Media ── */}
      <div className="md:sticky md:top-4">
        <div className="relative rounded-2xl overflow-hidden bg-paper-100 border border-sand-300">
          {!current ? (
            <div className="aspect-[4/5] flex flex-col items-center justify-center text-center p-8" style={{ background: 'linear-gradient(135deg,#4E0E12,#6E1318 55%,#3B1C14)' }}>
              <MessageSquare className="w-8 h-8 text-white/80" />
              <p className="text-white/80 text-sm mt-3">Caption-only post</p>
            </div>
          ) : current.kind === 'image' ? (
            <div className="relative select-none" onClick={(e) => {
              if (!canComment) return
              const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
              const x = ((e.clientX - r.left) / r.width) * 100, y = ((e.clientY - r.top) / r.height) * 100
              setPending({ media_index: slide, x_pct: Math.round(x * 10) / 10, y_pct: Math.round(y * 10) / 10 })
              document.getElementById('post-composer')?.focus()
            }} style={{ cursor: canComment ? 'crosshair' : 'default' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={current.url} alt={item.title} className="w-full h-auto block max-h-[78vh] object-contain mx-auto" draggable={false} />
              {slidePins.map((c) => (
                <button key={c.id} type="button" onClick={(e) => { e.stopPropagation(); jumpTo(c) }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full text-[11px] font-semibold flex items-center justify-center shadow-md transition-transform hover:scale-110"
                  style={{ left: `${c.x_pct}%`, top: `${c.y_pct}%`, background: c.resolved_at ? 'rgba(255,255,255,.75)' : '#6E1318', color: c.resolved_at ? '#6E655B' : '#fff', outline: focus === c.id ? '3px solid #D8AE6E' : '2px solid #fff' }}
                  aria-label={`Comment ${pinNumber.get(c.id)}`}>
                  {c.resolved_at ? <Check className="w-3.5 h-3.5" /> : pinNumber.get(c.id)}
                </button>
              ))}
              {pending && pending.x_pct !== undefined && pending.media_index === slide && (
                <span className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 border-white shadow-md flex items-center justify-center animate-pulse"
                  style={{ left: `${pending.x_pct}%`, top: `${pending.y_pct}%`, background: '#D8AE6E' }}>
                  <MapPin className="w-3.5 h-3.5 text-white" />
                </span>
              )}
            </div>
          ) : current.kind === 'video' ? (
            <div>
              <video ref={videoRef} src={current.url} controls playsInline preload="metadata" className="w-full max-h-[70vh] bg-black"
                onTimeUpdate={(e) => setVideoTime((e.target as HTMLVideoElement).currentTime)}
                onLoadedMetadata={(e) => setDuration((e.target as HTMLVideoElement).duration || 0)} />
              {duration > 0 && videoPins.length > 0 && (
                <div className="relative h-6 mx-3 my-2">
                  <div className="absolute inset-x-0 top-1/2 h-0.5 bg-sand-300" />
                  {videoPins.map((c) => (
                    <button key={c.id} type="button" onClick={() => jumpTo(c)} title={`${fmtTime(Number(c.video_seconds))} · ${c.body}`}
                      className="absolute -translate-x-1/2 top-0 w-6 h-6 rounded-full text-[10px] font-semibold flex items-center justify-center border-2 border-white"
                      style={{ left: `${Math.min(100, (Number(c.video_seconds) / duration) * 100)}%`, background: c.resolved_at ? '#C8BCA8' : '#6E1318', color: '#fff' }}>
                      {pinNumber.get(c.id)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <a href={current.url} target="_blank" rel="noopener noreferrer" className="aspect-[4/5] flex flex-col items-center justify-center text-center p-8 hover:opacity-95" style={{ background: 'linear-gradient(135deg,#4E0E12,#6E1318 55%,#3B1C14)' }}>
              <ExternalLink className="w-8 h-8 text-white/85" />
              <p className="text-white text-sm mt-3 font-medium">Open the file</p>
              <p className="text-white/60 text-xs mt-1 break-all max-w-xs">{hostOf(current.url)}</p>
            </a>
          )}

          {media.length > 1 && (
            <>
              <button type="button" onClick={() => { setSlide((s) => Math.max(0, s - 1)); setPending(null) }} disabled={slide === 0} aria-label="Previous slide"
                className="absolute left-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/90 text-ink shadow flex items-center justify-center disabled:opacity-0"><ChevronLeft className="w-5 h-5" /></button>
              <button type="button" onClick={() => { setSlide((s) => Math.min(media.length - 1, s + 1)); setPending(null) }} disabled={slide === media.length - 1} aria-label="Next slide"
                className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/90 text-ink shadow flex items-center justify-center disabled:opacity-0"><ChevronRight className="w-5 h-5" /></button>
              <span className="absolute top-3 right-3 rounded-full bg-black/55 text-white text-[11px] px-2 py-0.5 tabular-nums">{slide + 1}/{media.length}</span>
            </>
          )}
        </div>
        {media.length > 1 && (
          <div className="flex justify-center gap-1.5 mt-3">
            {media.map((_, i) => (
              <button key={i} type="button" onClick={() => { setSlide(i); setPending(null) }} aria-label={`Slide ${i + 1}`}
                className="h-1.5 rounded-full transition-all" style={{ width: i === slide ? 18 : 6, background: i === slide ? 'var(--primary)' : 'var(--border)' }} />
            ))}
          </div>
        )}
        {canComment && current && (current.kind === 'image' || isVideo) && (
          <p className="text-xs text-taupe-500 mt-2 text-center">
            {isVideo ? 'Pause where you want to comment, then tap “Comment at this moment”.' : 'Tap anywhere on the image to pin a comment to that spot.'}
          </p>
        )}
      </div>

      {/* ── Details, decision, conversation ── */}
      <div className="space-y-4 min-w-0">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full px-2.5 py-1 text-[11px] font-semibold" style={{ background: st.bg, color: st.fg }}>
              {mode === 'staff' ? STAFF_STATUS_LABEL[item.status] ?? st.label : st.label}
            </span>
            {platform && <span className="rounded-full px-2.5 py-1 text-[11px] font-medium bg-paper-100 text-umber-700">{platform}</span>}
            {item.deliverable_type && <span className="rounded-full px-2.5 py-1 text-[11px] font-medium bg-paper-100 text-umber-700 capitalize">{deliverableLabel(item.deliverable_type, 1)}</span>}
          </div>
          {mode === 'staff' && item.client?.company_name && <p className="mt-3"><Eyebrow>{item.client.company_name}</Eyebrow></p>}
          <h2 className="text-3xl text-ink leading-tight mt-2" style={DISPLAY}>{item.title}</h2>
          <p className="text-sm text-taupe-600 mt-1 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" />
            {item.scheduled_for ? `Goes live ${dubaiDateTime(item.scheduled_for)}` : 'Post date to be confirmed'}
          </p>
        </div>

        {item.description && (
          <div className="card p-4">
            <p className="text-[11px] uppercase tracking-widest text-taupe-500 mb-2">Caption</p>
            <p className="text-[15px] text-ink whitespace-pre-wrap leading-relaxed">{item.description}</p>
          </div>
        )}

        {canDecide && (
          <div className="card p-4" style={{ borderColor: '#D98A8E' }}>
            <p className="text-sm text-ink font-medium">Happy with this post?</p>
            <p className="text-xs text-taupe-500 mt-0.5">
              {openClientPins ? `Your ${openClientPins} ${openClientPins === 1 ? 'comment goes' : 'comments go'} to the team if you request changes.` : 'Approve it, or leave comments on the image and request changes.'}
            </p>
            {needNote && (
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} autoFocus placeholder="What should we change?"
                className="input mt-3" />
            )}
            <div className="flex gap-2 mt-3">
              <button type="button" onClick={() => decide('decline')} disabled={!!deciding} className="btn-secondary flex-1 justify-center">
                {deciding === 'decline' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Request changes
              </button>
              <button type="button" onClick={() => decide('approve')} disabled={!!deciding} className="btn-primary flex-1 justify-center">
                {deciding === 'approve' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Approve
              </button>
            </div>
          </div>
        )}
        {!canDecide && item.status === 'client_approved' && (
          <p className="text-sm flex items-center gap-2" style={{ color: 'var(--success)' }}><CheckCircle2 className="w-4 h-4" /> Approved{item.client_decided_at ? ` on ${dubaiDateTime(item.client_decided_at)}` : ''}</p>
        )}
        {!canDecide && item.status === 'client_declined' && item.client_comment && (
          <div className="rounded-xl p-3 text-sm" style={{ background: 'var(--danger-bg)' }}>
            <p className="text-[11px] uppercase tracking-widest mb-1" style={{ color: 'var(--danger)' }}>{mode === 'client' ? 'Your feedback' : 'Client’s feedback'}</p>
            <p className="text-ink">{item.client_comment}</p>
          </div>
        )}

        {footer}

        {/* Conversation */}
        <div className="card overflow-hidden">
          <div className="px-4 pt-4 pb-2 flex items-center justify-between">
            <h3 className="text-lg text-ink" style={DISPLAY}>Comments</h3>
            <span className="text-xs text-taupe-500">{roots.length ? `${roots.filter((c) => !c.resolved_at).length} open` : ''}</span>
          </div>
          {roots.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-taupe-500">
              {!canComment ? 'Comments open once this post is sent to the client.' : mode === 'client' ? 'No comments yet. Tap the image to pin a note, or write one below.' : 'No comments from the client yet.'}
            </p>
          ) : (
            <ul className="divide-y divide-paper-200">
              {roots.map((c) => (
                <li key={c.id} id={`comment-${c.id}`} className={`px-4 py-3 ${focus === c.id ? 'bg-paper-50' : ''}`}>
                  <CommentRow c={c} n={pinNumber.get(c.id)} me={me} onJump={() => jumpTo(c)} onResolve={() => resolve(c)} onDelete={() => remove(c)} />
                  {repliesOf(c.id).map((r) => (
                    <div key={r.id} className="mt-2 ml-6 pl-3 border-l-2 border-sand-300">
                      <CommentRow c={r} me={me} onDelete={() => remove(r)} />
                    </div>
                  ))}
                  {canComment && <ReplyBox onSend={(text) => send(c.id, text)} />}
                </li>
              ))}
            </ul>
          )}
          {canComment && (
            <div className="border-t border-paper-200 p-3">
              {(pending || isVideo) && (
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  {pending?.x_pct !== undefined && (
                    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium" style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>
                      <MapPin className="w-3 h-3" /> Pinned on {media.length > 1 ? `slide ${pending.media_index + 1}` : 'the image'}
                      <button type="button" onClick={() => setPending(null)} aria-label="Remove pin"><X className="w-3 h-3" /></button>
                    </span>
                  )}
                  {pending?.video_seconds !== undefined && (
                    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium" style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>
                      <Clock className="w-3 h-3" /> At {fmtTime(pending.video_seconds)}
                      <button type="button" onClick={() => setPending(null)} aria-label="Remove time"><X className="w-3 h-3" /></button>
                    </span>
                  )}
                  {isVideo && pending?.video_seconds === undefined && (
                    <button type="button" onClick={() => { videoRef.current?.pause(); setPending({ media_index: slide, video_seconds: Math.round(videoTime * 10) / 10 }) }}
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium bg-paper-100 text-umber-700 hover:bg-paper-200">
                      <Clock className="w-3 h-3" /> Comment at this moment ({fmtTime(videoTime)})
                    </button>
                  )}
                </div>
              )}
              <div className="flex items-end gap-2">
                <textarea id="post-composer" value={draft} onChange={(e) => setDraft(e.target.value)} rows={2}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send() }}
                  placeholder={pending ? 'What should change here?' : mode === 'client' ? 'Write a comment…' : 'Reply to the client…'}
                  className="input flex-1 resize-none" />
                <button type="button" onClick={() => send()} disabled={sending || !draft.trim()} className="btn-primary h-10 w-10 p-0 justify-center flex-shrink-0" aria-label="Send comment">
                  {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </button>
              </div>
              {mode === 'staff' && <p className="text-[11px] text-taupe-500 mt-1.5">The client sees every comment here.</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function CommentRow({ c, n, me, onJump, onResolve, onDelete }: {
  c: Comment; n?: number; me: string | null; onJump?: () => void; onResolve?: () => void; onDelete?: () => void
}) {
  const where = c.video_seconds !== null ? fmtTime(Number(c.video_seconds)) : c.x_pct !== null ? `Pin ${n ?? ''}` : null
  return (
    <div className={c.resolved_at ? 'opacity-60' : ''}>
      <div className="flex items-center gap-2">
        {n ? (
          <button type="button" onClick={onJump} className="w-5 h-5 rounded-full text-[10px] font-semibold flex items-center justify-center flex-shrink-0"
            style={{ background: c.resolved_at ? '#C8BCA8' : '#6E1318', color: '#fff' }} aria-label={`Show ${where}`}>{n}</button>
        ) : null}
        <span className="text-sm font-medium text-ink truncate">{c.author_name}</span>
        <span className="text-[10px] uppercase tracking-wider rounded px-1.5 py-0.5 flex-shrink-0"
          style={c.author_kind === 'staff' ? { background: 'rgba(110,19,24,.08)', color: 'var(--primary)' } : { background: 'var(--surface-cream)', color: 'var(--text-muted)' }}>
          {c.author_kind === 'staff' ? 'Mesh Media' : 'Client'}
        </span>
        {where && c.video_seconds !== null && (
          <button type="button" onClick={onJump} className="text-[11px] font-semibold tabular-nums text-brand-600 hover:underline flex-shrink-0">{where}</button>
        )}
        <span className="text-[11px] text-taupe-500 ml-auto flex-shrink-0">{dubaiDateTime(c.created_at)}</span>
      </div>
      <p className="text-sm text-ink mt-1 whitespace-pre-wrap break-words">{c.body}</p>
      <div className="flex items-center gap-3 mt-1">
        {onResolve && (
          <button type="button" onClick={onResolve} className="text-[11px] text-taupe-500 hover:text-ink inline-flex items-center gap-1">
            <Check className="w-3 h-3" /> {c.resolved_at ? 'Reopen' : 'Mark resolved'}
          </button>
        )}
        {onDelete && me && c.author_id === me && (
          <button type="button" onClick={onDelete} className="text-[11px] text-taupe-500 hover:text-ink inline-flex items-center gap-1">
            <Trash2 className="w-3 h-3" /> Delete
          </button>
        )}
      </div>
    </div>
  )
}

function ReplyBox({ onSend }: { onSend: (text: string) => Promise<boolean | undefined> }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-2 ml-6 text-[11px] text-brand-600 hover:underline inline-flex items-center gap-1">
        <CornerDownRight className="w-3 h-3" /> Reply
      </button>
    )
  }
  return (
    <div className="mt-2 ml-6 flex items-end gap-2">
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} autoFocus placeholder="Reply…" className="input flex-1 resize-none text-sm" />
      <button type="button" disabled={busy || !text.trim()} onClick={async () => { setBusy(true); const ok = await onSend(text); setBusy(false); if (ok) { setText(''); setOpen(false) } }}
        className="btn-primary btn-sm">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Reply'}</button>
      <button type="button" onClick={() => setOpen(false)} className="btn-ghost btn-sm" aria-label="Cancel"><X className="w-3.5 h-3.5" /></button>
    </div>
  )
}
