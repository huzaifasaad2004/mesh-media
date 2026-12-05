import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireManagerFor } from '@/lib/contentEngine/access'
import { buildDigest, refreshCompetitorAds } from '@/lib/contentEngine/competitors'

export const maxDuration = 120

// POST { client_id } → check this client's competitors now (managers).
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const auth = await requireManagerFor(body.client_id)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const refreshed = await refreshCompetitorAds(db, body.client_id)
  if (!refreshed.competitors) return NextResponse.json({ error: 'Add a competitor first' }, { status: 400 })
  const digest = await buildDigest(db, body.client_id)
  return NextResponse.json({ refreshed, digest })
}
