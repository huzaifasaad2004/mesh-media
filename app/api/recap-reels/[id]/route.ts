import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { logActivity } from '@/lib/activityLog'
import { RECAP_BUCKET, announceReelToClient, canShareReels, reelFileName, signedReelUrls } from '@/lib/recapReels'

export const dynamic = 'force-dynamic'

async function load(id: string) {
  const db = serviceRole()
  const { data } = await db.from('recap_reels').select('*, client:clients(company_name)').eq('id', id).maybeSingle()
  return data as any
}

/** Signed play + download links for staff who can see the client. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaff()
  if ('res' in staff) return staff.res
  const reel = await load(params.id)
  if (!reel) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const auth = await requireStaffForClient(reel.client_id)
  if ('res' in auth) return auth.res
  const month = String(reel.month).slice(0, 7)
  const urls = await signedReelUrls(serviceRole(), reel.storage_path, reelFileName(reel.client?.company_name ?? 'Client', month, reel.mime_type))
  return NextResponse.json({ ...reel, month, ...urls }, { headers: { 'Cache-Control': 'no-store' } })
}

/** { action: 'share' | 'unshare' } — share shows it in the client's portal
 *  and app and lets them know. Managers+, or content approvers. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaff()
  if ('res' in staff) return staff.res
  const reel = await load(params.id)
  if (!reel) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const auth = await requireStaffForClient(reel.client_id)
  if ('res' in auth) return auth.res
  const db = serviceRole(auth.user.id)
  if (!(await canShareReels(db, auth.user.id, auth.role))) return NextResponse.json({ error: 'Only a manager can share reels with clients' }, { status: 403 })

  const body = await req.json().catch(() => ({}))
  const share = body?.action === 'share' ? true : body?.action === 'unshare' ? false : null
  if (share === null) return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  const { data, error } = await db.from('recap_reels').update(share
    ? { status: 'shared', shared_at: new Date().toISOString(), shared_by: auth.user.id }
    : { status: 'draft', shared_at: null, shared_by: null }).eq('id', params.id).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  const month = String(reel.month).slice(0, 7)
  if (share && reel.status !== 'shared') {
    await announceReelToClient(db, { clientId: reel.client_id, month, baseUrl: process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin })
  }
  await logActivity(auth.user, 'update', 'recap_reel', params.id, `${reel.client?.company_name ?? 'Client'} ${month} recap ${share ? 'shared' : 'unshared'}`)
  return NextResponse.json(data)
}

/** Remove a reel (file and record). Managers+, or content approvers. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const staff = await requireStaff()
  if ('res' in staff) return staff.res
  const reel = await load(params.id)
  if (!reel) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const auth = await requireStaffForClient(reel.client_id)
  if ('res' in auth) return auth.res
  const db = serviceRole(auth.user.id)
  if (!(await canShareReels(db, auth.user.id, auth.role))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const { error } = await db.from('recap_reels').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await db.storage.from(RECAP_BUCKET).remove([reel.storage_path]).catch(() => null)
  await logActivity(auth.user, 'delete', 'recap_reel', params.id, `${reel.client?.company_name ?? 'Client'} recap removed`)
  return NextResponse.json({ success: true })
}
