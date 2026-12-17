import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { isUuid, parseDue } from '@/lib/billsInput'

/** POST /api/bills/[id]/dues — add a due date (another cheque, a renewal). */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = parseDue(await req.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const { data: bill } = await db.from('bills').select('id, name').eq('id', params.id).maybeSingle()
  if (!bill) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data, error } = await db.from('bill_dues').insert({ ...parsed.value, bill_id: bill.id }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'create', 'bill_due', data.id, `${bill.name} · ${data.due_date}`)
  return NextResponse.json(data)
}
