import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { META_VERSION } from '@/lib/leadCapture'
import { decrypt } from '@/lib/crypto'

/** Rename, pause/resume, or pick who new leads go to. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const patch: Record<string, unknown> = {}
  if (typeof b.name === 'string' && b.name.trim()) patch.name = b.name.trim().slice(0, 80)
  if ('assign_to' in b) patch.assign_to = typeof b.assign_to === 'string' && b.assign_to ? b.assign_to : null
  if (b.status === 'paused' || b.status === 'active') { patch.status = b.status; if (b.status === 'active') patch.last_error = null }
  const { data, error } = await serviceRole().from('lead_sources').update(patch).eq('id', params.id)
    .select('id, provider, name, assign_to, status, last_lead_at, last_synced_at, last_error').single()
  return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data)
}

/** Disconnect. Leads already captured stay in the CRM. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: source } = await db.from('lead_sources').select('provider, external_id, access_token_encrypted').eq('id', params.id).maybeSingle()
  if (source?.provider === 'meta' && source.external_id && source.access_token_encrypted) {
    // Stop Meta sending this page's leads to us (best effort).
    await fetch(`https://graph.facebook.com/${META_VERSION}/${source.external_id}/subscribed_apps?access_token=${encodeURIComponent(decrypt(source.access_token_encrypted))}`, { method: 'DELETE' })
      .catch(() => {})
  }
  const { error } = await db.from('lead_sources').delete().eq('id', params.id)
  return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json({ ok: true })
}
