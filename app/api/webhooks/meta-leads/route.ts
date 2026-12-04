import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { fetchMetaLead, importMetaLead, validMetaSignature, type LeadSourceRow } from '@/lib/leadCapture'
import { decrypt } from '@/lib/crypto'

export const runtime = 'nodejs'
export const maxDuration = 60

/** Meta's one-time check when the webhook is registered. */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const token = process.env.META_WEBHOOK_VERIFY_TOKEN
  if (p.get('hub.mode') === 'subscribe' && token && p.get('hub.verify_token') === token) {
    return new NextResponse(p.get('hub.challenge') ?? '', { status: 200 })
  }
  return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
}

/** A new Facebook / Instagram Lead Ad submission. Body is signed with the app secret. */
export async function POST(req: NextRequest) {
  const raw = await req.text()
  if (!validMetaSignature(raw, req.headers.get('x-hub-signature-256'))) {
    return NextResponse.json({ error: 'Bad signature' }, { status: 401 })
  }
  const body = JSON.parse(raw || '{}')
  if (body.object !== 'page') return NextResponse.json({ ok: true })

  const db = serviceRole()
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'leadgen') continue
      const v = change.value ?? {}
      const pageId = String(v.page_id ?? entry.id ?? '')
      const { data: source } = await db.from('lead_sources').select('*')
        .eq('provider', 'meta').eq('external_id', pageId).neq('status', 'paused').maybeSingle()
      if (!source?.access_token_encrypted || !v.leadgen_id) continue
      try {
        const lead = await fetchMetaLead(String(v.leadgen_id), decrypt(source.access_token_encrypted))
        await importMetaLead(db, source as LeadSourceRow, { ...lead, form_id: lead.form_id ?? v.form_id })
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Lead import failed'
        console.error('Meta lead import failed', message)
        await db.from('lead_sources').update({ status: 'error', last_error: message }).eq('id', source.id)
      }
    }
  }
  // Always 200 — otherwise Meta retries and eventually disables the webhook.
  return NextResponse.json({ ok: true })
}
