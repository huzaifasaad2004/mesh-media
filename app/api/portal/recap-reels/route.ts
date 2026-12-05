import { NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requirePortalClient } from '@/lib/portalAuth'
import { monthLabel } from '@/lib/clientPackages'
import { reelFileName, signedReelUrls } from '@/lib/recapReels'

export const dynamic = 'force-dynamic'

/** The signed-in client's shared recap reels (newest month first), with
 *  short-lived play + download links. Scoped to their own company only. */
export async function GET() {
  const auth = await requirePortalClient()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data, error } = await db.from('recap_reels')
    .select('id, month, mime_type, size_bytes, duration_seconds, summary, shared_at, storage_path')
    .eq('client_id', auth.client.id).eq('status', 'shared').order('month', { ascending: false }).limit(12)
  if (error) return NextResponse.json({ reels: [] })
  const reels = await Promise.all((data ?? []).map(async (r: any) => {
    const month = String(r.month).slice(0, 7)
    const urls = await signedReelUrls(db, r.storage_path, reelFileName(auth.client.company_name, month, r.mime_type))
    return {
      id: r.id, month, month_label: monthLabel(month), mime_type: r.mime_type, size_bytes: r.size_bytes,
      duration_seconds: r.duration_seconds, summary: r.summary ?? {}, shared_at: r.shared_at, ...urls,
    }
  }))
  return NextResponse.json({ company: auth.client.company_name, reels }, { headers: { 'Cache-Control': 'no-store' } })
}
