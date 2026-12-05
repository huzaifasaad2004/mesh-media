import { callGemini } from '@/lib/ai/gemini'

/**
 * Small Gemini helpers for the content engine (free-tier GEMINI_API_KEY,
 * the same key Aether uses). Structured output via responseSchema so the
 * model hands back JSON we can validate instead of prose we have to parse.
 */

export const ENGINE_MODEL = 'gemini-2.5-flash'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isRateLimit = (e: unknown) => e instanceof Error && /free-tier limit|quota|rate/i.test(e.message)

/** Calls Gemini once more after a short pause when the free tier says "slow down". */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (!isRateLimit(e)) throw e
    await sleep(4000)
    return fn()
  }
}

function textOf(data: any): string {
  return (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => (typeof p.text === 'string' && !p.thought ? p.text : '')).join('').trim()
}

function parseJson<T>(text: string): T {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  try {
    return JSON.parse(cleaned) as T
  } catch {
    // Occasionally the model wraps the object in prose — take the outermost {…}.
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1)) as T
    throw new Error('Aether’s answer came back garbled — please try again.')
  }
}

/** Text (and optionally media) in → validated-shape JSON out. */
export async function geminiJson<T>(opts: {
  system?: string
  prompt: string
  schema: Record<string, unknown>
  /** Extra parts before the prompt (e.g. inline image / video data). */
  media?: { mime_type: string; data: string }[]
  temperature?: number
  maxOutputTokens?: number
  /** 0 = no "thinking" (fastest); a small budget helps creative quality. */
  thinkingBudget?: number
}): Promise<T> {
  const parts: any[] = [...(opts.media ?? []).map((m) => ({ inline_data: m })), { text: opts.prompt }]
  const body: any = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: opts.temperature ?? 0.8,
      maxOutputTokens: opts.maxOutputTokens ?? 8192,
      responseMimeType: 'application/json',
      responseSchema: opts.schema,
      thinkingConfig: { thinkingBudget: opts.thinkingBudget ?? 0 },
    },
  }
  if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] }
  const data = await withRetry(() => callGemini(body, ENGINE_MODEL))
  const text = textOf(data)
  if (!text) {
    const reason = data?.candidates?.[0]?.finishReason ?? data?.promptFeedback?.blockReason
    throw new Error(reason === 'SAFETY' || reason === 'PROHIBITED_CONTENT' ? 'Aether couldn’t look at that (safety filter).' : 'Aether returned nothing — please try again.')
  }
  return parseJson<T>(text)
}

/** Trim + cap a model string. */
export const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+\n/g, '\n').trim().slice(0, max) : '')

/** A clean string list from a model array. */
export const clipList = (v: unknown, maxItems: number, maxLen: number) =>
  (Array.isArray(v) ? v : []).map((x) => clip(x, maxLen)).filter(Boolean).slice(0, maxItems)
