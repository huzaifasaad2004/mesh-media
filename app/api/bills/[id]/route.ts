import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceRead, requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { loadBills } from '@/lib/bills'
import { isUuid, parseBill } from '@/lib/billsInput'

type Ctx = { params: { id: string } }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const auth = await requireFinanceRead()
  if ('res' in auth) return auth.res
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [bill] = await loadBills(serviceRole(), { id: params.id }).catch(() => [])
  if (!bill) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(bill)
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = parseBill(await req.json().catch(() => null), true)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const { data, error } = await db.from('bills').update({ ...parsed.value, updated_at: new Date().toISOString() }).eq('id', params.id).select('id, name').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await logActivity(auth.user, 'update', 'bill', data.id, data.name)
  const [bill] = await loadBills(db, { id: data.id })
  return NextResponse.json(bill)
}

/** Only a bill with no payments can be deleted — one with payments is ended
 *  instead (status 'ended'), so its history and expenses stay linked. */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const db = serviceRole(auth.user.id)
  const { data: bill } = await db.from('bills').select('id, name').eq('id', params.id).maybeSingle()
  if (!bill) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: dues } = await db.from('bill_dues').select('id').eq('bill_id', params.id)
  const ids = (dues ?? []).map((d) => d.id)
  if (ids.length) {
    const { count } = await db.from('bill_payments').select('id', { count: 'exact', head: true }).in('due_id', ids)
    if (count) return NextResponse.json({ error: 'This bill has payments — end it instead of deleting it' }, { status: 409 })
  }
  const { error } = await db.from('bills').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'bill', bill.id, bill.name)
  return NextResponse.json({ success: true })
}
