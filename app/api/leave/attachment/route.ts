import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { MAX_DIRECT_UPLOAD_BYTES, MAX_DIRECT_UPLOAD_LABEL } from '@/lib/uploadLimits'

const TYPES: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
}

/** POST { file_base64, mime_type } → { path } — a sick note or other leave
 *  attachment, stored privately under the person's own folder. Pass the path
 *  as `attachment_path` when creating the request. */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { file_base64, mime_type } = await req.json().catch(() => ({}))
  const ext = TYPES[mime_type]
  if (!ext) return NextResponse.json({ error: 'Use a PDF or a photo (JPEG, PNG, WebP, HEIC)' }, { status: 400 })
  if (typeof file_base64 !== 'string' || !file_base64) return NextResponse.json({ error: 'No file' }, { status: 400 })
  const buffer = Buffer.from(file_base64, 'base64')
  if (buffer.byteLength > MAX_DIRECT_UPLOAD_BYTES) {
    return NextResponse.json({ error: `File is too large (max ${MAX_DIRECT_UPLOAD_LABEL})` }, { status: 400 })
  }
  const path = `${auth.user.id}/${Date.now()}.${ext}`
  const { error } = await serviceRole().storage.from('leave-attachments').upload(path, buffer, { contentType: mime_type, upsert: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ path })
}
