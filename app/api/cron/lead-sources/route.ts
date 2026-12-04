import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { syncMetaSource, type LeadSourceRow } from '@/lib/leadCapture'

export const runtime = 'nodejs'
export const maxDuration = 300

/** Daily safety net: re-reads the last 3 days from every connected Facebook
 *  page so a missed webhook never loses a lead (already-imported ones skip). */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: sources } = await db.from('lead_sources').select('*').eq('provider', 'meta').neq('status', 'paused')
  const out: any[] = []
  for (const s of sources ?? []) {
    out.push(await syncMetaSource(db, s as LeadSourceRow, 3).then((r) => ({ id: s.id, ...r })).catch((e) => ({ id: s.id, error: e instanceof Error ? e.message : 'failed' })))
  }
  return NextResponse.json({ success: true, sources: out })
}
