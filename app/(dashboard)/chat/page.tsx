'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { ArrowDown, ArrowLeft, BellRing, Check, CheckCheck, FileText, Hash, Lock, MessageCircle, Mic, Paperclip, Plus, Reply, Search, Send, Trash2, Users, X } from 'lucide-react'
import { VoiceMessage, Waveform, clock, stopVoice, useVoiceRecorder } from './voice'

type Person = { id: string; full_name: string | null; email: string | null; avatar_url: string | null; role: string }
type Member = { user_id: string; role: string; last_read_at: string; profile: Person }
type LastMessage = { id?: string; sender_id?: string; body: string | null; message_type: string; created_at: string }
type Channel = { id: string; name: string | null; description: string | null; kind: 'channel' | 'group' | 'direct'; is_private: boolean; members: Member[]; unread_count: number; updated_at?: string; last_message?: LastMessage | null }
type Message = {
  id: string; client_id?: string | null; channel_id: string; sender_id: string; body: string | null; message_type: string
  attachment_url?: string | null; attachment_name?: string | null; attachment_type?: string | null; attachment_size?: number | null
  voice_duration_seconds?: number | null; voice_waveform?: number[] | null; deleted_at?: string | null; created_at: string; sender?: Person
  reply?: { id: string; body: string | null; message_type?: string; sender?: { full_name: string | null } } | null
  reactions?: { emoji: string; user_id: string }[]; receipts?: { user_id: string; delivered_at: string | null; read_at: string | null }[]
  mentions?: { user_id: string }[]; plays?: { user_id: string; played_at: string }[]
  /** This tab only: still sending, or failed (kept with a Retry). */
  local?: 'pending' | 'failed'; local_file?: File; pending_mentions?: string[]
}

const inputClass = 'w-full border border-gray-200 bg-white rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500'
const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '🙏']

function initials(person?: Person) {
  const value = person?.full_name || person?.email || '?'
  return value.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
}

function Avatar({ person, size = 'md' }: { person?: Person; size?: 'sm' | 'md' }) {
  return <div className={`${size === 'sm' ? 'w-7 h-7 text-[10px]' : 'w-9 h-9 text-xs'} rounded-full bg-brand-100 text-brand-700 flex items-center justify-center font-semibold flex-shrink-0 overflow-hidden`}>
    {person?.avatar_url ? <img src={person.avatar_url} alt="" className="w-full h-full object-cover" /> : initials(person)}
  </div>
}

function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(window.atob(base64), (character) => character.charCodeAt(0))
}

function MessageText({ body, people, mine }: { body: string; people: Person[]; mine: boolean }) {
  const names = people.map((person) => person.full_name).filter((name): name is string => !!name).sort((a, b) => b.length - a.length)
  if (!names.length) return <p className="whitespace-pre-wrap break-words">{body}</p>
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const parts = body.split(new RegExp(`(@(?:${escaped.join('|')}))`, 'g'))
  return <p className="whitespace-pre-wrap break-words">{parts.map((part, index) => part.startsWith('@') && names.includes(part.slice(1))
    ? <span key={index} className={`rounded px-1 font-semibold ${mine ? 'bg-white/20' : 'bg-brand-100 text-brand-800'}`}>{part}</span>
    : part)}</p>
}

function CreateConversation({ people, onCreated, onClose }: { people: Person[]; onCreated: (id: string) => void; onClose: () => void }) {
  const [kind, setKind] = useState<'channel' | 'group' | 'direct'>('channel')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isPrivate, setPrivate] = useState(false)
  const [members, setMembers] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const toggle = (id: string) => setMembers((current) => current.includes(id) ? current.filter((x) => x !== id) : kind === 'direct' ? [id] : [...current, id])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setSaving(true)
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, name, description, is_private: isPrivate, member_ids: members }) })
    const data = await res.json(); setSaving(false)
    if (!res.ok) return setError(data.error ?? 'Could not create conversation')
    onCreated(data.id); onClose()
  }

  return <form onSubmit={submit} className="space-y-4">
    <div className="grid grid-cols-3 gap-2">
      {([['channel', 'Channel'], ['group', 'Group chat'], ['direct', 'Direct']] as const).map(([value, label]) => <button type="button" key={value} onClick={() => { setKind(value); setMembers([]) }} className={`rounded-lg border px-2 py-2 text-xs font-medium ${kind === value ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-200 text-gray-600'}`}>{label}</button>)}
    </div>
    {kind !== 'direct' && <><div><label className="label">Name</label><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'channel' ? 'e.g. creative-team' : 'e.g. Launch planning'} required /></div>
      <div><label className="label">Description <span className="text-gray-400">(optional)</span></label><textarea className={inputClass} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></div></>}
    {kind === 'channel' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} /> Private channel — only selected members can open it</label>}
    {(kind !== 'channel' || isPrivate) && <div><label className="label">{kind === 'direct' ? 'Choose a person' : 'Add members'}</label><div className="border border-gray-200 rounded-lg max-h-56 overflow-y-auto divide-y divide-gray-100">
      {people.map((person) => <label key={person.id} className="flex items-center gap-3 px-3 py-2 hover:bg-gray-50 cursor-pointer"><input type={kind === 'direct' ? 'radio' : 'checkbox'} checked={members.includes(person.id)} onChange={() => toggle(person.id)} /><Avatar person={person} size="sm" /><span className="text-sm flex-1 min-w-0 truncate">{person.full_name || person.email}</span><span className="text-[10px] uppercase text-gray-400">{person.role}</span></label>)}
    </div></div>}
    {error && <p className="text-sm text-red-600">{error}</p>}
    <button className="btn-primary w-full justify-center" disabled={saving}>{saving ? 'Creating…' : kind === 'direct' ? 'Start conversation' : 'Create'}</button>
  </form>
}
const PAGE = 60
const GROUP_GAP = 5 * 60_000
const dubaiDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })
function dayLabel(iso: string) {
  const day = dubaiDay(iso)
  const today = dubaiDay(new Date().toISOString())
  if (day === today) return 'Today'
  if (day === dubaiDay(new Date(Date.now() - 86_400_000).toISOString())) return 'Yesterday'
  const sameYear = day.slice(0, 4) === today.slice(0, 4)
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'Asia/Dubai' })
}
const timeOnly = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })
const newClientId = () => crypto.randomUUID().replace(/-/g, '')
const isLocal = (message: Message) => !!message.local

/** Keep older pages already loaded, take the server's latest page as truth,
 *  and keep anything still sending or failed in this tab. */
