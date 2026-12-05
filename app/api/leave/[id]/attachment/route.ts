import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { LEAVE_APPROVERS } from '@/lib/leave'

/** GET — a 10-minute link to the request's attachment (sick note). Only the
 *  person and the people who decide leave. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: r } = await db.from('leave_requests').select('user_id, attachment_path').eq('id', params.id).maybeSingle()
  if (!r || (r.user_id !== auth.user.id && !LEAVE_APPROVERS.includes(auth.role))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (!r.attachment_path) return NextResponse.json({ error: 'No attachment' }, { status: 404 })
  const { data, error } = await db.storage.from('leave-attachments').createSignedUrl(r.attachment_path, 600)
  if (error || !data?.signedUrl) return NextResponse.json({ error: 'Couldn’t open the file' }, { status: 400 })
  return NextResponse.json({ url: data.signedUrl })
}
