import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import {
  CHAT_ALLOWED_TYPES, CHAT_BUCKET, CHAT_MAX_BYTES, VOICE_MAX_BYTES, VOICE_MAX_SECONDS,
  afterMessageSaved, attachSignedUrls, attachmentKind, canAccessChatChannel, chatRecipients,
  cleanClientId, cleanWaveform, insertChatMessage, safeFileName, validReplyId,
} from '@/lib/chat'

/**
 * Creates a file / photo / voice message.
 *  - JSON (current website + app): the file was already uploaded straight to
 *    storage with a signed URL from ../upload-url; we verify it is in this
 *    conversation's folder, belongs to the caller and matches type and size.
 *  - multipart/form-data (older app builds): the file comes in the request
 *    body. Vercel caps request bodies at ~4.5MB, so this path is for small files.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  if (!await canAccessChatChannel(auth.user.id, params.id)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const db = serviceRole()
  const isJson = (req.headers.get('content-type') ?? '').includes('application/json')

  let path: string
  let fileName: string
  let fileType: string
  let fileSize: number
  let fields: { body?: unknown; duration?: unknown; reply_to_id?: unknown; waveform?: unknown; client_id?: unknown }
  let uploadedHere = false

  if (isJson) {
    const body = await req.json().catch(() => ({}))
    path = typeof body.attachment_path === 'string' ? body.attachment_path : ''
    if (!path.startsWith(`${params.id}/${auth.user.id}/`) || path.includes('..')) {
      return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
    }
    const { data: info, error: infoError } = await db.storage.from(CHAT_BUCKET).info(path)
    if (infoError || !info) return NextResponse.json({ error: 'The upload didn’t finish — please try again' }, { status: 400 })
    const meta = info as any
    fileType = String(meta.contentType ?? meta.metadata?.mimetype ?? body.type ?? '').split(';')[0].trim().toLowerCase()
    fileSize = Number(meta.size ?? meta.metadata?.size ?? body.size ?? 0)
    fileName = String(body.name || path.split('/').pop() || 'file').slice(0, 255)
    fields = body
  } else {
    const form = await req.formData()
    const file = form.get('file') as File | null
    if (!file || file.size === 0) return NextResponse.json({ error: 'Choose a file' }, { status: 400 })
    fileType = file.type.split(';')[0].trim().toLowerCase()
    fileSize = file.size
    fileName = file.name.slice(0, 255)
    fields = { body: form.get('body'), duration: form.get('duration'), reply_to_id: form.get('reply_to_id'), client_id: form.get('client_id') }
    if (!CHAT_ALLOWED_TYPES.has(fileType)) return NextResponse.json({ error: 'This file type is not supported' }, { status: 400 })
    if (fileSize > CHAT_MAX_BYTES) return NextResponse.json({ error: 'Files must be 20MB or smaller' }, { status: 413 })
    path = `${params.id}/${auth.user.id}/${crypto.randomUUID()}-${safeFileName(file.name)}`
    const { error: uploadError } = await db.storage.from(CHAT_BUCKET).upload(path, Buffer.from(await file.arrayBuffer()), { contentType: fileType, upsert: false })
    if (uploadError) return NextResponse.json({ error: uploadError.message }, { status: 400 })
    uploadedHere = true
  }

  const removeUpload = () => db.storage.from(CHAT_BUCKET).remove([path])
  const messageType = attachmentKind(fileType)
  const limit = messageType === 'voice' ? VOICE_MAX_BYTES : CHAT_MAX_BYTES
  if (!CHAT_ALLOWED_TYPES.has(fileType) || fileSize <= 0 || fileSize > limit) {
    await removeUpload()
    return NextResponse.json({ error: fileSize > limit ? 'This file is too large' : 'This file type is not supported' }, { status: 400 })
  }

  const duration = Number(fields.duration ?? 0)
  const { data, error, duplicate } = await insertChatMessage(db, {
    channel_id: params.id, sender_id: auth.user.id,
    body: typeof fields.body === 'string' ? fields.body.trim().slice(0, 10000) || null : null,
    message_type: messageType, attachment_path: path, attachment_name: fileName,
    attachment_type: fileType, attachment_size: fileSize,
    voice_duration_seconds: messageType === 'voice' && Number.isFinite(duration) && duration > 0
      ? Math.min(VOICE_MAX_SECONDS, Math.max(1, Math.round(duration)))
      : null,
    voice_waveform: messageType === 'voice' ? cleanWaveform(fields.waveform) : null,
    reply_to_id: await validReplyId(db, params.id, fields.reply_to_id),
    client_id: cleanClientId(fields.client_id),
  })
  if (error || !data) {
    await removeUpload()
    return NextResponse.json({ error: error?.message ?? 'Upload failed' }, { status: 400 })
  }
  if (duplicate) {
    // A retry of a send that already went through: keep the first file only.
    if (uploadedHere || data.attachment_path !== path) await removeUpload()
    const [existing] = await attachSignedUrls([data])
    return NextResponse.json(existing, { status: 200 })
  }

  const { ids: recipientIds } = await chatRecipients(db, params.id, auth.user.id)
  await afterMessageSaved(db, params.id, data.id, auth.user.id, recipientIds)
  const [withUrl] = await attachSignedUrls([data])
  return NextResponse.json(withUrl, { status: 201 })
}
