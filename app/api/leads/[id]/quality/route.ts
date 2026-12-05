import { NextRequest, NextResponse } from 'next/server'
import { requireLeadsWrite, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { LEAD_SELECT } from '@/lib/leads'
import { QUALITY_LABEL } from '@/lib/salesContact'

/**
 * Lead quality — Good / Bad / Spam (+ optional reason). Feeds "good-lead rate"
 * and "cost per good lead" per campaign / ad on the Ads page and in Aether.
 * Body: { quality: 'good'|'bad'|'spam'|null, reason? }. Spam also closes the
 * lead as lost (reason "Spam") so it leaves the pipeline.
 */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireLeadsWrite()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const quality = b.quality === null || b.quality === '' ? null : (['good', 'bad', 'spam'] as const).find((q) => q === b.quality)
  if (quality === undefined) return NextResponse.json({ error: 'quality must be good, bad, spam or null' }, { status: 400 })
  const reason = quality && typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) || null : null

  const db = serviceRole()
  const { data: before } = await db.from('leads').select('id, company_name, status, quality, quality_reason').eq('id', params.id).maybeSingle()
  if (!before) return NextResponse.json({ error: 'Lead not found' }, { status: 404 })

  const patch: Record<string, unknown> = {
    quality, quality_reason: reason,
    quality_set_at: quality ? new Date().toISOString() : null, quality_set_by: quality ? auth.user.id : null,
  }
  const closeAsSpam = quality === 'spam' && before.status === 'open'
  if (closeAsSpam) Object.assign(patch, { status: 'lost', lost_reason: reason ? `Spam — ${reason}` : 'Spam' })

  const { data: lead, error } = await db.from('leads').update(patch).eq('id', params.id).select(LEAD_SELECT).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  if (quality !== before.quality || reason !== before.quality_reason) {
    await db.from('lead_activities').insert({
      lead_id: lead.id, created_by: auth.user.id,
      type: closeAsSpam ? 'status_change' : 'note',
      note: quality
        ? `Lead quality: ${QUALITY_LABEL[quality]}${reason ? ` — ${reason}` : ''}${closeAsSpam ? ' · closed as lost' : ''}`
        : 'Lead quality cleared',
    })
  }
  await logActivity(auth.user, 'update', 'lead', lead.id, lead.company_name)
  return NextResponse.json(lead)
}
