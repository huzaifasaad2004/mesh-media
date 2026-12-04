import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { CHAT_ALLOWED_TYPES, CHAT_BUCKET, CHAT_MAX_BYTES, VOICE_MAX_BYTES, canAccessChatChannel, safeFileName } from '@/lib/chat'

/**
 * Step 1 of a chat upload: a one-time signed upload URL for the private chat
 * bucket. The file then goes straight from the browser/phone to storage
 * (no 4.5MB Vercel body limit), and step 2 — POST ../upload with JSON —
 * turns it into a message. The path is scoped to this conversation and to
 * the caller, so step 2 can verify the file really is theirs.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  if (!await canAccessChatChannel(auth.user.id, params.id)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const type = typeof body.type === 'string' ? body.type.split(';')[0].trim().toLowerCase() : ''
  const size = Number(body.size ?? 0)
  if (!CHAT_ALLOWED_TYPES.has(type)) return NextResponse.json({ error: 'This file type is not supported' }, { status: 400 })
  const limit = type.startsWith('audio/') ? VOICE_MAX_BYTES : CHAT_MAX_BYTES
  if (!Number.isFinite(size) || size <= 0) return NextResponse.json({ error: 'The file is empty' }, { status: 400 })
  if (size > limit) return NextResponse.json({ error: `Files must be ${Math.round(limit / 1024 / 1024)}MB or smaller` }, { status: 413 })

  const path = `${params.id}/${auth.user.id}/${crypto.randomUUID()}-${safeFileName(String(body.name ?? 'file'))}`
  const { data, error } = await serviceRole().storage.from(CHAT_BUCKET).createSignedUploadUrl(path)
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Upload could not start' }, { status: 400 })
  return NextResponse.json({ path: data.path ?? path, token: data.token, signedUrl: data.signedUrl })
}
