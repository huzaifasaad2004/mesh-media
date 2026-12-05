import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'

/**
 * The phone app registers its iOS "push-to-start" Live Activity token here
 * (iOS 17.2+), so a new-lead countdown can appear on a locked iPhone
 * (lib/apns.ts). POST { token } · DELETE ?token=… (on sign-out).
 * Staff only; a token always belongs to whoever registered it last.
 */
const valid = (t: unknown): t is string => typeof t === 'string' && /^[0-9a-f]{16,400}$/i.test(t)

export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  if (!valid(b.token)) return NextResponse.json({ error: 'Invalid token' }, { status: 400 })
  const { error } = await serviceRole().from('live_activity_tokens')
    .upsert({ user_id: auth.user.id, token: b.token.toLowerCase(), kind: 'push_to_start', platform: 'ios' }, { onConflict: 'token' })
  // Table not there yet (migration pending): nothing to do, not an error for the phone.
  if (error && !/live_activity_tokens/.test(error.message)) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: !error })
}

export async function DELETE(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const token = req.nextUrl.searchParams.get('token')
  if (!valid(token)) return NextResponse.json({ error: 'Invalid token' }, { status: 400 })
  await serviceRole().from('live_activity_tokens').delete().eq('token', token.toLowerCase()).eq('user_id', auth.user.id)
  return NextResponse.json({ ok: true })
}
