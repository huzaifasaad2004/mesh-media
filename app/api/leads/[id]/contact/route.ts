import { NextRequest, NextResponse } from 'next/server'
import { requireLeadsWrite, serviceRole } from '@/lib/apiAuth'

const CHANNELS = ['call', 'whatsapp', 'email'] as const
type Channel = (typeof CHANNELS)[number]
const SELECT = 'id, type, note, created_at, author:profiles!lead_activities_created_by_fkey(full_name)'
const VIA: Record<string, string> = { app: 'from the app', web: 'from the CRM', notification: 'from the alert' }

/**
 * One-tap contact: the Call / WhatsApp / Email buttons (website, app and the
 * phone alert's buttons) log the attempt here, so it counts as "contacted"
 * and stops the speed-to-lead pings. Body: { channel, template?, via? }.
 * A second tap on the same button within 2 minutes isn't logged twice.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireLeadsWrite()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const channel = CHANNELS.includes(b.channel) ? (b.channel as Channel) : null
  if (!channel) return NextResponse.json({ error: 'channel must be call, whatsapp or email' }, { status: 400 })

  const db = serviceRole()
  const { data: lead } = await db.from('leads').select('id, first_contacted_at, created_at').eq('id', params.id).maybeSingle()
  if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 })

  const recent = new Date(Date.now() - 2 * 60000).toISOString()
  const { data: dupe } = await db.from('lead_activities').select(SELECT)
    .eq('lead_id', lead.id).eq('type', channel).eq('created_by', auth.user.id).gte('created_at', recent)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (dupe) return NextResponse.json({ activity: dupe, first_contacted_at: lead.first_contacted_at, duplicate: true })

  const template = typeof b.template === 'string' ? b.template.trim().slice(0, 60) : ''
  const via = VIA[b.via as string] ?? VIA.web
  const note = channel === 'call' ? `Called ${via}`
    : channel === 'whatsapp' ? `WhatsApp opened ${via}${template ? ` · “${template}”` : ''}`
    : `Email opened ${via}`
  const { data: activity, error } = await db.from('lead_activities')
    .insert({ lead_id: lead.id, type: channel, note, created_by: auth.user.id })
    .select(SELECT).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  const { data: after } = await db.from('leads').select('first_contacted_at').eq('id', lead.id).maybeSingle()
  return NextResponse.json({ activity, first_contacted_at: after?.first_contacted_at ?? null })
}

/** Add what was said to the auto-logged entry (on return from the call / chat).
 *  Body: { activity_id, note }. Only your own entry, within 12 hours. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireLeadsWrite()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 2000) : ''
  if (!note || typeof b.activity_id !== 'string') return NextResponse.json({ error: 'activity_id and note are required' }, { status: 400 })

  const db = serviceRole()
  const { data: a } = await db.from('lead_activities').select('id, note, created_by, created_at, type')
    .eq('id', b.activity_id).eq('lead_id', params.id).maybeSingle()
  if (!a || a.created_by !== auth.user.id || !CHANNELS.includes(a.type as Channel)) {
    return NextResponse.json({ error: 'Activity not found' }, { status: 404 })
  }
  if (Date.now() - Date.parse(a.created_at) > 12 * 3600_000) return NextResponse.json({ error: 'Too late to edit — log a new entry instead' }, { status: 400 })
  const { data, error } = await db.from('lead_activities').update({ note: `${a.note ?? ''}\n${note}`.trim() })
    .eq('id', a.id).select(SELECT).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ activity: data })
}
