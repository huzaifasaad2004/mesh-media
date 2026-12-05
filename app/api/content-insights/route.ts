import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { requireOpsFor } from '@/lib/contentEngine/access'
import { getClientInsights, syncOrganicPosts } from '@/lib/contentEngine/performance'

export const maxDuration = 120

// GET ?client_id= → numbers + "what's working" bullets (cached ≤ 3 days).
// GET ?client_id=&cached=1 → just the last saved summary (no AI call) for cards.
export async function GET(req: NextRequest) {
  const clientId = req.nextUrl.searchParams.get('client_id') ?? ''
  const auth = await requireStaffForClient(clientId)
  if ('res' in auth) return auth.res
  if (req.nextUrl.searchParams.get('cached') === '1') {
    const { data } = await serviceRole().from('content_insights').select('stats, bullets, posts_count, generated_at').eq('client_id', clientId).maybeSingle()
    const stats = (data?.stats ?? null) as any
    return NextResponse.json({
      headline: stats?.headline ?? null, bullets: data?.bullets ?? [], posts_count: data?.posts_count ?? 0, generated_at: data?.generated_at ?? null,
      best_slot: stats?.best_slot ?? null, top_format: (stats?.formats ?? []).find((g: any) => g.posts >= 2)?.label ?? null,
    }, { headers: { 'Cache-Control': 'no-store' } })
  }
  try {
    return NextResponse.json(await getClientInsights(serviceRole(), clientId), { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load insights' }, { status: 500 })
  }
}

// POST { client_id } → pull the latest posts now, re-match, rewrite bullets.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const auth = await requireOpsFor(body.client_id)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const sync = await syncOrganicPosts(db, { clientId: body.client_id })
  const insights = await getClientInsights(db, body.client_id, { regenerate: true })
  return NextResponse.json({ ...insights, sync })
}
