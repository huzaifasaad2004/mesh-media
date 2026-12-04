import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { importGoogleLead, type LeadSourceRow } from '@/lib/leadCapture'

export const runtime = 'nodejs'

/** Google Ads lead form webhook. Google sends the key we gave it
 *  (`google_key`) in the body — that picks the source and proves it's Google. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null)
  const key = typeof body?.google_key === 'string' ? body.google_key : ''
  if (!key) return NextResponse.json({ error: 'Missing key' }, { status: 400 })

  const db = serviceRole()
  const { data: source } = await db.from('lead_sources').select('*')
    .eq('provider', 'google').eq('webhook_key', key).maybeSingle()
  if (!source) return NextResponse.json({ error: 'Unknown key' }, { status: 401 })
  if (source.status === 'paused') return NextResponse.json({ ok: true, paused: true })

  try {
    await importGoogleLead(db, source as LeadSourceRow, body)
    return NextResponse.json({ ok: true })
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Lead import failed'
    await db.from('lead_sources').update({ status: 'error', last_error: message }).eq('id', source.id)
    // 500 makes Google retry later.
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
