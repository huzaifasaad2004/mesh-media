import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'

/** Stop the running timer at a given moment — the tracker uses this when the
 *  person walked away, so idle time isn't counted. */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const db = serviceRole()
  let q = db.from('time_entries').select('id, started_at')
    .eq('user_id', auth.user.id).not('started_at', 'is', null).is('ended_at', null)
  // The tracker names the timer it means, so a late stop can't cut a newer one short.
  if (typeof b.time_entry_id === 'string' && b.time_entry_id) q = q.eq('id', b.time_entry_id)
  const { data: running } = await q.order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (!running) return NextResponse.json({ error: 'No running timer' }, { status: 409 })
  const started = new Date(running.started_at).getTime()
  const asked = Date.parse(b.ended_at)
  const end = Math.min(Date.now(), Math.max(started + 60_000, Number.isFinite(asked) ? asked : Date.now()))
  const { data, error } = await db.from('time_entries').update({
    ended_at: new Date(end).toISOString(), minutes: Math.max(1, Math.round((end - started) / 60000)),
  }).eq('id', running.id).select().single()
  return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data)
}
