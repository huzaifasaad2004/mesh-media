import { NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'

/** The person's open tasks, for the tracker's "What are you working on?". */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { data, error } = await serviceRole().from('tasks').select('id, title, client:clients(company_name)')
    .eq('assigned_to', auth.user.id).neq('status', 'done').order('due_date', { ascending: true, nullsFirst: false }).limit(100)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json((data ?? []).map((t: any) => ({ id: t.id, title: t.title, client: (Array.isArray(t.client) ? t.client[0] : t.client)?.company_name ?? null })))
}
