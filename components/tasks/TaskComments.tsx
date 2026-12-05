'use client'

import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { Send, Loader2, MessageSquare, Reply } from 'lucide-react'
import { formatDate, getInitials } from '@/lib/utils'

type Person = { id: string; full_name: string | null; role?: string | null; avatar_url?: string | null }
type Comment = {
  id: string
  comment: string
  created_at: string
  author_id?: string | null
  parent_id?: string | null
  mentions?: string[] | null
  author?: { full_name: string | null; avatar_url?: string | null } | null
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** An "@word" being typed right before the caret. */
const MENTION_QUERY = /(?:^|\s)@([^\s@]{0,30})$/

/** Comment text with @Full Name mentions picked out. */
function Body({ text, names }: { text: string; names: string[] }) {
  if (!names.length) return <>{text}</>
  const pattern = new RegExp(`(@(?:${names.map(escapeRegExp).join('|')}))(?![\\w])`, 'g')
  const parts = text.split(pattern)
  return <>{parts.map((part, i) => (i % 2 ? <span key={i} className="font-semibold text-brand-700 bg-brand-50 rounded px-0.5">{part}</span> : part))}</>
}

function Avatar({ name, url }: { name?: string | null; url?: string | null }) {
  return (
    <span className="w-6 h-6 rounded-full bg-brand-600 text-paper-100 flex-shrink-0 flex items-center justify-center text-[9px] font-bold overflow-hidden">
      {url ? <img src={url} alt="" className="w-full h-full object-cover" /> : getInitials(name ?? '?')}
    </span>
  )
}

/** A text box that suggests teammates after "@". Only people who can see the task are offered. */
function Composer({
  people, placeholder, autoFocus, sending, onSend, onCancel,
}: {
  people: Person[]
  placeholder: string
  autoFocus?: boolean
  sending: boolean
  onSend: (text: string, mentionIds: string[]) => Promise<boolean>
  onCancel?: () => void
}) {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<Map<string, string>>(new Map()) // id → name
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)

  const matches = useMemo(() => {
    if (query === null) return []
    const q = query.toLowerCase()
    return people.filter((p) => p.full_name && p.full_name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q) || p.full_name!.toLowerCase().startsWith(q))).slice(0, 6)
  }, [people, query])

  const onChange = (value: string, caret: number) => {
    setText(value)
    const m = value.slice(0, caret).match(MENTION_QUERY)
    setQuery(m && people.length ? m[1] : null)
    setActive(0)
  }

  const choose = (person: Person) => {
    const el = ref.current
    if (!el || !person.full_name) return
    const caret = el.selectionStart ?? text.length
    const before = text.slice(0, caret).replace(/@([^\s@]{0,30})$/, `@${person.full_name} `)
    const next = before + text.slice(caret)
    setText(next)
    setPicked((m) => new Map(m).set(person.id, person.full_name!))
    setQuery(null)
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(before.length, before.length) })
  }

  const send = async () => {
    const body = text.trim()
    if (!body || sending) return
    // Only people whose @Name is still in the text get notified.
    const ids = Array.from(picked.entries()).filter(([, name]) => body.includes(`@${name}`)).map(([id]) => id)
    if (await onSend(body, ids)) {
      setText('')
      setPicked(new Map())
    }
  }

  return (
    <div className="relative">
      <div className="flex gap-2 items-end">
        <textarea
          ref={ref}
          rows={1}
          autoFocus={autoFocus}
          className="flex-1 resize-none border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent max-h-32"
          placeholder={placeholder}
          value={text}
          onChange={(e) => onChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[active]); return }
              if (e.key === 'Escape') { e.preventDefault(); setQuery(null); return }
            }
            if (e.key === 'Escape' && onCancel) { e.preventDefault(); onCancel(); return }
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
          }}
          onBlur={() => setTimeout(() => setQuery(null), 150)}
          aria-label={placeholder}
        />
        <button type="button" onClick={send} disabled={!text.trim() || sending} className="btn-secondary btn-sm h-9" aria-label="Send">
          {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
        </button>
      </div>
      {matches.length > 0 && (
        <ul role="listbox" className="absolute left-0 bottom-full mb-1 w-64 max-w-full card py-1 z-20 shadow-lg">
          {matches.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); choose(p) }}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm ${i === active ? 'bg-brand-50 text-brand-700' : 'text-ink hover:bg-paper-100'}`}
              >
                <Avatar name={p.full_name} url={p.avatar_url} />
                <span className="flex-1 truncate">{p.full_name}</span>
                {p.role && <span className="text-[10px] uppercase tracking-wide text-taupe-500">{p.role}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Task feedback: threads (one level of replies) and @mentions of teammates who can see the task. */
export default function TaskComments({ taskId }: { taskId: string }) {
  const [comments, setComments] = useState<Comment[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState<string | null>(null)
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/tasks/${taskId}/comments`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Couldn’t load feedback')
      setComments(Array.isArray(data) ? data : [])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t load feedback')
    } finally {
      setLoading(false)
    }
  }, [taskId])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch(`/api/tasks/${taskId}/mentionable`).then((r) => (r.ok ? r.json() : [])).then((d) => setPeople(Array.isArray(d) ? d : [])).catch(() => setPeople([]))
  }, [taskId])

  const names = useMemo(() => {
    const all = new Set<string>()
    people.forEach((p) => p.full_name && all.add(p.full_name))
    comments.forEach((c) => c.author?.full_name && all.add(c.author.full_name))
    return Array.from(all).sort((a, b) => b.length - a.length)
  }, [people, comments])

  const threads = useMemo(() => {
    const replies = new Map<string, Comment[]>()
    const roots: Comment[] = []
    for (const c of comments) {
      if (c.parent_id && comments.some((p) => p.id === c.parent_id)) {
        replies.set(c.parent_id, [...(replies.get(c.parent_id) ?? []), c])
      } else roots.push(c)
    }
    return roots.map((root) => ({ root, replies: replies.get(root.id) ?? [] }))
  }, [comments])

  const post = async (text: string, mentionIds: string[], parentId: string | null) => {
    setSending(parentId ?? 'root'); setError('')
    try {
      const res = await fetch(`/api/tasks/${taskId}/comments`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comment: text, parent_id: parentId, mention_user_ids: mentionIds }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to send')
      setComments((c) => [...c, data])
      if (parentId) setReplyTo(null)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to send')
      return false
    } finally {
      setSending(null)
    }
  }

  const Item = ({ c, reply }: { c: Comment; reply?: boolean }) => (
    <div className={`flex gap-2 ${reply ? 'pl-8' : ''}`}>
      <Avatar name={c.author?.full_name} url={c.author?.avatar_url} />
      <div className="flex-1 min-w-0 bg-paper-50 rounded-lg px-3 py-2">
        <p className="text-[11px] text-taupe-500"><span className="font-semibold text-umber-700">{c.author?.full_name ?? 'Someone'}</span> · {formatDate(c.created_at)}</p>
        <p className="text-sm text-ink whitespace-pre-wrap break-words mt-0.5"><Body text={c.comment} names={names} /></p>
      </div>
    </div>
  )

  return (
    <div className="border-t border-gray-100 pt-4 mt-4">
      <p className="text-sm font-medium text-gray-700 flex items-center gap-1.5 mb-3">
        <MessageSquare className="w-3.5 h-3.5" /> Feedback
        {comments.length > 0 && <span className="text-xs text-taupe-500 font-normal">· {comments.length}</span>}
      </p>
      {loading ? (
        <div className="space-y-2 mb-3">
          {[0, 1].map((i) => <div key={i} className="h-12 rounded-lg bg-paper-100 animate-pulse" />)}
        </div>
      ) : (
        <div className="space-y-3 mb-3 max-h-80 overflow-y-auto pr-1">
          {comments.length === 0 && <p className="text-xs text-taupe-500">No feedback yet. Type @ to bring a teammate in.</p>}
          {threads.map(({ root, replies }) => (
            <div key={root.id} className="space-y-1.5">
              <Item c={root} />
              {replies.map((r) => <Item key={r.id} c={r} reply />)}
              {replyTo === root.id ? (
                <div className="pl-8">
                  <Composer people={people} placeholder={`Reply to ${root.author?.full_name ?? 'this'}…`} autoFocus sending={sending === root.id}
                    onSend={(t, ids) => post(t, ids, root.id)} onCancel={() => setReplyTo(null)} />
                </div>
              ) : (
                <button type="button" onClick={() => setReplyTo(root.id)} className="ml-8 text-[11px] font-medium text-taupe-500 hover:text-brand-700 inline-flex items-center gap-1">
                  <Reply className="w-3 h-3" /> Reply{replies.length ? ` · ${replies.length}` : ''}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <Composer people={people} placeholder={people.length ? 'Leave feedback… type @ to mention' : 'Leave feedback…'} sending={sending === 'root'} onSend={(t, ids) => post(t, ids, null)} />
      {error && <p className="text-xs mt-1.5" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  )
}
