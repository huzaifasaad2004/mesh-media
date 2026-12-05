import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { cleanItemEdit, loadPlan, normaliseItem } from '@/lib/contentEngine/plan'

// PATCH — edit an idea (text, date, platform) or approve / discard / restore it.
export async function PATCH(req: NextRequest, { params }: { params: { id: string; itemId: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const item = found.items.find((i) => i.id === params.itemId)
  if (!item) return NextResponse.json({ error: 'Idea not found' }, { status: 404 })
  if (item.status === 'created') return NextResponse.json({ error: 'This idea is already a task — edit the task instead' }, { status: 400 })

  const body = await req.json().catch(() => ({}))
  const parsed = cleanItemEdit(body ?? {})
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  if (!Object.keys(parsed.fields).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const textEdit = Object.keys(parsed.fields).some((k) => k !== 'status')
  const { data, error } = await serviceRole(auth.user.id).from('content_plan_items')
    .update({ ...parsed.fields, ...(textEdit ? { edited: true } : {}) }).eq('id', item.id).select('*').single()
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Couldn’t save' }, { status: 400 })
  return NextResponse.json(normaliseItem(data))
}
