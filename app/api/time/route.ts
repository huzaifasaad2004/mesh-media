import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'

// Staff only, and everything runs through the caller's own database session
// (row-level security: your own time entries). Joined task/project/client
// names therefore only appear for things you're allowed to see — this used
// the service role before, so any signed-in user could attach a random
// task/client id to an entry and read its name back.

export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, db } = auth

  const since = req.nextUrl.searchParams.get('since') // YYYY-MM-DD
  let query = db
    .from('time_entries')
    .select('*, task:tasks(title), project:projects(name), client:clients(company_name)')
    .eq('user_id', user.id)
    .order('entry_date', { ascending: false })
    .order('created_at', { ascending: false })
  if (since) query = query.gte('entry_date', since)

  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, db } = auth

  const b = await req.json()
  const { data, error } = await db.from('time_entries').insert({
    user_id: user.id,
    task_id: b.task_id || null,
    project_id: b.project_id || null,
    client_id: b.client_id || null,
    description: b.description || null,
    minutes: Math.max(0, Math.round(Number(b.minutes) || 0)),
    billable: b.billable ?? true,
    entry_date: b.entry_date || new Date().toISOString().split('T')[0],
    ended_at: new Date().toISOString(),
  }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}
