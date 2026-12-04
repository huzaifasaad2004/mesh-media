import * as crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireLeadsRead, requireRoles, serviceRole } from '@/lib/apiAuth'
import { appUrl, metaConfigured } from '@/lib/leadCapture'

/** Connected lead sources (no secrets), plus what the setup screen needs. */
export async function GET() {
  const auth = await requireLeadsRead()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const since = new Date(Date.now() - 30 * 86400_000).toISOString()
  const [{ data: sources }, { data: recent }] = await Promise.all([
    db.from('lead_sources').select('id, provider, name, external_id, webhook_key, assign_to, status, last_lead_at, last_synced_at, last_error, created_at').order('created_at'),
    db.from('leads').select('lead_source_id').not('lead_source_id', 'is', null).gte('created_at', since),
  ])
  const counts: Record<string, number> = {}
  for (const r of recent ?? []) counts[r.lead_source_id] = (counts[r.lead_source_id] ?? 0) + 1
  const isManager = MANAGERS.includes(auth.role)
  return NextResponse.json({
    metaReady: metaConfigured(),
    googleWebhookUrl: `${appUrl()}/api/webhooks/google-leads`,
    sources: (sources ?? []).map((s) => ({
      ...s, leads_30d: counts[s.id] ?? 0,
      // Only managers see the Google key (it lets anyone post leads in).
      webhook_key: isManager ? s.webhook_key : null,
    })),
  })
}

/** Add a Google Ads lead form source → returns its webhook key. */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  if (body.provider !== 'google') return NextResponse.json({ error: 'Use “Connect Facebook” for Meta pages' }, { status: 400 })
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'Google Ads'
  const { data, error } = await serviceRole().from('lead_sources').insert({
    provider: 'google', name, webhook_key: `mm_${crypto.randomBytes(18).toString('hex')}`,
    assign_to: typeof body.assign_to === 'string' ? body.assign_to : null, created_by: auth.user.id,
  }).select('id, provider, name, webhook_key, assign_to, status, created_at').single()
  return error ? NextResponse.json({ error: error.message }, { status: 400 }) : NextResponse.json(data)
}
