import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { audioMime, transcribeAudio } from '@/lib/ai/gemini'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Vercel caps request bodies at ~4.5 MB; a minute of compressed speech is well under 1 MB.
const MAX_BYTES = 4 * 1024 * 1024

/**
 * Voice → text for Aether's mic button (website fallback when the browser
 * has no Web Speech API, and the phone app). Staff only. Accepts either
 * multipart form-data with an `audio` file, or a raw audio/* body.
 * Uses this repo's free-tier Gemini key — no paid speech service.
 */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res

  try {
    let bytes: ArrayBuffer
    let type: string | null
    const contentType = req.headers.get('content-type') ?? ''
    if (contentType.startsWith('multipart/form-data')) {
      const form = await req.formData()
      const file = form.get('audio')
      if (!file || typeof file === 'string') return NextResponse.json({ error: 'No audio file' }, { status: 400 })
      bytes = await file.arrayBuffer()
      type = file.type || (typeof form.get('mime') === 'string' ? String(form.get('mime')) : null)
    } else {
      bytes = await req.arrayBuffer()
      type = contentType
    }

    if (!bytes.byteLength) return NextResponse.json({ error: 'Empty recording' }, { status: 400 })
    if (bytes.byteLength > MAX_BYTES) return NextResponse.json({ error: 'Recording is too long — keep voice commands under a minute.' }, { status: 413 })
    const mime = audioMime(type)
    if (!mime) return NextResponse.json({ error: `Unsupported audio type: ${type || 'unknown'}` }, { status: 415 })

    const text = await transcribeAudio(Buffer.from(bytes).toString('base64'), mime)
    return NextResponse.json({ text })
  } catch (err: any) {
    const msg = String(err?.message ?? 'Transcription failed')
    return NextResponse.json({ error: msg.includes('GEMINI_API_KEY') ? 'Voice input is not configured (GEMINI_API_KEY missing).' : msg }, { status: 500 })
  }
}
