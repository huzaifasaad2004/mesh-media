import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { FOOTAGE_BUCKET, footagePrefix, shootAccess } from '@/lib/shoots'

/** Footage uploaded for this shoot (newest first). */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  const { data, error } = await serviceRole().from('files')
    .select('id, name, file_type, file_size, storage_path, created_at, uploaded_by, uploader:profiles(full_name)')
    .eq('shoot_id', access.shoot.id).order('created_at', { ascending: false }).limit(300)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data ?? [])
}

/**
 * Step 2 of a footage upload: the file is in storage — file it under the
 * shoot's client/project in Files (category "creative", hidden from the
 * client until someone shares it). Body: { path, name, size? }.
 * Safe to repeat: the same path always returns the same file.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const access = await shootAccess(auth, params.id)
  if ('error' in access) return access.error
  if (!access.canWork) return NextResponse.json({ error: 'Only the crew can upload footage for this shoot' }, { status: 403 })
  const { shoot } = access

  const b = await req.json().catch(() => ({}))
  const path = typeof b.path === 'string' ? b.path : ''
  if (!path.startsWith(footagePrefix(shoot, auth.user.id)) || path.includes('..')) {
    return NextResponse.json({ error: 'That upload doesn’t belong to you' }, { status: 403 })
  }

  const db = serviceRole(auth.user.id)
  const { data: existing } = await db.from('files').select('*').eq('storage_path', path).maybeSingle()
  if (existing) return NextResponse.json(existing)

  // The object must really be there (and tells us its real size).
  const folder = path.slice(0, path.lastIndexOf('/'))
  const fileName = path.slice(path.lastIndexOf('/') + 1)
  const { data: listed, error: listError } = await db.storage.from(FOOTAGE_BUCKET).list(folder, { search: fileName, limit: 5 })
  if (listError) return NextResponse.json({ error: listError.message }, { status: 400 })
  const object = (listed ?? []).find((o: any) => o.name === fileName)
  if (!object) return NextResponse.json({ error: 'The upload hasn’t finished yet' }, { status: 409 })

  const displayName = (typeof b.name === 'string' && b.name.trim() ? b.name.trim() : fileName.replace(/^[0-9a-f-]{36}-/, '')).slice(0, 200)
  const ext = (displayName.split('.').pop() || 'bin').toLowerCase().slice(0, 10)
  const size = Number((object as any).metadata?.size ?? b.size ?? 0) || null
  const { data, error } = await db.from('files').insert({
    client_id: shoot.client_id, project_id: shoot.project_id, shoot_id: shoot.id,
    name: displayName, storage_path: path, file_type: ext, file_size: size,
    category: 'creative', client_visible: false, uploaded_by: auth.user.id,
  }).select('*').single()
  if (error) {
    // Two finishes raced: return the one that won.
    const { data: again } = await db.from('files').select('*').eq('storage_path', path).maybeSingle()
    if (again) return NextResponse.json(again)
    return NextResponse.json({ error: error.message }, { status: 400 })
  }
  await logActivity(auth.user, 'create', 'file', data.id, `${displayName} · shoot ${shoot.title}`)
  return NextResponse.json(data)
}
