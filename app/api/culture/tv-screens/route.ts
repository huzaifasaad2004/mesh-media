import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { hashTvKey, newTvKey } from '@/lib/tv'

export const dynamic = 'force-dynamic'

/** Office TV links (managers+). Keys are never stored — only their hash. */
export async function GET() {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const { data, error } = await serviceRole().from('tv_screens')
    .select('id, name, token_hint, created_at, last_seen_at, revoked_at, creator:profiles!tv_screens_created_by_fkey(full_name)')
    .order('created_at', { ascending: false }).limit(50)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json((data ?? []).map((s: any) => ({
    id: s.id, name: s.name, hint: s.token_hint, created_at: s.created_at, last_seen_at: s.last_seen_at,
    revoked_at: s.revoked_at, created_by: Array.isArray(s.creator) ? s.creator[0]?.full_name ?? null : s.creator?.full_name ?? null,
  })))
}

/** New TV link: { name }. The full link is returned ONCE — copy it to the TV. */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 60) : ''
  if (!name) return NextResponse.json({ error: 'Give the screen a name, e.g. “Studio TV”' }, { status: 400 })
  const key = newTvKey()
  const db = serviceRole(auth.user.id)
  const { data, error } = await db.from('tv_screens')
    .insert({ name, token_hash: hashTvKey(key), token_hint: key.slice(-4), created_by: auth.user.id })
    .select('id, name, created_at').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'create', 'tv_screen', data.id, name)
  const origin = process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin
  return NextResponse.json({ ...data, url: `${origin.replace(/\/$/, '')}/tv?key=${key}` })
}
