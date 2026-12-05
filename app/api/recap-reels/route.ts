import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireStaff, serviceRole } from '@/lib/apiAuth'
import { requireStaffForClient } from '@/lib/portalAuth'
import { logActivity } from '@/lib/activityLog'
import { monthRange } from '@/lib/clientPackages'
import { dubaiToday, isMonth, shiftMonth } from '@/lib/cockpit/dates'
import { chunks } from '@/lib/cockpit/data'
import { RECAP_BUCKET, RECAP_PATH_RE, canShareReels } from '@/lib/recapReels'

export const dynamic = 'force-dynamic'

/** Clients for a month (?month=YYYY-MM, default last month) with their
 *  recap reel status. Members only see clients they're assigned to (RLS). */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const raw = req.nextUrl.searchParams.get('month')
  const thisMonth = dubaiToday().slice(0, 7)
  const month = isMonth(raw) && raw <= thisMonth ? raw : shiftMonth(thisMonth, -1)

  const { data: clients, error } = await auth.db.from('clients').select('id, company_name, status').order('company_name')
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const visible = (clients ?? []) as { id: string; company_name: string; status: string }[]
  const ids = visible.map((c) => c.id)

  const db = serviceRole()
  const { from, to } = monthRange(month)
  const approved = new Map<string, number>()
  const reels = new Map<string, any>()
  for (const chunk of chunks(ids)) {
    const [{ data: items }, { data: rows }] = await Promise.all([
      db.from('content_items').select('client_id').in('client_id', chunk).eq('status', 'client_approved').gte('client_decided_at', from).lt('client_decided_at', to).limit(5000),
      db.from('recap_reels').select('id, client_id, status, mime_type, size_bytes, duration_seconds, created_at, updated_at, shared_at').in('client_id', chunk).eq('month', `${month}-01`),
    ])
    for (const i of items ?? []) approved.set(i.client_id, (approved.get(i.client_id) ?? 0) + 1)
    for (const r of rows ?? []) reels.set(r.client_id, r)
  }

  const list = visible
    .filter((c) => c.status === 'active' || approved.has(c.id) || reels.has(c.id))
    .map((c) => ({ id: c.id, name: c.company_name, status: c.status, approved: approved.get(c.id) ?? 0, reel: reels.get(c.id) ?? null }))
    .sort((a, b) => b.approved - a.approved || a.name.localeCompare(b.name))

  return NextResponse.json({
    month, this_month: thisMonth, clients: list,
    can: { generate: OPS_WRITE.includes(auth.role), share: await canShareReels(db, auth.user.id, auth.role) },
  })
}

/** Save a freshly uploaded reel (the browser already put the file in
 *  storage through /api/recap-reels/upload). Replaces that month's reel and
 *  puts it back to draft — it must be shared again. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const clientId = typeof body?.client_id === 'string' ? body.client_id : ''
  const auth = await requireStaffForClient(clientId)
  if ('res' in auth) return auth.res
  if (!OPS_WRITE.includes(auth.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  const month = isMonth(body.month) ? body.month : null
  const path = typeof body.path === 'string' ? body.path : ''
  const mime = body.mime_type === 'video/mp4' || body.mime_type === 'video/webm' ? body.mime_type : null
  if (!month || !mime) return NextResponse.json({ error: 'Missing month or file type' }, { status: 400 })
  if (!RECAP_PATH_RE.test(path) || !path.startsWith(`${clientId}/${month}-`)) return NextResponse.json({ error: 'Unexpected file path' }, { status: 400 })

  const db = serviceRole(auth.user.id)
  const folder = path.split('/')[0]
  const name = path.split('/')[1]
  const { data: found } = await db.storage.from(RECAP_BUCKET).list(folder, { search: name, limit: 5 })
  const file = (found ?? []).find((f) => f.name === name)
  if (!file) return NextResponse.json({ error: 'The upload didn’t arrive — please try again' }, { status: 400 })

  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : null)
  const summary = body.summary && typeof body.summary === 'object' && !Array.isArray(body.summary) ? body.summary : {}
  const { data: existing } = await db.from('recap_reels').select('id, storage_path').eq('client_id', clientId).eq('month', `${month}-01`).maybeSingle()

  const row = {
    client_id: clientId, month: `${month}-01`, status: 'draft', storage_path: path, mime_type: mime,
    size_bytes: (file.metadata as any)?.size ?? num(body.size_bytes, 200_000_000),
    duration_seconds: num(body.duration_seconds, 600), width: num(body.width, 4096), height: num(body.height, 4096),
    summary: JSON.stringify(summary).length <= 4000 ? summary : {},
    created_by: auth.user.id, shared_at: null, shared_by: null,
  }
  const { data, error } = await db.from('recap_reels').upsert(row, { onConflict: 'client_id,month' }).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (existing?.storage_path && existing.storage_path !== path) await db.storage.from(RECAP_BUCKET).remove([existing.storage_path]).catch(() => null)
  await logActivity(auth.user, existing ? 'update' : 'create', 'recap_reel', data.id, `Recap reel ${month}`)
  return NextResponse.json(data)
}
