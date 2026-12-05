import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { footagePrefix, isFootageType, safeFileName, shootAccess, signFootageUpload } from '@/lib/shoots'

/**
 * Step 1 of a footage upload from the phone: a one-time signed upload token
 * for the client's folder in storage (bucket project-files, path
 * <client>/shoots/<shoot>/<me>/<uuid>-<name>). The phone then sends the file
 * straight to storage — resumable (TUS, 6 MB chunks) for big videos, one PUT
 * for small files — so there is no 4.5 MB Vercel limit, and step 2
 * (POST ../uploads) files it under the client/project.
 *
 * Body: { name, type, size } for a new file, or { resume_path } to get a fresh
 * token for an upload already in progress (tokens last ~2 hours; a long
 * video on a slow connection can outlive one).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  if (!access.canWork) return NextResponse.json({ error: 'Only the crew can upload footage for this shoot' }, { status: 403 })

  const b = await req.json().catch(() => ({}))
  const prefix = footagePrefix(access.shoot, auth.user.id)
  try {
    if (typeof b.resume_path === 'string') {
      if (!b.resume_path.startsWith(prefix) || b.resume_path.includes('..')) {
        return NextResponse.json({ error: 'That upload doesn’t belong to you' }, { status: 403 })
      }
      return NextResponse.json(await signFootageUpload(b.resume_path))
    }
    const name = typeof b.name === 'string' ? b.name : 'footage'
    const type = typeof b.type === 'string' ? b.type.split(';')[0].trim().toLowerCase() : ''
    const size = Number(b.size ?? 0)
    if (!isFootageType(type, name)) return NextResponse.json({ error: 'Only photos, videos and audio can be uploaded here' }, { status: 400 })
    if (!Number.isFinite(size) || size <= 0) return NextResponse.json({ error: 'The file is empty' }, { status: 400 })
    const path = `${prefix}${crypto.randomUUID()}-${safeFileName(name)}`
    return NextResponse.json(await signFootageUpload(path))
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'Upload could not start' }, { status: 400 })
  }
}
