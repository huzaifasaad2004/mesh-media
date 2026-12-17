import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { isUuid, parseDue } from '@/lib/billsInput'

type Ctx = { params: { dueId: string } }

/** PUT /api/bills/dues/[dueId] — change the date, amount or cheque details. */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.dueId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = parseDue(await req.json().catch(() => null), true)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const { data, error } = await db.from('bill_dues').update({ ...parsed.value, updated_at: new Date().toISOString() }).eq('id', params.dueId).select().maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // A new date gets a fresh set of reminders.
  if ('due_date' in parsed.value) await db.from('bill_reminders_sent').delete().eq('due_id', data.id)
  await logActivity(auth.user, 'update', 'bill_due', data.id, data.label ?? data.due_date)
  return NextResponse.json(data)
}

/** DELETE — only a due with no payments (remove the payments first). */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.dueId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const db = serviceRole(auth.user.id)
  const { count } = await db.from('bill_payments').select('id', { count: 'exact', head: true }).eq('due_id', params.dueId)
  if (count) return NextResponse.json({ error: 'This due has payments — remove them first' }, { status: 409 })
  const { data, error } = await db.from('bill_dues').delete().eq('id', params.dueId).select('id, label, due_date').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await logActivity(auth.user, 'delete', 'bill_due', data.id, data.label ?? data.due_date)
  return NextResponse.json({ success: true })
}
