/**
 * Thin Gemini REST helpers for Aether (this repo's own free-tier key,
 * GEMINI_API_KEY — never Celine's). No SDK: plain fetch keeps the bundle small.
 */

export const CHAT_MODEL = 'gemini-2.5-flash'
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models'

function key() {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured')
  return apiKey
}

export async function callGemini(body: any, model = CHAT_MODEL): Promise<any> {
  const res = await fetch(`${BASE}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(friendly(data?.error?.message, res.status))
  return data
}

/**
 * Streamed generateContent (SSE). Yields each chunk's candidate parts as they
 * arrive — text parts can be forwarded to the user immediately; functionCall
 * parts (with their thoughtSignature) are collected by the caller.
 */
export async function* streamGemini(body: any, model = CHAT_MODEL): AsyncGenerator<any[]> {
  const res = await fetch(`${BASE}/${model}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
    body: JSON.stringify(body),
  })
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null)
    throw new Error(friendly(data?.error?.message ?? data?.[0]?.error?.message, res.status))
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let idx: number
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line.startsWith('data:')) continue
      const json = line.slice(5).trim()
      if (!json) continue
      let chunk: any
      try { chunk = JSON.parse(json) } catch { continue }
      if (chunk?.error) throw new Error(friendly(chunk.error.message, chunk.error.code))
      const parts = chunk?.candidates?.[0]?.content?.parts
      if (Array.isArray(parts) && parts.length) yield parts
    }
  }
}

function friendly(message: string | undefined, status: number) {
  if (status === 429 || /quota|rate/i.test(message ?? '')) return 'Aether is getting a lot of questions right now (free-tier limit). Please try again in a minute.'
  return message ?? `Gemini error (${status})`
}

const AUDIO_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/flac', 'audio/3gpp']

/** Normalise a recorder's MIME type to one Gemini accepts. */
export function audioMime(type: string | null | undefined): string | null {
  const base = (type ?? '').split(';')[0].trim().toLowerCase()
  if (!base) return null
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4'
  if (base === 'video/webm') return 'audio/webm'
  if (base === 'video/mp4') return 'audio/mp4'
  return AUDIO_TYPES.includes(base) ? base : null
}

/** Speech → text with Gemini's audio input. Returns '' for silence. */
export async function transcribeAudio(base64: string, mimeType: string): Promise<string> {
  const data = await callGemini({
    contents: [{
      role: 'user',
      parts: [
        { inline_data: { mime_type: mimeType, data: base64 } },
        { text: 'Transcribe this voice command for a business assistant, word for word, in the language spoken (English, Arabic or Urdu are common; keep names, numbers and currencies like AED/PKR exactly). Output ONLY the transcript — no quotes, labels or commentary. If there is no intelligible speech, output nothing.' },
      ],
    }],
    generationConfig: { temperature: 0, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
  })
  return (data.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text).filter(Boolean).join(' ').trim()
}
