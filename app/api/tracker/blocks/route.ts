import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { activityPct, dubaiDayRange, signShots, TRACKER_BUCKET, TRACKER_VIEWERS } from '@/lib/tracker'

export const runtime = 'nodejs'
const MAX_BYTES = 3 * 1024 * 1024

/** Desktop tracker → one 10-minute block (numbers + optional screenshot).
 *  Re-sending the same block replaces it, so the app can retry safely. */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const form = await req.formData().catch(() => null)
  if (!form) return NextResponse.json({ error: 'Expected multipart form data' }, { status: 400 })

  const blockStart = new Date(String(form.get('block_start') ?? ''))
  if (Number.isNaN(blockStart.getTime()) || blockStart.getTime() % 60_000 !== 0) {
    return NextResponse.json({ error: 'block_start must be an ISO time on a whole minute' }, { status: 400 })
  }
  if (blockStart.getTime() > Date.now() + 5 * 60_000 || blockStart.getTime() < Date.now() - 14 * 86400_000) {
    return NextResponse.json({ error: 'block_start is out of range' }, { status: 400 })
  }
  const tracked = Math.max(0, Math.min(3600, Math.round(Number(form.get('tracked_seconds')) || 0)))
  const active = Math.max(0, Math.min(tracked, Math.round(Number(form.get('active_seconds')) || 0)))
  const entryId = typeof form.get('time_entry_id') === 'string' && form.get('time_entry_id') ? String(form.get('time_entry_id')) : null
  const takenAt = form.get('taken_at') ? new Date(String(form.get('taken_at'))) : null
  const shot = form.get('screenshot')
  const statusIn = String(form.get('screenshot_status') ?? '')
  const db = serviceRole()

  // Only link to the person's own time entry.
  let timeEntryId: string | null = null
  if (entryId) {
    const { data: entry } = await db.from('time_entries').select('id').eq('id', entryId).eq('user_id', auth.user.id).maybeSingle()
    timeEntryId = entry?.id ?? null
  }

  const { data: existing } = await db.from('tracker_blocks').select('id, storage_path, deleted_at')
    .eq('user_id', auth.user.id).eq('block_start', blockStart.toISOString()).maybeSingle()
  // The person already deleted this block on the website — keep it deleted.
  if (existing?.deleted_at) return NextResponse.json({ ok: true, id: existing.id, deleted: true })

  let storagePath: string | null = existing?.storage_path ?? null
  let screenshotStatus = ['ok', 'denied', 'failed'].includes(statusIn) ? statusIn : 'none'
  if (shot && typeof shot !== 'string') {
    if (shot.size > MAX_BYTES) return NextResponse.json({ error: 'Screenshot is larger than 3 MB' }, { status: 413 })
    const bytes = Buffer.from(await shot.arrayBuffer())
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return NextResponse.json({ error: 'Screenshot must be a JPEG' }, { status: 415 })
    const day = new Date(blockStart.getTime() + 4 * 3600_000).toISOString().slice(0, 10)
    storagePath = `${auth.user.id}/${day}/${blockStart.toISOString().replace(/[:.]/g, '-')}.jpg`
    const { error: upErr } = await db.storage.from(TRACKER_BUCKET).upload(storagePath, bytes, { contentType: 'image/jpeg', upsert: true })
    if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })
    screenshotStatus = 'ok'
  } else if (storagePath) {
    // A re-send without a screenshot replaces the block: the tracker dropped
    // the image (e.g. it was taken after the person walked away).
    await db.storage.from(TRACKER_BUCKET).remove([storagePath])
    storagePath = null
  }

  const { data, error } = await db.from('tracker_blocks').upsert({
    user_id: auth.user.id, block_start: blockStart.toISOString(), time_entry_id: timeEntryId,
    tracked_seconds: tracked, active_seconds: active,
    taken_at: takenAt && !Number.isNaN(takenAt.getTime()) ? takenAt.toISOString() : null,
    storage_path: storagePath, screenshot_status: screenshotStatus,
  }, { onConflict: 'user_id,block_start' }).select('id').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, id: data.id })
}

/** A person's day: ?user=<id>&date=YYYY-MM-DD (Dubai). Managers+ can see
 *  anyone; everyone else only themselves. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const canSeeAll = TRACKER_VIEWERS.includes(auth.role)
  const userId = req.nextUrl.searchParams.get('user') || auth.user.id
  if (userId !== auth.user.id && !canSeeAll) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const { day, start, end } = dubaiDayRange(req.nextUrl.searchParams.get('date'))
  const db = serviceRole()
  const [{ data: blocks, error }, { data: entries }] = await Promise.all([
    db.from('tracker_blocks').select('id, block_start, tracked_seconds, active_seconds, taken_at, storage_path, screenshot_status, deleted_at, time_entry_id')
      .eq('user_id', userId).gte('block_start', start).lt('block_start', end).order('block_start'),
    db.from('time_entries').select('id, description, task:tasks(title), project:projects(name), client:clients(company_name)')
      .eq('user_id', userId).gte('started_at', new Date(Date.parse(start) - 86400_000).toISOString()).lt('started_at', end),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const urls = await signShots(db, (blocks ?? []).filter((b) => !b.deleted_at).map((b) => b.storage_path!).filter(Boolean))
  const label = new Map((entries ?? []).map((e: any) => {
    const one = (x: any) => (Array.isArray(x) ? x[0] : x)
    return [e.id, one(e.task)?.title || e.description || one(e.project)?.name || one(e.client)?.company_name || null]
  }))
  const live = (blocks ?? []).filter((b) => !b.deleted_at)
  const tracked = live.reduce((s, b) => s + b.tracked_seconds, 0)
  const active = live.reduce((s, b) => s + Math.min(b.active_seconds, b.tracked_seconds), 0)
  return NextResponse.json({
    day, user_id: userId, tracked_seconds: tracked, active_pct: activityPct(active, tracked),
    blocks: (blocks ?? []).map((b) => ({
      id: b.id, block_start: b.block_start, tracked_seconds: b.tracked_seconds, active_seconds: b.active_seconds,
      activity_pct: activityPct(b.active_seconds, b.tracked_seconds), taken_at: b.taken_at,
      screenshot_status: b.deleted_at ? 'deleted' : b.screenshot_status, deleted: !!b.deleted_at,
      image_url: b.deleted_at || !b.storage_path ? null : urls[b.storage_path] ?? null,
      working_on: b.time_entry_id ? label.get(b.time_entry_id) ?? null : null,
    })),
  })
}
