'use client'

import { createContext, useContext, useState, useCallback, type ReactNode } from 'react'

export interface PendingAction {
  id: string
  tool: string
  args: Record<string, unknown>
  summary: string
  details: Record<string, unknown>
  notes?: string[]
  state?: 'pending' | 'confirming' | 'done' | 'cancelled' | 'error'
}

export interface Message {
  role: 'user' | 'assistant'
  content: string
  /** Follow-up question chips Aether suggested after this reply. */
  suggestions?: string[]
  /** Actions Aether prepared that wait for the user's Confirm. */
  actions?: PendingAction[]
  /** True while the reply is still streaming in. */
  streaming?: boolean
  /** "Looking up the client…" while tools run. */
  status?: string
}
export interface ClientContext { name: string }

interface PendingPrompt { text: string; nonce: number }

interface AiChatState {
  open: boolean
  setOpen: (open: boolean) => void
  messages: Message[]
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>
  loading: boolean
  setLoading: (loading: boolean) => void
  error: string
  setError: (error: string) => void
  clientContext: ClientContext | null
  setClientContext: (context: ClientContext | null) => void
  clearClientContext: () => void
  /** Set by ask(), consumed once by AiChat's effect, then cleared. */
  pendingPrompt: PendingPrompt | null
  clearPendingPrompt: () => void
  /** Open Aether, optionally scoped to a client, and send this prompt immediately. */
  ask: (prompt: string, context?: ClientContext) => void
  /** Start a fresh conversation (keeps the client tag). */
  resetConversation: () => void
}

const AiChatCtx = createContext<AiChatState | null>(null)

const WELCOME: Message = {
  role: 'assistant',
  content: "I'm **Aether**. Ask me about clients, work delivered, tasks, meetings, leads or money (if you have finance access) — or tap the mic and just talk. I do the maths exactly, and I can prepare tasks, expenses and leads for you to confirm.",
}

export function AiChatProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([WELCOME])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [clientContext, setClientContext] = useState<ClientContext | null>(null)
  const [pendingPrompt, setPendingPrompt] = useState<PendingPrompt | null>(null)

  const clearClientContext = useCallback(() => setClientContext(null), [])
  const clearPendingPrompt = useCallback(() => setPendingPrompt(null), [])

  const ask = useCallback((prompt: string, context?: ClientContext) => {
    if (context) setClientContext(context)
    setOpen(true)
    setPendingPrompt({ text: prompt, nonce: Date.now() })
  }, [])

  const resetConversation = useCallback(() => { setMessages([WELCOME]); setError('') }, [])

  return (
    <AiChatCtx.Provider value={{
      open, setOpen, messages, setMessages, loading, setLoading, error, setError,
      clientContext, setClientContext, clearClientContext, pendingPrompt, clearPendingPrompt, ask, resetConversation,
    }}>
      {children}
    </AiChatCtx.Provider>
  )
}

export function useAiChat() {
  const ctx = useContext(AiChatCtx)
  if (!ctx) throw new Error('useAiChat must be used within AiChatProvider')
  return ctx
}
