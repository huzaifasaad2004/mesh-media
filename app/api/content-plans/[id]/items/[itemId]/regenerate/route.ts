import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { planFor, requirePlannerFor } from '@/lib/contentEngine/access'
import { loadPlan, regenerateItem } from '@/lib/contentEngine/plan'

export const maxDuration = 60

// POST { note? } → a fresh take on one idea (same type and date).
export async function POST(req: NextRequest, { params }: { params: { id: string; itemId: string } }) {
  const gate = await planFor(params.id, 'plan')
  if ('res' in gate) return gate.res
  const { auth, found } = gate
  const db = serviceRole()
  const item = found.items.find((i) => i.id === params.itemId)
  if (!item) return NextResponse.json({ error: 'Idea not found' }, { status: 404 })
  if (item.status === 'created') return NextResponse.json({ error: 'This idea is already a task' }, { status: 400 })
  const body = await req.json().catch(() => ({}))
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) || null : null
  try {
    return NextResponse.json(await regenerateItem(serviceRole(auth.user.id), found.plan, found.items, item, note))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Aether couldn’t redo this one' }, { status: 502 })
  }
}
