import { NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'

/**
 * Makes a write safe to replay. The phone app queues changes made without
 * signal (mark done, comments, timer start/stop) and sends each with an
 * `Idempotency-Key` header — possibly more than once (flaky signal, app
 * closed mid-sync). The first response for a key is stored in
 * `request_idempotency` and returned again for any repeat, so the change
 * happens exactly once.
 *
 * Call only AFTER the route's own auth gate (it uses the service role).
 * Requests without the header run normally. If the table is missing
 * (migration not applied yet) the write still runs — never blocked.
 */
export async function idempotent(
  req: Request,
  userId: string,
  route: string,
  run: () => Promise<NextResponse>,
): Promise<NextResponse> {
  const key = req.headers.get('idempotency-key')?.trim()
  if (!key) return run()
  if (key.length < 8 || key.length > 100) {
    return NextResponse.json({ error: 'Invalid Idempotency-Key' }, { status: 400 })
  }

  const db = serviceRole()
  const claim = () => db.from('request_idempotency').insert({ user_id: userId, key, route })
  let { error: claimError } = await claim()

  if (claimError?.code === '23505') {
    const { data: prior } = await db
      .from('request_idempotency')
      .select('status_code, response, created_at')
      .eq('user_id', userId)
      .eq('key', key)
      .maybeSingle()
    if (prior?.status_code) {
      return NextResponse.json(prior.response, { status: prior.status_code, headers: { 'Idempotent-Replay': 'true' } })
    }
    // Claimed but never finished. A crashed attempt (older than 2 minutes)
    // is released and retried; a recent one is still running — ask the
    // phone to try again shortly (425 = retry later, not a conflict).
    if (prior && Date.now() - new Date(prior.created_at).getTime() > 120_000) {
      await db.from('request_idempotency').delete().eq('user_id', userId).eq('key', key).is('status_code', null)
      ;({ error: claimError } = await claim())
      if (claimError) return NextResponse.json({ error: 'Still saving this change — try again in a moment' }, { status: 425 })
    } else {
      return NextResponse.json({ error: 'Still saving this change — try again in a moment' }, { status: 425 })
    }
  } else if (claimError) {
    return run()
  }

  const release = () => db.from('request_idempotency').delete().eq('user_id', userId).eq('key', key)
  let res: NextResponse
  try {
    res = await run()
  } catch (error) {
    await release()
    throw error
  }
  // Server errors aren't final — let the replay try again.
  if (res.status >= 500) {
    await release()
    return res
  }
  const body = await res.clone().json().catch(() => null)
  await db.from('request_idempotency').update({ status_code: res.status, response: body }).eq('user_id', userId).eq('key', key)
  return res
}
