import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'

/** Your own choice: show me on the leaderboard, or not. */
export async function PUT(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  if (typeof body?.leaderboard_opt_out !== 'boolean') return NextResponse.json({ error: 'leaderboard_opt_out must be true or false' }, { status: 400 })
  const { error } = await serviceRole().from('culture_prefs').upsert(
    { user_id: auth.user.id, leaderboard_opt_out: body.leaderboard_opt_out, updated_at: new Date().toISOString() },
    { onConflict: 'user_id' },
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ leaderboard_opt_out: body.leaderboard_opt_out })
}
