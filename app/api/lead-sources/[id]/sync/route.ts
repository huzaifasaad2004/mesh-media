import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { syncMetaSource, type LeadSourceRow } from '@/lib/leadCapture'

export const maxDuration = 120

/** "Import now" — pull the last N days of leads from a connected page. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const days = Math.min(90, Math.max(1, Number((await req.json().catch(() => ({}))).days) || 30))
  const db = serviceRole()
  const { data: source } = await db.from('lead_sources').select('*').eq('id', params.id).maybeSingle()
  if (!source) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (source.provider !== 'meta') return NextResponse.json({ error: 'Google sends leads by itself — nothing to import.' }, { status: 400 })
  try {
    return NextResponse.json(await syncMetaSource(db, source as LeadSourceRow, days))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Import failed' }, { status: 400 })
  }
}
