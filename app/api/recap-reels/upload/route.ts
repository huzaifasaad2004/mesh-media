import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { isMonth } from '@/lib/cockpit/dates'
import { RECAP_BUCKET } from '@/lib/recapReels'

/** A one-time signed upload link for a rendered reel: { client_id, month, mime_type }.
 *  The browser uploads straight to storage (no 4.5 MB serverless body limit),
 *  then calls POST /api/recap-reels to save it. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const clientId = typeof body?.client_id === 'string' ? body.client_id : ''
  const auth = await requireStaffForClient(clientId)
  if ('res' in auth) return auth.res
  if (!OPS_WRITE.includes(auth.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  if (!isMonth(body.month)) return NextResponse.json({ error: 'Pick a month' }, { status: 400 })
  const ext = body.mime_type === 'video/mp4' ? 'mp4' : body.mime_type === 'video/webm' ? 'webm' : null
  if (!ext) return NextResponse.json({ error: 'Only MP4 or WebM' }, { status: 400 })

  const path = `${clientId}/${body.month}-${randomBytes(6).toString('hex')}.${ext}`
  const { data, error } = await serviceRole().storage.from(RECAP_BUCKET).createSignedUploadUrl(path)
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Couldn’t start the upload' }, { status: 400 })
  return NextResponse.json({ bucket: RECAP_BUCKET, path: data.path, token: data.token })
}
