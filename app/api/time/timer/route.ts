import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { idempotent } from '@/lib/idempotency'

/** A time the phone recorded while offline (replayed later). Accepted only
 *  within the last 24 hours and never in the future; otherwise "now". */
function clientTime(value: unknown): Date | null {
  if (typeof value !== 'string') return null
  const t = new Date(value)
  const now = Date.now()
  if (Number.isNaN(t.getTime()) || t.getTime() > now + 120_000 || t.getTime() < now - 24 * 3600_000) return null
  return new Date(Math.min(t.getTime(), now))
}
const minutesBetween = (from: string, to: Date) => Math.max(1, Math.round((to.getTime() - new Date(from).getTime()) / 60000))

// Staff only, and everything runs through the caller's own database session
// (row-level security: your own time entries). Joined task/project/client
// names therefore only appear for things you're allowed to see — this used
// the service role before, so any signed-in user could attach a random
// task/client id to an entry and read its name back.

// Current running timer (if any)
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, db } = auth
  const { data } = await db
    .from('time_entries')
    .select('*, task:tasks(title), project:projects(name), client:clients(company_name)')
    .eq('user_id', user.id)
    .not('started_at', 'is', null)
    .is('ended_at', null)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return NextResponse.json(data ?? null)
}

// Start a timer (stops any already-running one first).
// Optional `started_at`: when the phone started it offline (replayed later).
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, db } = auth

  return idempotent(req, user.id, 'time:timer:start', async () => {
    const b = await req.json()
    const startedAt = clientTime(b.started_at) ?? new Date()

    // Stop any running timer — at the moment this one started (never before
    // the running one began).
    const { data: running } = await db.from('time_entries')
      .select('id, started_at').eq('user_id', user.id).not('started_at', 'is', null).is('ended_at', null)
    for (const r of running ?? []) {
      const end = new Date(Math.max(startedAt.getTime(), new Date(r.started_at).getTime()))
      await db.from('time_entries').update({ ended_at: end.toISOString(), minutes: minutesBetween(r.started_at, end) }).eq('id', r.id)
    }

    const { data, error } = await db.from('time_entries').insert({
      user_id: user.id,
      task_id: b.task_id || null,
      project_id: b.project_id || null,
      client_id: b.client_id || null,
      description: b.description || null,
      billable: b.billable ?? true,
      started_at: startedAt.toISOString(),
      // Offline starts land on the Dubai day they began, not the day they synced.
      ...(b.started_at ? { entry_date: startedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }) } : {}),
      minutes: 0,
    }).select('*, task:tasks(title), project:projects(name), client:clients(company_name)').single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json(data)
  })
}

// Stop the running timer.
// Optional `ended_at`: when the phone stopped it offline (replayed later).
export async function PATCH(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, db } = auth

  return idempotent(req, user.id, 'time:timer:stop', async () => {
    const b = await req.json().catch(() => ({}))
    const endedAt = clientTime(b?.ended_at)
    const { data: running } = await db.from('time_entries')
      .select('id, started_at').eq('user_id', user.id).not('started_at', 'is', null).is('ended_at', null)
      .order('started_at', { ascending: false }).limit(1).maybeSingle()
    if (!running) return NextResponse.json({ error: 'No running timer' }, { status: 400 })
    // A timer started after this offline "stop" (e.g. on the website) is a
    // newer one — leave it running.
    if (endedAt && new Date(running.started_at).getTime() > endedAt.getTime()) {
      return NextResponse.json({ error: 'A newer timer is running — it was left on' }, { status: 409 })
    }
    const end = endedAt ?? new Date()
    const { data, error } = await db.from('time_entries')
      .update({ ended_at: end.toISOString(), minutes: minutesBetween(running.started_at, end) }).eq('id', running.id).select().single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json(data)
  })
}
