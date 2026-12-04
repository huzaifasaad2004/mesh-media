import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { TRACKER_BUCKET, TRACKER_RETENTION_DAYS } from '@/lib/tracker'

export const maxDuration = 300

/** Screenshots are kept 30 days, then deleted (hours and activity stay). */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const cutoff = new Date(Date.now() - TRACKER_RETENTION_DAYS * 86400_000).toISOString()
  let removed = 0
  for (let i = 0; i < 20; i++) {
    const { data } = await db.from('tracker_blocks').select('id, storage_path').lt('block_start', cutoff).not('storage_path', 'is', null).limit(500)
    if (!data?.length) break
    await db.storage.from(TRACKER_BUCKET).remove(data.map((d) => d.storage_path!))
    await db.from('tracker_blocks').update({ storage_path: null }).in('id', data.map((d) => d.id))
    removed += data.length
  }
  return NextResponse.json({ success: true, removed })
}
