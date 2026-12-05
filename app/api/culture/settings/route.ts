import { NextRequest, NextResponse } from 'next/server'
import { requireRoles, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { getCultureSettings } from '@/lib/culture/settings'

const KEYS = ['enabled', 'leaderboard_enabled', 'peer_shoutouts', 'tv_show_revenue'] as const

/** Owner/admin switches: the whole culture layer, the leaderboard, peer
 *  shout-outs, and whether the office TV may show revenue. */
export async function PUT(req: NextRequest) {
  const auth = await requireRoles(['owner', 'admin'])
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const patch: Record<string, boolean> = {}
  for (const k of KEYS) if (typeof body?.[k] === 'boolean') patch[k] = body[k]
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })

  const db = serviceRole(auth.user.id)
  const { error } = await db.from('culture_settings')
    .upsert({ id: 1, ...patch, updated_by: auth.user.id, updated_at: new Date().toISOString() }, { onConflict: 'id' })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'culture_settings', null, Object.entries(patch).map(([k, v]) => `${k}: ${v ? 'on' : 'off'}`).join(', '))
  return NextResponse.json(await getCultureSettings(db))
}
