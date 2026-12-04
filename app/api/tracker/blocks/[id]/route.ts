import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { TRACKER_BUCKET } from '@/lib/tracker'

/** Delete a screenshot block (like Upwork: that 10 minutes stops counting).
 *  The person themselves, or an owner/admin. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: block } = await db.from('tracker_blocks').select('id, user_id, storage_path, deleted_at, tracked_seconds, time_entry_id').eq('id', params.id).maybeSingle()
  if (!block) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (block.user_id !== auth.user.id && !['owner', 'admin'].includes(auth.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  if (block.deleted_at) return NextResponse.json({ ok: true })

  if (block.storage_path) await db.storage.from(TRACKER_BUCKET).remove([block.storage_path])
  await db.from('tracker_blocks').update({ deleted_at: new Date().toISOString(), storage_path: null, screenshot_status: 'deleted' }).eq('id', block.id)
  // Take the time off the timesheet too (finished entries only — a running
  // timer recalculates from its start when it stops).
  if (block.time_entry_id && block.tracked_seconds > 0) {
    const { data: entry } = await db.from('time_entries').select('id, minutes, ended_at').eq('id', block.time_entry_id).maybeSingle()
    if (entry?.ended_at) {
      await db.from('time_entries').update({ minutes: Math.max(0, entry.minutes - Math.round(block.tracked_seconds / 60)) }).eq('id', entry.id)
    }
  }
  return NextResponse.json({ ok: true })
}
