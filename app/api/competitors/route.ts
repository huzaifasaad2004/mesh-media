import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { requireOpsFor } from '@/lib/contentEngine/access'
import { adLibraryLink, OWNER_STEPS } from '@/lib/contentEngine/competitors'
import { logActivity } from '@/lib/activityLog'

// GET ?client_id= → competitors (+ Ad Library links), the latest weekly
// digest, and the ads seen in the last check.
export async function GET(req: NextRequest) {
  const clientId = req.nextUrl.searchParams.get('client_id') ?? ''
  const auth = await requireStaffForClient(clientId)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const [{ data: comps }, { data: digest }, { data: ads }] = await Promise.all([
    db.from('competitors').select('id, name, facebook_page, page_id, notes, active, last_checked_at, last_status, last_error, created_at').eq('client_id', clientId).order('created_at'),
    db.from('competitor_digests').select('week_start, summary, ads_count, new_count, status, note, created_at').eq('client_id', clientId).order('week_start', { ascending: false }).limit(1).maybeSingle(),
    db.from('competitor_ads').select('id, competitor_id, page_name, body, title, description, snapshot_url, platforms, started_at, first_seen_at, last_seen_at')
      .eq('client_id', clientId).gte('last_seen_at', new Date(Date.now() - 10 * 86400_000).toISOString()).order('started_at', { ascending: false }).limit(60),
  ])
  return NextResponse.json({
    competitors: (comps ?? []).map((c: any) => ({ ...c, ad_library_url: adLibraryLink(c), help: c.last_status && c.last_status !== 'ok' ? OWNER_STEPS[c.last_status as keyof typeof OWNER_STEPS] ?? null : null })),
    digest: digest ?? null,
    ads: ads ?? [],
  }, { headers: { 'Cache-Control': 'no-store' } })
}

// POST { client_id, name, facebook_page?, notes? }
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const auth = await requireOpsFor(body.client_id)
  if ('res' in auth) return auth.res
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) return NextResponse.json({ error: 'Give the competitor a name' }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const { count } = await db.from('competitors').select('id', { count: 'exact', head: true }).eq('client_id', body.client_id).eq('active', true)
  if ((count ?? 0) >= 15) return NextResponse.json({ error: 'Up to 15 competitors per client' }, { status: 400 })
  const { data, error } = await db.from('competitors').insert({
    client_id: body.client_id, name,
    facebook_page: typeof body.facebook_page === 'string' ? body.facebook_page.trim().slice(0, 300) || null : null,
    notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 3000) || null : null,
    created_by: auth.user.id,
  }).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'create', 'competitor', data.id, name)
  return NextResponse.json({ ...data, ad_library_url: adLibraryLink(data) })
}
