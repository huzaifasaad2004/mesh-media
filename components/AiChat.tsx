'use client'

import { useRef, useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { X, Send, Loader2, ChevronDown, Mic, Square, SquarePen, Check } from 'lucide-react'
import { useAiChat, type Message, type PendingAction } from '@/components/AiChatContext'
import Markdown from '@/components/aether/Markdown'
import { useVoiceInput } from '@/components/aether/useVoiceInput'

const FALLBACK_STARTERS = [
  'What’s on my plate this week?',
  'What meetings do I have coming up?',
  'How do I submit content for client approval?',
]

const CYAN = '#2BD6D6' // Aether-only accent — never on general UI

/** Hide the trailing [[followups: …]] marker while a reply is still streaming in. */
const visibleText = (m: Message) => m.content.replace(/\[\[[\s\S]*$/, '').trimEnd()

const DETAIL_LABELS: Record<string, string> = {
  amount_aed: 'Amount (AED)', due_date: 'Due', estimated_value_aed: 'Value (AED)', next_follow_up: 'Follow-up', company_name: 'Company',
}
const labelFor = (k: string) => DETAIL_LABELS[k] ?? k.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase())

export default function AiChat() {
  const router = useRouter()
  const pathname = usePathname()
  const {
    open, setOpen, messages, setMessages, loading, setLoading, error, setError,
    clientContext, clearClientContext, pendingPrompt, clearPendingPrompt, resetConversation,
  } = useAiChat()
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [starters, setStarters] = useState<string[] | null>(null)

  const voice = useVoiceInput({
    onInterim: text => { if (inputRef.current) inputRef.current.value = text },
    onFinal: text => { void send(text) },
    onError: message => setError(message),
  })

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
      if (!voice.active) setTimeout(() => inputRef.current?.focus(), 100)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, messages])

  // Role-relevant starter chips, fetched once the panel is first opened.
  useEffect(() => {
    if (!open || starters) return
    fetch('/api/ai/chat').then(r => (r.ok ? r.json() : null)).then(d => setStarters(d?.quickPrompts?.length ? d.quickPrompts : FALLBACK_STARTERS)).catch(() => setStarters(FALLBACK_STARTERS))
  }, [open, starters])

  /** Patch the last (assistant) message in place. */
  const patchLast = (fn: (m: Message) => Partial<Message>) =>
    setMessages(prev => {
      if (!prev.length) return prev
      const copy = [...prev]
      copy[copy.length - 1] = { ...copy[copy.length - 1], ...fn(copy[copy.length - 1]) }
      return copy
    })

  const send = async (text?: string) => {
    const msg = (text ?? inputRef.current?.value ?? '').trim()
    if (!msg || loading) return
    if (inputRef.current) inputRef.current.value = ''
    setError('')
    const history: Message[] = [...messages, { role: 'user', content: msg }]
    setMessages([...history, { role: 'assistant', content: '', streaming: true, status: 'Thinking…' }])
    setLoading(true)
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history.map(m => ({ role: m.role, content: m.content })), clientContext, stream: true }),
      })
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error ?? 'Aether is unavailable')
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let finished = false
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          let ev: any
          try { ev = JSON.parse(line) } catch { continue }
          if (ev.type === 'status') patchLast(() => ({ status: ev.text }))
          else if (ev.type === 'delta') patchLast(m => ({ content: m.content + ev.text, status: undefined }))
          else if (ev.type === 'action') patchLast(m => ({ actions: [...(m.actions ?? []), { ...ev.action, state: 'pending' }] }))
          else if (ev.type === 'done') {
            finished = true
            patchLast(() => ({
              content: ev.reply, suggestions: ev.suggestions ?? [], streaming: false, status: undefined,
              actions: (ev.pendingActions ?? []).map((a: PendingAction) => ({ ...a, state: 'pending' })),
            }))
          } else if (ev.type === 'error') throw new Error(ev.error)
        }
      }
      if (!finished) throw new Error('The connection dropped — try again.')
    } catch (e: any) {
      setMessages(prev => {
        const last = prev[prev.length - 1]
        if (last?.role === 'assistant' && last.streaming) {
          return last.content.trim() ? [...prev.slice(0, -1), { ...last, streaming: false, status: undefined }] : prev.slice(0, -1)
        }
        return prev
      })
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  const setActionState = (id: string, state: PendingAction['state']) =>
    setMessages(prev => prev.map(m => (m.actions?.some(a => a.id === id) ? { ...m, actions: m.actions.map(a => (a.id === id ? { ...a, state } : a)) } : m)))

  const confirmAction = async (action: PendingAction) => {
    if (loading) return
    setActionState(action.id, 'confirming')
    setLoading(true)
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmAction: { tool: action.tool, args: action.args } }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Couldn’t do that')
      setActionState(action.id, data.didWrite ? 'done' : 'error')
      setMessages(prev => [...prev, { role: 'assistant', content: data.reply }])
      if (data.didWrite) setTimeout(() => router.refresh(), 600)
    } catch (e: any) {
      setActionState(action.id, 'error')
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  // A page called ask('...') — send it once, then clear so it doesn't re-fire.
  useEffect(() => {
    if (pendingPrompt) {
      send(pendingPrompt.text)
      clearPendingPrompt()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPrompt])

  // Mesh Chat owns the bottom composer area; never cover its send/voice controls.
  if (pathname.startsWith('/chat')) return null

  const closeOnSmallScreens = () => { if (typeof window !== 'undefined' && window.innerWidth < 640) setOpen(false) }
  const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant')
  const showFollowups = !loading && lastAssistant && messages[messages.length - 1] === lastAssistant && (lastAssistant.suggestions?.length ?? 0) > 0

  return (
    <>
      {/* Floating launcher — Aether avatar with cyan ring */}
      <button
        onClick={() => setOpen(!open)}
        className="fixed bottom-6 right-6 z-50 rounded-full shadow-lg transition-all hover:scale-105 active:scale-95"
        style={{ width: 52, height: 52 }}
        title="Aether — Mesh Media AI"
        aria-label="Open Aether assistant"
      >
        {open ? (
          <span className="w-full h-full rounded-full flex items-center justify-center" style={{ background: '#151312', border: `1.5px solid ${CYAN}` }}>
            <ChevronDown className="w-5 h-5" style={{ color: CYAN }} />
          </span>
        ) : (
          <img src="/brand/aether_avatar_128.png" alt="Aether" className="w-full h-full rounded-full object-cover" />
        )}
      </button>

      {/* Chat panel — dark espresso with cyan chrome (Aether-only) */}
      {open && (
        <div
          className="fixed bottom-20 right-4 sm:right-6 z-50 w-[calc(100vw-2rem)] sm:w-[400px] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          style={{ height: 'min(620px, calc(100vh - 7rem))', background: '#151312', border: '1px solid #3A332C' }}
        >
          {/* Header */}
          <div className="flex items-center gap-2.5 px-4 py-3" style={{ borderBottom: '1px solid #2A2420' }}>
            <img src="/brand/aether_avatar_64.png" alt="Aether" className="w-9 h-9 rounded-full object-cover" />
            <div className="flex-1 min-w-0">
              <p className="font-semibold" style={{ color: '#F7F2E9', fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 17 }}>Aether</p>
              <p className="text-xs" style={{ color: CYAN }}>Your brand concierge</p>
            </div>
            {messages.length > 1 && (
              <button onClick={() => !loading && resetConversation()} className="opacity-60 hover:opacity-100 disabled:opacity-30" style={{ color: '#F3EEE6' }} aria-label="New conversation" title="New conversation" disabled={loading}>
                <SquarePen className="w-4 h-4" />
              </button>
            )}
            <button onClick={() => setOpen(false)} className="opacity-60 hover:opacity-100" style={{ color: '#F3EEE6' }} aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Client-scoped context chip — set via useAiChat().ask(prompt, { name }) */}
          {clientContext && (
            <div className="flex items-center gap-1.5 px-4 py-1.5" style={{ borderBottom: '1px solid #2A2420' }}>
              <span className="text-[11px] px-2 py-0.5 rounded-full inline-flex items-center gap-1" style={{ background: 'rgba(43,214,214,0.12)', color: CYAN }}>
                Talking about: {clientContext.name}
                <button onClick={clearClientContext} aria-label="Clear client context" className="hover:opacity-70">
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            </div>
          )}

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3" aria-live="polite">
            {messages.map((m, i) => (
              <div key={i} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                {(m.content || !m.streaming) && (
                  <div
                    className={`max-w-[88%] px-3 py-2 rounded-xl text-sm leading-relaxed ${m.role === 'user' ? 'rounded-br-sm whitespace-pre-wrap' : 'rounded-bl-sm'}`}
                    style={m.role === 'user'
                      ? { background: '#2A2420', color: '#E0D6C4' }
                      : { background: '#1C1815', color: '#C8BCA8', border: '1px solid #2A2420' }}
                  >
                    {m.role === 'user' ? m.content : <Markdown text={visibleText(m)} onNavigate={closeOnSmallScreens} />}
                  </div>
                )}
                {m.streaming && m.status && (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px]" style={{ color: '#9C9384' }}>
                    <Loader2 className="w-3 h-3 animate-spin" style={{ color: CYAN }} />
                    {m.status}
                  </div>
                )}
                {m.actions?.map(a => (
                  <ActionCard key={a.id} action={a} disabled={loading} onConfirm={() => confirmAction(a)} onCancel={() => setActionState(a.id, 'cancelled')} />
                ))}
              </div>
            ))}
            {error && <p className="text-xs text-center px-2" style={{ color: '#D98A8E' }}>{error}</p>}
            <div ref={bottomRef} />
          </div>

          {/* Starters (fresh conversation) or follow-up suggestions (after a reply) */}
          {messages.length === 1 && !loading && (
            <div className="px-3 pb-2 flex flex-wrap gap-1.5">
              {(starters ?? FALLBACK_STARTERS).map(s => (
                <button key={s} onClick={() => send(s)}
                  className="text-xs px-2.5 py-1 rounded-full transition-colors hover:opacity-90 text-left"
                  style={{ border: '1px solid #3A332C', color: '#9C9384', background: 'transparent' }}>
                  {s}
                </button>
              ))}
            </div>
          )}
          {showFollowups && (
            <div className="px-3 pb-2 flex flex-wrap gap-1.5">
              {lastAssistant!.suggestions!.map(s => (
                <button key={s} onClick={() => send(s)}
                  className="text-xs px-2.5 py-1 rounded-full transition-colors hover:opacity-90 text-left"
                  style={{ border: '1px solid rgba(43,214,214,0.35)', color: CYAN, background: 'rgba(43,214,214,0.06)' }}>
                  {s}
                </button>
              ))}
            </div>
          )}

          {/* Input */}
          <div className="px-3 pb-3">
            <div className="flex gap-2 items-center rounded-xl px-3 py-2" style={{ background: '#1C1815', border: `1px solid ${voice.active ? CYAN : '#3A332C'}` }}>
              <input
                ref={inputRef}
                className="flex-1 bg-transparent text-sm outline-none min-w-0"
                style={{ color: '#F3EEE6' }}
                placeholder={voice.state === 'listening' || voice.state === 'recording' ? 'Listening… tap ■ when done' : voice.state === 'transcribing' ? 'Transcribing…' : 'Ask Aether anything…'}
                defaultValue=""
                onKeyDown={e => e.key === 'Enter' && !e.shiftKey && send()}
                disabled={loading || voice.state === 'transcribing'}
              />
              {voice.supported && (
                <button
                  onClick={() => (voice.active ? voice.stop() : voice.start())}
                  disabled={loading || voice.state === 'transcribing'}
                  className={`w-7 h-7 rounded-lg flex items-center justify-center transition-opacity disabled:opacity-40 ${voice.state === 'listening' || voice.state === 'recording' ? 'animate-pulse' : ''}`}
                  style={voice.state === 'listening' || voice.state === 'recording' ? { background: 'rgba(43,214,214,0.15)' } : undefined}
                  aria-label={voice.active ? 'Stop listening' : 'Speak to Aether'}
                  title={voice.active ? 'Stop' : 'Speak'}
                >
                  {voice.state === 'transcribing'
                    ? <Loader2 className="w-4 h-4 animate-spin" style={{ color: CYAN }} />
                    : voice.active
                      ? <Square className="w-3.5 h-3.5" style={{ color: CYAN, fill: CYAN }} />
                      : <Mic className="w-4 h-4" style={{ color: '#9C9384' }} />}
                </button>
              )}
              <button onClick={() => send()} disabled={loading}
                className="w-7 h-7 rounded-lg flex items-center justify-center transition-opacity disabled:opacity-40"
                aria-label="Send">
                {loading ? <Loader2 className="w-4 h-4 animate-spin" style={{ color: CYAN }} /> : <Send className="w-4 h-4" style={{ color: CYAN }} />}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function ActionCard({ action, disabled, onConfirm, onCancel }: { action: PendingAction; disabled: boolean; onConfirm: () => void; onCancel: () => void }) {
  const details = Object.entries(action.details ?? {}).filter(([, v]) => v !== '—' && v !== '' && v != null)
  const state = action.state ?? 'pending'
  return (
    <div className="mt-2 w-[88%] rounded-xl px-3 py-2.5 text-xs" style={{ background: '#1A1614', border: `1px solid ${state === 'done' ? 'rgba(43,214,214,0.5)' : '#3A332C'}`, color: '#C8BCA8' }}>
      <p className="font-semibold text-[13px] mb-1" style={{ color: '#F3EEE6' }}>{action.summary}</p>
      <dl className="space-y-0.5">
        {details.map(([k, v]) => (
          <div key={k} className="flex gap-2">
            <dt className="shrink-0" style={{ color: '#7E7568' }}>{labelFor(k)}</dt>
            <dd className="min-w-0 break-words" style={{ color: '#E0D6C4' }}>{String(v)}</dd>
          </div>
        ))}
      </dl>
      {action.notes?.map(n => <p key={n} className="mt-1" style={{ color: '#D9B36A' }}>Note: {n}</p>)}
      <div className="mt-2 flex items-center gap-2">
        {state === 'pending' && (
          <>
            <button onClick={onConfirm} disabled={disabled} className="px-3 py-1 rounded-lg font-semibold disabled:opacity-40" style={{ background: CYAN, color: '#0F0D0C' }}>Confirm</button>
            <button onClick={onCancel} disabled={disabled} className="px-3 py-1 rounded-lg disabled:opacity-40" style={{ border: '1px solid #3A332C', color: '#9C9384' }}>Cancel</button>
          </>
        )}
        {state === 'confirming' && <span className="inline-flex items-center gap-1.5" style={{ color: CYAN }}><Loader2 className="w-3 h-3 animate-spin" /> Saving…</span>}
        {state === 'done' && <span className="inline-flex items-center gap-1.5" style={{ color: CYAN }}><Check className="w-3.5 h-3.5" /> Saved</span>}
        {state === 'cancelled' && <span style={{ color: '#7E7568' }}>Cancelled — nothing was saved.</span>}
        {state === 'error' && <span style={{ color: '#D98A8E' }}>Not saved.</span>}
      </div>
    </div>
  )
}