function mergeLatest(previous: Message[], page: Message[]) {
  const ids = new Set(page.map((message) => message.id))
  const clientIds = new Set(page.map((message) => message.client_id).filter(Boolean))
  const oldest = page[0]?.created_at
  const older = previous.filter((message) => !isLocal(message) && !ids.has(message.id) && !!oldest && message.created_at < oldest)
  const local = previous.filter((message) => isLocal(message) && !(message.client_id && clientIds.has(message.client_id)))
  return [...older, ...page, ...local]
}

function previewFor(message?: Channel['last_message'] | null) {
  if (!message) return null
  if (message.message_type === 'voice') return '🎤 Voice message'
  if (message.message_type === 'image') return '📷 Photo'
  if (message.message_type === 'file') return message.body || '📎 File'
  return message.body
}

async function readJson(res: Response) {
  return res.json().catch(() => ({ error: res.status === 413 ? 'This file is too large' : 'The server could not be reached' }))
}

export default function ChatPage() {
  const [channels, setChannels] = useState<Channel[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [me, setMe] = useState('')
  const [myProfile, setMyProfile] = useState<Person | undefined>()
  const [selectedId, setSelectedId] = useState('')
  // Every conversation opened in this tab stays cached, so switching back is instant.
  const [byChannel, setByChannel] = useState<Record<string, Message[]>>({})
  const [olderState, setOlderState] = useState<Record<string, 'idle' | 'loading' | 'done'>>({})
  const [loading, setLoading] = useState(true)
  const [messageError, setMessageError] = useState('')
  const [draft, setDraft] = useState('')
  const [mentionIds, setMentionIds] = useState<string[]>([])
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set())
  const [typingIds, setTypingIds] = useState<Record<string, 'typing' | 'recording'>>({})
  const [pushState, setPushState] = useState<'unsupported' | 'off' | 'on'>('off')
  const [replying, setReplying] = useState<Message | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [search, setSearch] = useState('')
  const [mobileList, setMobileList] = useState(true)
  const [recordMode, setRecordMode] = useState<null | 'starting' | 'hold' | 'locked'>(null)
  const [slide, setSlide] = useState(0)
  const [playedLocally, setPlayedLocally] = useState<Set<string>>(new Set())
  const [newBelow, setNewBelow] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const keepOffsetRef = useRef<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const typingChannelRef = useRef<ReturnType<ReturnType<typeof createClient>['channel']>>()
  const typingStopRef = useRef<number>()
  const lastTypingSentRef = useRef(0)
  const typingExpiryRef = useRef<Record<string, number>>({})
  const selectedRef = useRef('')
  const idsRef = useRef<Set<string>>(new Set())
  const channelsRef = useRef<Channel[]>([])
  const refreshTimer = useRef<number>()
  const holdRef = useRef<{ x: number; at: number } | null>(null)
  const lockedAtRef = useRef(0)
  const recordModeRef = useRef(recordMode)
  recordModeRef.current = recordMode
  const toast = useToast()
  const supabase = useMemo(() => createClient(), [])

  const messages = useMemo(() => byChannel[selectedId] ?? [], [byChannel, selectedId])
  const hasCache = selectedId in byChannel
  useEffect(() => { selectedRef.current = selectedId }, [selectedId])
  useEffect(() => { channelsRef.current = channels }, [channels])
  useEffect(() => { idsRef.current = new Set(messages.map((message) => message.id)) }, [messages])

  const patchMessages = useCallback((channelId: string, update: (current: Message[]) => Message[]) => {
    setByChannel((all) => ({ ...all, [channelId]: update(all[channelId] ?? []) }))
  }, [])

  const loadChannels = useCallback(async (keepSelection = true) => {
    const res = await fetch('/api/chat'); const data = await readJson(res)
    if (!res.ok) { setLoading(false); return toast.error(data.error ?? 'Chat needs its database migration') }
    setChannels(data.channels.map((channel: Channel) => channel.id === selectedRef.current ? { ...channel, unread_count: 0 } : channel))
    setMyProfile(data.people.find((person: Person) => person.id === data.me))
    setPeople(data.people.filter((person: Person) => person.id !== data.me))
    setMe(data.me)
    if (!keepSelection) {
      const requested = new URLSearchParams(window.location.search).get('channel')
      const first = data.channels.some((channel: Channel) => channel.id === requested) ? requested! : data.channels[0]?.id ?? ''
      setSelectedId(first)
      if (requested && first === requested) setMobileList(false)
    }
    setLoading(false)
  }, [toast])

  const markRead = useCallback((channelId: string) => {
    if (document.visibilityState !== 'visible') return
    setChannels((all) => all.map((c) => c.id === channelId ? { ...c, unread_count: 0 } : c))
    void fetch(`/api/chat/channels/${channelId}/read`, { method: 'POST' }).catch(() => {})
  }, [])

  const loadMessages = useCallback(async (channelId: string) => {
    if (!channelId) return
    setMessageError('')
    try {
      const res = await fetch(`/api/chat/channels/${channelId}/messages`); const data = await readJson(res)
      if (!res.ok) throw new Error(data.error ?? 'Messages could not be loaded')
      const page: Message[] = Array.isArray(data) ? data : []
      patchMessages(channelId, (current) => mergeLatest(current, page))
      setOlderState((all) => ({ ...all, [channelId]: all[channelId] === 'done' || page.length < PAGE ? 'done' : all[channelId] ?? 'idle' }))
      if (channelId === selectedRef.current) markRead(channelId)
    } catch (error: any) {
      if (channelId === selectedRef.current) setMessageError(error?.message || 'Messages could not be loaded')
    }
  }, [patchMessages, markRead])

  /** Realtime bursts (a message, then its receipts and reactions) → one refetch. */
  const scheduleRefresh = useCallback(() => {
    window.clearTimeout(refreshTimer.current)
    refreshTimer.current = window.setTimeout(() => { if (selectedRef.current) void loadMessages(selectedRef.current) }, 300)
  }, [loadMessages])

  const loadOlder = useCallback(async () => {
    const channelId = selectedRef.current
    const current = byChannel[channelId] ?? []
    const oldest = current.find((message) => !isLocal(message))?.created_at
    if (!channelId || !oldest || (olderState[channelId] ?? 'idle') !== 'idle') return
    setOlderState((all) => ({ ...all, [channelId]: 'loading' }))
    try {
      const res = await fetch(`/api/chat/channels/${channelId}/messages?before=${encodeURIComponent(oldest)}`); const data = await readJson(res)
      if (!res.ok) throw new Error(data.error)
      const page: Message[] = Array.isArray(data) ? data : []
      keepOffsetRef.current = scrollRef.current ? scrollRef.current.scrollHeight - scrollRef.current.scrollTop : null
      patchMessages(channelId, (list) => [...page.filter((message) => !list.some((existing) => existing.id === message.id)), ...list])
      setOlderState((all) => ({ ...all, [channelId]: page.length < PAGE ? 'done' : 'idle' }))
    } catch {
      setOlderState((all) => ({ ...all, [channelId]: 'idle' }))
    }
  }, [byChannel, olderState, patchMessages])

  useEffect(() => { loadChannels(false) }, [loadChannels])
  useEffect(() => {
    if (!selectedId) return
    nearBottomRef.current = true
    setNewBelow(0)
    void loadMessages(selectedId)
  }, [selectedId, loadMessages])
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return setPushState('unsupported')
    navigator.serviceWorker.register('/push-sw.js').then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => setPushState(subscription ? 'on' : 'off')).catch(() => setPushState('off'))
  }, [])
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible' && selectedRef.current) { void loadMessages(selectedRef.current); void loadChannels(true) } }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [loadMessages, loadChannels])

  // Scrolling: stay pinned to the newest message while the reader is at the
  // bottom; keep their place when older messages load above; otherwise show a
  // "new messages" pill instead of yanking them down.
  useLayoutEffect(() => {
    nearBottomRef.current = true
    const box = scrollRef.current
    if (box) box.scrollTop = box.scrollHeight
  }, [selectedId, hasCache])
  const lastMessage = messages[messages.length - 1]
  useLayoutEffect(() => {
    const box = scrollRef.current
    if (!box) return
    if (keepOffsetRef.current !== null) {
      box.scrollTop = box.scrollHeight - keepOffsetRef.current
      keepOffsetRef.current = null
      return
    }
    if (nearBottomRef.current || lastMessage?.sender_id === me) {
      box.scrollTop = box.scrollHeight
      setNewBelow(0)
    } else if (lastMessage) {
      setNewBelow((count) => count + 1)
    }
  }, [lastMessage?.id, messages.length, me]) // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = () => {
    const box = scrollRef.current
    if (!box) return
    nearBottomRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 120
    if (nearBottomRef.current && newBelow) setNewBelow(0)
    if (box.scrollTop < 200) void loadOlder()
  }
  const jumpToBottom = () => { const box = scrollRef.current; if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); setNewBelow(0) }

  useEffect(() => {
    if (!me) return
    const presence = supabase.channel('mesh-chat-presence', { config: { private: true, presence: { key: `${me}-${crypto.randomUUID()}` } } })
      .on('presence', { event: 'sync' }, () => {
        const ids = new Set<string>()
        Object.values(presence.presenceState()).flat().forEach((entry: any) => { if (entry.user_id) ids.add(entry.user_id) })
        setOnlineIds(ids)
      })
      .subscribe((status) => { if (status === 'SUBSCRIBED') presence.track({ user_id: me, online_at: new Date().toISOString() }) })
    return () => { presence.untrack(); supabase.removeChannel(presence) }
  }, [me, supabase])

  useEffect(() => {
    if (!me || !selectedId) return
    const expiry = typingExpiryRef.current
    const clear = (userId: string) => setTypingIds((current) => { const next = { ...current }; delete next[userId]; return next })
    const room = supabase.channel(`mesh-chat-room:${selectedId}`, { config: { private: true, broadcast: { ack: true } } })
      .on('broadcast', { event: 'typing' }, ({ payload }: any) => {
        if (!payload?.user_id || payload.user_id === me) return
        window.clearTimeout(expiry[payload.user_id])
        if (!payload.typing && !payload.recording) return clear(payload.user_id)
        setTypingIds((current) => ({ ...current, [payload.user_id]: payload.recording ? 'recording' : 'typing' }))
        // Recording can last minutes — the recorder re-announces every few seconds.
        expiry[payload.user_id] = window.setTimeout(() => clear(payload.user_id), payload.recording ? 7000 : 2500)
      }).subscribe()
    typingChannelRef.current = room
    setTypingIds({})
    return () => {
      window.clearTimeout(typingStopRef.current)
      Object.values(expiry).forEach(window.clearTimeout)
      typingChannelRef.current = undefined
      supabase.removeChannel(room)
    }
  }, [me, selectedId, supabase])

  useEffect(() => {
    if (!me) return
    const messageId = (payload: any) => payload.new?.message_id ?? payload.old?.message_id
    const subscription = supabase.channel(`mesh-chat-live-${me}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (payload: any) => {
        const incoming = payload.new
        // Someone started a new conversation with me — pick it up.
        if (!channelsRef.current.some((channel) => channel.id === incoming.channel_id)) void loadChannels(true)
        setChannels((all) => all.map((channel) => {
          if (channel.id !== incoming.channel_id) return channel
          return {
            ...channel,
            last_message: incoming,
            updated_at: incoming.created_at,
            unread_count: incoming.channel_id !== selectedRef.current && incoming.sender_id !== me ? channel.unread_count + 1 : channel.unread_count,
          }
        }).sort((a, b) => +new Date(b.updated_at ?? 0) - +new Date(a.updated_at ?? 0)))
        if (incoming.channel_id === selectedRef.current) scheduleRefresh()
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_messages' }, (payload: any) => { if (payload.new?.channel_id === selectedRef.current) scheduleRefresh() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_reactions' }, (payload: any) => { if (idsRef.current.has(messageId(payload))) scheduleRefresh() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_message_receipts' }, (payload: any) => { if (idsRef.current.has(messageId(payload))) scheduleRefresh() })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_voice_plays' }, (payload: any) => { if (idsRef.current.has(messageId(payload))) scheduleRefresh() })
      .subscribe()
    return () => { window.clearTimeout(refreshTimer.current); supabase.removeChannel(subscription) }
  }, [supabase, me, scheduleRefresh, loadChannels])

  const selected = channels.find((channel) => channel.id === selectedId)
  const titleFor = (channel: Channel) => {
    if (channel.kind === 'direct') return channel.members?.find((member) => member.user_id !== me)?.profile?.full_name || channel.members?.find((member) => member.user_id !== me)?.profile?.email || 'Direct message'
    return channel.name || 'Group chat'
  }
  const filtered = channels.filter((channel) => titleFor(channel).toLowerCase().includes(search.toLowerCase()))
  const channelPeople = selected?.is_private ? selected.members.map((member) => member.profile).filter((person) => person && person.id !== me) : people
  const mentionMatch = draft.match(/(?:^|\s)@([^\s@]*)$/)
  const mentionSuggestions = mentionMatch ? channelPeople.filter((person) => (person.full_name || person.email || '').toLowerCase().includes(mentionMatch[1].toLowerCase())).slice(0, 5) : []
  const typingPeople = channelPeople.filter((person) => typingIds[person.id])
  const typingLine = typingPeople.length
    ? typingPeople.length === 1
      ? `${typingPeople[0].full_name || typingPeople[0].email} is ${typingIds[typingPeople[0].id] === 'recording' ? 'recording a voice message' : 'typing'}…`
      : `${typingPeople.slice(0, 2).map((person) => person.full_name || person.email).join(' and ')} are typing…`
    : ''

  const sendRoom = (payload: { typing: boolean; recording?: boolean }) => {
    typingChannelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { user_id: me, ...payload } })
  }
  const updateDraft = (value: string) => {
    setDraft(value)
    if (!typingChannelRef.current) return
    const now = Date.now()
    if (now - lastTypingSentRef.current > 600) {
      sendRoom({ typing: !!value.trim() })
      lastTypingSentRef.current = now
    }
    window.clearTimeout(typingStopRef.current)
    typingStopRef.current = window.setTimeout(() => sendRoom({ typing: false }), 1400)
  }

  const chooseMention = (person: Person) => {
    const start = mentionMatch ? draft.slice(0, mentionMatch.index! + mentionMatch[0].lastIndexOf('@')) : draft
    updateDraft(`${start}@${person.full_name || person.email} `)
    setMentionIds((current) => current.includes(person.id) ? current : [...current, person.id])
    textRef.current?.focus()
  }

  const enablePush = async () => {
    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') return toast.error('Browser notifications were not allowed')
      const config = await fetch('/api/push').then((response) => response.json())
      if (!config.enabled) return toast.error('Push notifications are not configured yet')
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(config.publicKey) })
      const response = await fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription) })
      if (!response.ok) throw new Error('Subscription could not be saved')
      setPushState('on'); toast.success('Browser notifications enabled')
    } catch (error: any) { toast.error(error?.message || 'Could not enable browser notifications') }
  }

  const replyPreview = (reply: Message | null): Message['reply'] => reply
    ? { id: reply.id, body: reply.body, message_type: reply.message_type, sender: { full_name: reply.sender?.full_name ?? 'Team member' } }
    : null

  const confirmSent = (channelId: string, localId: string, saved: Message, extra: Partial<Message> = {}) => {
    patchMessages(channelId, (list) => list.some((message) => message.id === saved.id)
      ? list.filter((message) => message.id !== localId)
      : list.map((message) => message.id === localId ? { ...saved, ...extra } : message))
    setChannels((all) => all.map((channel) => channel.id === channelId ? { ...channel, last_message: saved, updated_at: saved.created_at } : channel))
    void fetch(`/api/chat/messages/${saved.id}/notify`, { method: 'POST' }).catch(() => {})
  }
  const markFailed = (channelId: string, localId: string) => patchMessages(channelId, (list) => list.map((message) => message.id === localId ? { ...message, local: 'failed' } : message))

  /** Optimistic text send. Failed sends stay in the thread with a Retry —
   *  the same client id makes a retry safe even if the first try got through. */
  const postText = async (channelId: string, optimistic: Message) => {
    patchMessages(channelId, (list) => list.some((message) => message.id === optimistic.id) ? list.map((message) => message.id === optimistic.id ? optimistic : message) : [...list, optimistic])
    setChannels((all) => all.map((channel) => channel.id === channelId ? { ...channel, last_message: optimistic } : channel))
    try {
      const res = await fetch(`/api/chat/channels/${channelId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: optimistic.body, reply_to_id: optimistic.reply?.id, mention_user_ids: optimistic.pending_mentions ?? [], client_id: optimistic.client_id }) })
      const data = await readJson(res)
      if (!res.ok) throw new Error(data.error ?? 'Message failed')
      confirmSent(channelId, optimistic.id, data, { reply: optimistic.reply })
    } catch (error: any) {
      markFailed(channelId, optimistic.id)
      toast.error(error?.message === 'Failed to fetch' ? 'You’re offline — message not sent' : error?.message || 'Message not sent')
    }
  }

  const sendText = () => {
    const text = draft.trim()
    if (!text || !selectedId) return
    const clientId = newClientId()
    const mentions = mentionIds.filter((id) => {
      const person = channelPeople.find((candidate) => candidate.id === id)
      return !!person && text.toLowerCase().includes(`@${(person.full_name || person.email || '').toLowerCase()}`)
    })
    const optimistic: Message = {
      id: `pending-${clientId}`, client_id: clientId, channel_id: selectedId, sender_id: me, body: text,
      message_type: 'text', created_at: new Date().toISOString(), sender: myProfile,
      reply: replyPreview(replying), reactions: [], local: 'pending', pending_mentions: mentions,
    }
    nearBottomRef.current = true
    setDraft(''); setMentionIds([]); setReplying(null)
    window.clearTimeout(typingStopRef.current); sendRoom({ typing: false })
    void postText(selectedId, optimistic)
  }

  /** Files go straight to private storage with a one-time signed URL, then
   *  become a message — no size squeeze through the web server. */
  const postFile = async (channelId: string, optimistic: Message) => {
    const file = optimistic.local_file!
    patchMessages(channelId, (list) => list.some((message) => message.id === optimistic.id) ? list.map((message) => message.id === optimistic.id ? optimistic : message) : [...list, optimistic])
    setChannels((all) => all.map((channel) => channel.id === channelId ? { ...channel, last_message: optimistic } : channel))
    try {
      const ticketRes = await fetch(`/api/chat/channels/${channelId}/upload-url`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: file.name, type: file.type, size: file.size }) })
      const ticket = await readJson(ticketRes)
      if (!ticketRes.ok) throw new Error(ticket.error ?? 'Upload failed')
      const { error: uploadError } = await supabase.storage.from('chat-attachments').uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: file.type })
      if (uploadError) throw new Error(uploadError.message)
      const res = await fetch(`/api/chat/channels/${channelId}/upload`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attachment_path: ticket.path, name: file.name, type: file.type, size: file.size,
          duration: optimistic.voice_duration_seconds ?? 0, waveform: optimistic.voice_waveform ?? null,
          reply_to_id: optimistic.reply?.id ?? null, client_id: optimistic.client_id,
        }),
      })
      const data = await readJson(res)
      if (!res.ok) throw new Error(data.error ?? 'Upload failed')
      confirmSent(channelId, optimistic.id, data, { reply: optimistic.reply })
      if (optimistic.attachment_url?.startsWith('blob:')) window.setTimeout(() => URL.revokeObjectURL(optimistic.attachment_url!), 60_000)
    } catch (error: any) {
      markFailed(channelId, optimistic.id)
      toast.error(error?.message === 'Failed to fetch' ? 'You’re offline — not sent' : error?.message || 'Upload failed')
    }
  }

  const sendFile = (file: File, voice?: { duration: number; waveform: number[] }) => {
    if (!selectedId) return
    if (file.size > 20 * 1024 * 1024) return toast.error('Files must be 20MB or smaller')
    const clientId = newClientId()
    const messageType = file.type.startsWith('audio/') ? 'voice' : file.type.startsWith('image/') ? 'image' : 'file'
    const optimistic: Message = {
      id: `pending-${clientId}`, client_id: clientId, channel_id: selectedId, sender_id: me, body: null,
      message_type: messageType, attachment_url: URL.createObjectURL(file), attachment_name: file.name, attachment_type: file.type,
      attachment_size: file.size, voice_duration_seconds: voice?.duration ?? null, voice_waveform: voice?.waveform ?? null,
      created_at: new Date().toISOString(), sender: myProfile, reactions: [], reply: replyPreview(replying),
      local: 'pending', local_file: file,
    }
    nearBottomRef.current = true
    setReplying(null)
    void postFile(selectedId, optimistic)
  }

  const retry = (message: Message) => {
    const retried: Message = { ...message, local: 'pending', created_at: new Date().toISOString() }
    if (message.local_file) void postFile(message.channel_id, retried)
    else void postText(message.channel_id, retried)
  }
  const discard = (message: Message) => patchMessages(message.channel_id, (list) => list.filter((item) => item.id !== message.id))

  /* ───────── voice recording: hold the mic (release to send, slide left to
     cancel) or tap it to record hands-free, then Send or Cancel ───────── */
  const announceTimer = useRef<number>()
  const startToken = useRef(0)
  const finishRecording = async () => {
    window.clearInterval(announceTimer.current)
    setRecordMode(null); setSlide(0)
    sendRoom({ typing: false, recording: false })
    const clip = await recorder.finish()
    if (clip) sendFile(clip.file, { duration: clip.duration, waveform: clip.waveform })
    else toast.error('That voice message was too short')
  }
  const cancelRecording = () => {
    startToken.current += 1
    window.clearInterval(announceTimer.current)
    holdRef.current = null
    setRecordMode(null); setSlide(0)
    recorder.cancel()
    sendRoom({ typing: false, recording: false })
  }
  const recorder = useVoiceRecorder(() => { toast.success('Voice messages can be up to 5 minutes — sending'); void finishRecording() })
  const beginRecording = async (mode: 'hold' | 'locked') => {
    if (recordModeRef.current) return
    setRecordMode('starting')
    stopVoice()
    const token = ++startToken.current
    try {
      await recorder.start()
      if (token !== startToken.current) { recorder.cancel(); return }
      // If the finger was already lifted (e.g. while the permission prompt was up), switch to hands-free.
      setRecordMode(mode === 'hold' && holdRef.current ? 'hold' : 'locked')
      sendRoom({ typing: false, recording: true })
      announceTimer.current = window.setInterval(() => sendRoom({ typing: false, recording: true }), 4000)
    } catch (error: any) {
      setRecordMode(null)
      holdRef.current = null
      toast.error(error?.name === 'NotAllowedError' ? 'Allow microphone access in your browser to record voice messages' : error?.message || 'Could not start recording')
    }
  }
  useEffect(() => {
    if (!recordMode) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') cancelRecording() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => () => { if (recordModeRef.current) cancelRecording() }, [selectedId]) // eslint-disable-line react-hooks/exhaustive-deps

  const micHandlers = {
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || recordMode) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      holdRef.current = { x: event.clientX, at: Date.now() }
      void beginRecording('hold')
    },
    onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!holdRef.current) return
      const dx = Math.min(0, event.clientX - holdRef.current.x)
      setSlide(dx)
      if (dx < -110) cancelRecording()
    },
    onPointerUp: () => {
      const hold = holdRef.current
      holdRef.current = null
      setSlide(0)
      if (!hold) return
      if (Date.now() - hold.at < 400 || recordModeRef.current !== 'hold') { lockedAtRef.current = Date.now(); setRecordMode((mode) => mode ? 'locked' : mode) }
      else void finishRecording()
    },
    onPointerCancel: () => { holdRef.current = null; setSlide(0); setRecordMode((mode) => mode ? 'locked' : mode) },
    // Keyboard users: Enter/Space on the mic starts hands-free recording.
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => { if (event.detail === 0 && !recordMode) void beginRecording('locked') },
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
  }

  const react = async (message: Message, emoji: string) => {
    const has = (message.reactions ?? []).some((reaction) => reaction.user_id === me && reaction.emoji === emoji)
    patchMessages(message.channel_id, (list) => list.map((item) => item.id === message.id
      ? { ...item, reactions: has ? (item.reactions ?? []).filter((reaction) => !(reaction.user_id === me && reaction.emoji === emoji)) : [...(item.reactions ?? []), { emoji, user_id: me }] }
      : item))
    const res = await fetch(`/api/chat/messages/${message.id}/reactions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emoji }) }).catch(() => null)
    if (!res?.ok) { toast.error('Couldn’t react — try again'); scheduleRefresh() }
  }

  const markPlayed = (message: Message) => {
    if (message.sender_id === me || playedLocally.has(message.id)) return
    setPlayedLocally((current) => new Set(current).add(message.id))
    void fetch(`/api/chat/messages/${message.id}/played`, { method: 'POST' }).catch(() => {})
  }

  const reactionGroups = (message: Message) => Object.entries((message.reactions ?? []).reduce<Record<string, string[]>>((acc, reaction) => { (acc[reaction.emoji] ??= []).push(reaction.user_id); return acc }, {}))
  const lastMineId = useMemo(() => [...messages].reverse().find((message) => message.sender_id === me && !isLocal(message))?.id, [messages, me])
  const statusFor = (message: Message) => {
    const receipts = message.receipts ?? []
    const read = receipts.filter((receipt) => receipt.read_at).length
    if (read) return <><CheckCheck className="w-3 h-3 text-brand-600" /> {selected?.kind === 'direct' ? 'Seen' : `Seen by ${read}`}</>
    if (receipts.some((receipt) => receipt.delivered_at)) return <><CheckCheck className="w-3 h-3" /> Delivered</>
    return <><Check className="w-3 h-3" /> Sent</>
  }

  if (loading) return <div className="h-[70vh] flex items-center justify-center text-sm text-gray-500">Opening Mesh Chat…</div>

  const older = olderState[selectedId] ?? 'idle'
  const recordingActive = !!recordMode

  return <div className="-mx-4 sm:-mx-6 -my-6 h-[calc(100dvh-3.5rem)] lg:h-screen flex bg-white overflow-hidden">
    <aside className={`${mobileList ? 'flex' : 'hidden'} md:flex w-full md:w-80 lg:w-96 border-r border-gray-200 flex-col bg-paper-50`}>
      <div className="p-4 border-b border-gray-200">
        <div className="flex items-center justify-between mb-3"><div><h1 className="text-xl font-semibold text-gray-900">Mesh Chat</h1><p className="text-xs text-gray-500">{onlineIds.size} active now</p></div><div className="flex gap-1"><button onClick={enablePush} disabled={pushState !== 'off'} className={`w-9 h-9 rounded-lg flex items-center justify-center ${pushState === 'on' ? 'bg-green-100 text-green-700' : 'bg-white border border-gray-200 text-gray-500'}`} title={pushState === 'on' ? 'Browser notifications enabled' : 'Enable browser notifications'}><BellRing className="w-4 h-4" /></button><button onClick={() => setShowCreate(true)} className="w-9 h-9 rounded-lg bg-brand-600 text-white flex items-center justify-center" title="New conversation"><Plus className="w-4 h-4" /></button></div></div>
        <div className="relative"><Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" /><input value={search} onChange={(e) => setSearch(e.target.value)} className={`${inputClass} pl-9`} placeholder="Search conversations" /></div>
      </div>
      <div className="flex-1 overflow-y-auto py-2">
        {filtered.map((channel) => { const active = channel.id === selectedId; const other = channel.members?.find((m) => m.user_id !== me)?.profile; const last = channel.last_message
          return <button key={channel.id} onMouseEnter={() => { if (!(channel.id in byChannel)) void loadMessages(channel.id) }} onClick={() => { setSelectedId(channel.id); setMobileList(false); window.history.replaceState(null, '', `/chat?channel=${channel.id}`) }} className={`w-full text-left px-4 py-3 flex items-center gap-3 border-l-2 ${active ? 'bg-white border-brand-600' : 'border-transparent hover:bg-white/70'}`}>
            {channel.kind === 'direct' ? <div className="relative"><Avatar person={other} />{other && onlineIds.has(other.id) && <span className="absolute right-0 bottom-0 w-2.5 h-2.5 rounded-full bg-green-500 border-2 border-paper-50" />}</div> : <div className="w-9 h-9 rounded-lg bg-brand-100 text-brand-700 flex items-center justify-center flex-shrink-0">{channel.kind === 'channel' ? <Hash className="w-4 h-4" /> : <Users className="w-4 h-4" />}</div>}
            <div className="min-w-0 flex-1"><div className="flex items-center gap-1"><p className={`text-sm truncate ${channel.unread_count ? 'font-semibold text-gray-900' : 'font-medium text-gray-900'}`}>{titleFor(channel)}</p>{channel.is_private && channel.kind === 'channel' && <Lock className="w-3 h-3 text-gray-400" />}{last && <span className="ml-auto pl-2 text-[10px] text-gray-400 flex-shrink-0">{dubaiDay(last.created_at) === dubaiDay(new Date().toISOString()) ? timeOnly(last.created_at) : dayLabel(last.created_at)}</span>}</div><p className={`text-xs truncate ${channel.unread_count ? 'text-gray-700' : 'text-gray-500'}`}>{last ? `${last.sender_id === me ? 'You: ' : ''}${previewFor(last) ?? ''}` : channel.description || 'No messages yet'}</p></div>
            {!!channel.unread_count && <span className="min-w-5 h-5 px-1 rounded-full bg-brand-600 text-white text-[10px] font-bold flex items-center justify-center">{channel.unread_count > 99 ? '99+' : channel.unread_count}</span>}
          </button> })}
        {!filtered.length && <div className="text-center px-6 py-16"><MessageCircle className="w-8 h-8 text-gray-300 mx-auto mb-2" /><p className="text-sm text-gray-500">No conversations found</p></div>}
      </div>
    </aside>

    <section className={`${mobileList ? 'hidden' : 'flex'} md:flex flex-1 min-w-0 flex-col relative`}>
      {!selected ? <div className="flex-1 flex flex-col items-center justify-center text-center p-8"><MessageCircle className="w-12 h-12 text-brand-200 mb-3" /><h2 className="font-semibold text-gray-900">Start a conversation</h2><p className="text-sm text-gray-500 mt-1">Choose a channel or create a new chat.</p></div> : <>
        <header className="h-16 px-3 sm:px-5 border-b border-gray-200 flex items-center gap-3 flex-shrink-0"><button className="md:hidden p-1.5" onClick={() => setMobileList(true)} aria-label="Back to conversations"><ArrowLeft className="w-5 h-5" /></button><div className="w-9 h-9 rounded-lg bg-brand-100 text-brand-700 flex items-center justify-center">{selected.kind === 'direct' ? <MessageCircle className="w-4 h-4" /> : selected.kind === 'channel' ? <Hash className="w-4 h-4" /> : <Users className="w-4 h-4" />}</div><div className="min-w-0"><h2 className="font-semibold text-gray-900 truncate">{titleFor(selected)}</h2><p className={`text-xs truncate ${typingLine ? 'text-brand-600' : 'text-gray-500'}`}>{typingLine || (selected.kind === 'direct' ? (onlineIds.has(channelPeople[0]?.id) ? 'Active now' : 'Offline') : selected.description || `${selected.is_private ? selected.members?.length ?? 0 : people.length + 1} members · ${channelPeople.filter((person) => onlineIds.has(person.id)).length + 1} active`)}</p></div><span className="ml-auto hidden sm:flex items-center gap-1 text-[10px] text-gray-400" title={selected.kind === 'channel' && !selected.is_private ? 'Everyone on the team can read this channel. Clients and contractors never can.' : 'Only the people in this conversation can read it.'}><Lock className="w-3 h-3" />{selected.kind === 'channel' && !selected.is_private ? 'Team only' : 'Private'}</span></header>
        <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 bg-paper-0">
          {!hasCache && !messageError ? <div className="space-y-4 py-6 animate-pulse">{[60, 40, 72, 30].map((width, index) => <div key={index} className={`flex ${index % 2 ? 'justify-end' : ''}`}><div className="h-9 rounded-2xl bg-gray-100" style={{ width: `${width}%` }} /></div>)}</div>
            : messageError && !messages.length ? <div className="mx-auto mt-12 max-w-sm rounded-xl border border-red-200 bg-red-50 p-4 text-center"><p className="text-sm font-medium text-red-700">Messages didn’t load</p><p className="mt-1 text-xs text-red-600">{messageError}</p><button onClick={() => loadMessages(selectedId)} className="btn-secondary btn-sm mt-3">Try again</button></div>
            : !messages.length ? <div className="text-center py-20"><div className="w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center mx-auto mb-3"><MessageCircle className="w-6 h-6" /></div><h3 className="font-medium text-gray-900">This is the beginning of {titleFor(selected)}</h3><p className="text-sm text-gray-500 mt-1">Send the first message — or hold the mic to send a voice message.</p></div>
            : <>
              <div className="text-center py-2 text-[11px] text-gray-400">{older === 'loading' ? 'Loading earlier messages…' : older === 'done' ? `This is the beginning of ${titleFor(selected)}` : <button onClick={() => void loadOlder()} className="hover:text-brand-600">Load earlier messages</button>}</div>
              {messages.map((message, index) => {
                const mine = message.sender_id === me; const previous = messages[index - 1]
                const newDay = !previous || dubaiDay(previous.created_at) !== dubaiDay(message.created_at)
                const grouped = !newDay && previous?.sender_id === message.sender_id && +new Date(message.created_at) - +new Date(previous.created_at) < GROUP_GAP
                const voicePlayed = mine ? (message.plays ?? []).some((play) => play.user_id !== me) : (message.plays ?? []).some((play) => play.user_id === me) || playedLocally.has(message.id)
                return <div key={message.id}>
                  {newDay && <div className="flex justify-center my-4"><span className="px-3 py-1 rounded-full bg-paper-100 text-[11px] font-medium text-gray-500">{dayLabel(message.created_at)}</span></div>}
                  <div className={`group flex gap-2.5 ${grouped ? 'pt-0.5' : 'pt-3'} ${mine ? 'flex-row-reverse' : ''}`}>
                    <div className="w-8 flex-shrink-0">{!grouped && <Avatar person={message.sender} size="sm" />}</div>
                    <div className={`max-w-[82%] sm:max-w-[70%] ${mine ? 'items-end' : 'items-start'} flex flex-col`}>
                      {!grouped && <div className={`flex items-baseline gap-2 mb-1 ${mine ? 'flex-row-reverse' : ''}`}><span className="text-xs font-medium text-gray-700">{mine ? 'You' : message.sender?.full_name || message.sender?.email}</span><span className="text-[10px] text-gray-400">{timeOnly(message.created_at)}</span></div>}
                      <div className="relative">
                        <div className={`rounded-2xl px-3.5 py-2 text-sm shadow-sm transition-opacity ${message.local === 'pending' ? 'opacity-70' : ''} ${message.local === 'failed' ? 'ring-1 ring-red-300' : ''} ${mine ? `bg-brand-600 text-white ${grouped ? 'rounded-tr-md' : 'rounded-tr-sm'}` : `bg-white border border-gray-100 text-gray-800 ${grouped ? 'rounded-tl-md' : 'rounded-tl-sm'}`}`}>
                          {message.deleted_at ? <p className={`italic ${mine ? 'text-white/70' : 'text-gray-400'}`}>Message deleted</p> : <>
                            {message.reply && <div className={`mb-2 border-l-2 pl-2 text-xs ${mine ? 'border-white/50 text-white/75' : 'border-brand-300 text-gray-500'}`}><span className="font-medium">{message.reply.sender?.full_name}</span><p className="truncate max-w-xs">{message.reply.body || (message.reply.message_type === 'voice' ? '🎤 Voice message' : 'Attachment')}</p></div>}
                            {message.message_type === 'image' && message.attachment_url && <a href={message.attachment_url} target="_blank" rel="noreferrer"><img src={message.attachment_url} alt={message.attachment_name || 'Shared image'} className="rounded-lg max-h-72 max-w-full mb-1" /></a>}
                            {message.message_type === 'voice' && <VoiceMessage id={message.id} url={message.attachment_url} duration={message.voice_duration_seconds} waveform={message.voice_waveform} mine={mine} pending={message.local === 'pending'} played={voicePlayed} attachmentType={message.attachment_type} onPlayed={() => markPlayed(message)} onUnavailable={() => loadMessages(selectedId)} />}
                            {message.message_type === 'file' && message.attachment_url && <a href={message.attachment_url} target="_blank" rel="noreferrer" className={`flex items-center gap-2 min-w-[200px] ${mine ? 'text-white' : 'text-brand-700'}`}><FileText className="w-5 h-5" /><span className="truncate underline">{message.attachment_name || 'Download file'}</span></a>}
                            {message.body && <MessageText body={message.body} people={people} mine={mine} />}
                          </>}
                        </div>
                        {!isLocal(message) && !message.deleted_at && <div className={`absolute top-0 ${mine ? 'right-full mr-1' : 'left-full ml-1'} hidden group-hover:flex bg-white border border-gray-200 rounded-lg shadow-sm p-0.5 z-10`}><button onClick={() => { setReplying(message); textRef.current?.focus() }} className="p-1.5 text-gray-500 hover:text-brand-600" title="Reply"><Reply className="w-3.5 h-3.5" /></button>{QUICK_REACTIONS.slice(0, 3).map((emoji) => <button key={emoji} onClick={() => react(message, emoji)} className="p-1 text-xs hover:bg-gray-100 rounded">{emoji}</button>)}</div>}
                      </div>
                      {!!reactionGroups(message).length && <div className="flex flex-wrap gap-1 mt-1">{reactionGroups(message).map(([emoji, users]) => <button key={emoji} onClick={() => react(message, emoji)} className={`rounded-full border px-1.5 py-0.5 text-[11px] ${users.includes(me) ? 'border-brand-300 bg-brand-50' : 'border-gray-200 bg-white'}`}>{emoji} {users.length}</button>)}</div>}
                      {message.local === 'failed' ? <div className="mt-1 flex items-center gap-2 text-[11px] text-red-600"><span>Not sent</span><button onClick={() => retry(message)} className="font-semibold underline">Retry</button><button onClick={() => discard(message)} className="text-gray-400 hover:text-gray-600">Remove</button></div>
                        : message.local === 'pending' ? <div className="mt-1 text-[10px] text-gray-400">Sending…</div>
                        : mine && message.id === lastMineId ? <div className="mt-1 flex items-center gap-1 text-[10px] text-gray-400">{statusFor(message)}</div> : null}
                    </div>
                  </div>
                </div> })}
            </>}
        </div>
        {!!newBelow && <button onClick={jumpToBottom} className="absolute left-1/2 -translate-x-1/2 bottom-28 z-20 rounded-full bg-brand-600 text-white text-xs font-medium px-3 py-1.5 shadow-lg flex items-center gap-1"><ArrowDown className="w-3.5 h-3.5" /> New messages</button>}
        <footer className="border-t border-gray-200 bg-white p-2.5 sm:p-4 pb-[max(0.625rem,env(safe-area-inset-bottom))] flex-shrink-0">
          {!!typingLine && <p className="max-w-4xl mx-auto mb-1 text-xs text-gray-500 animate-pulse">{typingLine}</p>}
          {replying && <div className="max-w-4xl mx-auto mb-2 flex items-center gap-2 bg-paper-50 border-l-2 border-brand-500 rounded-r-lg px-3 py-2"><Reply className="w-3.5 h-3.5 text-brand-600" /><div className="min-w-0 flex-1"><p className="text-[10px] font-medium text-brand-700">Replying to {replying.sender_id === me ? 'yourself' : replying.sender?.full_name}</p><p className="text-xs text-gray-500 truncate">{replying.body || (replying.message_type === 'voice' ? '🎤 Voice message' : replying.attachment_name || 'Attachment')}</p></div><button onClick={() => setReplying(null)} aria-label="Cancel reply"><X className="w-4 h-4 text-gray-400" /></button></div>}
          <div className="max-w-4xl mx-auto flex items-end gap-2">
            <input ref={fileRef} type="file" className="hidden" accept="image/*,application/pdf,audio/*" onChange={(e) => { const file = e.target.files?.[0]; if (file) sendFile(file); e.target.value = '' }} />
            {recordingActive ? <button onClick={cancelRecording} className="w-11 h-11 flex items-center justify-center rounded-xl text-gray-500 hover:bg-red-50 hover:text-red-600 flex-shrink-0" title="Cancel voice message (Esc)" aria-label="Cancel voice message"><Trash2 className="w-5 h-5" /></button>
              : <button onClick={() => fileRef.current?.click()} className="w-11 h-11 flex items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100 flex-shrink-0" title="Attach a file" aria-label="Attach a file"><Paperclip className="w-5 h-5" /></button>}
            {recordingActive ? <div className="flex-1 h-11 border border-red-200 bg-red-50 rounded-xl flex items-center px-3 gap-3 overflow-hidden" style={{ transform: slide ? `translateX(${slide / 3}px)` : undefined }}>
                <span className="w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse flex-shrink-0" />
                <span className="text-sm text-red-700 tabular-nums w-10 flex-shrink-0">{clock(recorder.seconds)}</span>
                <div className="flex-1 min-w-0 flex justify-end overflow-hidden"><Waveform bars={recorder.levels.length ? recorder.levels : [8]} mine={false} live /></div>
                <span className="text-xs text-gray-500 flex-shrink-0">{recordMode === 'hold' ? (slide < -40 ? 'Release to cancel' : '‹ Slide to cancel') : recordMode === 'starting' ? 'Starting…' : 'Recording'}</span>
              </div>
              : <div className="relative flex-1">{!!mentionSuggestions.length && <div className="absolute bottom-full left-0 right-0 mb-1 rounded-lg border border-gray-200 bg-white shadow-lg overflow-hidden z-20">{mentionSuggestions.map((person) => <button type="button" key={person.id} onClick={() => chooseMention(person)} className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50"><Avatar person={person} size="sm" /><span className="text-sm">{person.full_name || person.email}</span></button>)}</div>}<textarea ref={textRef} rows={1} value={draft} onChange={(e) => updateDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !mentionSuggestions.length) { e.preventDefault(); sendText() } }} className={`${inputClass} min-h-10 max-h-32 resize-none py-2.5`} placeholder={`Message ${titleFor(selected)} · type @ to mention`} /></div>}
            {draft.trim() && !recordingActive
              ? <button key="send-text" onClick={sendText} className="w-11 h-11 rounded-xl bg-brand-600 text-white flex items-center justify-center flex-shrink-0" aria-label="Send message"><Send className="w-4 h-4" /></button>
              : recordMode === 'locked'
                ? <button key="send-voice" onClick={() => { if (Date.now() - lockedAtRef.current > 500) void finishRecording() }} className="w-11 h-11 rounded-xl bg-brand-600 text-white flex items-center justify-center flex-shrink-0" title="Send voice message" aria-label="Send voice message"><Send className="w-4 h-4" /></button>
                : <button key="mic" {...micHandlers} className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 select-none touch-none transition-transform ${recordMode === 'hold' ? 'bg-red-500 text-white scale-110 shadow-lg' : 'text-gray-500 hover:bg-gray-100'}`} title="Hold to record a voice message, or tap for hands-free" aria-label="Record voice message"><Mic className="w-5 h-5" /></button>}
          </div>
          <p className="hidden sm:block max-w-4xl mx-auto text-[10px] text-gray-400 mt-1.5 pl-12">{recordingActive ? 'Esc to cancel · voice messages up to 5 minutes' : 'Enter to send · Shift + Enter for a new line · hold the mic for a voice message · files up to 20MB'}</p>
        </footer>
      </>}
    </section>

    <Modal isOpen={showCreate} onClose={() => setShowCreate(false)} title="New conversation" size="md"><CreateConversation people={people} onClose={() => setShowCreate(false)} onCreated={(id) => { loadChannels(true).then(() => { setSelectedId(id); setMobileList(false) }) }} /></Modal>
  </div>
}
