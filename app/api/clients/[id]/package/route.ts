import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { monthParam, requireStaffForClient } from '@/lib/portalAuth'
import { cleanPackageItems, getPackageTracker, listClientPackages, packageTrackerSummary } from '@/lib/clientPackages'
import { logActivity } from '@/lib/activityLog'

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

// GET ?month=YYYY-MM → { tracker, summary, packages? }
// Any staff member who can see the client gets the tracker; the package
// periods (with prices) are returned to managers+ only.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaffForClient(params.id)
  if ('res' in auth) return auth.res
  const manager = MANAGERS.includes(auth.role)
  const month = monthParam(req.nextUrl.searchParams.get('month'))
  const db = serviceRole()
  try {
    const tracker = await getPackageTracker(db, params.id, month, { audience: 'staff', includeFinance: manager })
    const packages = manager ? await listClientPackages(db, params.id) : undefined
    return NextResponse.json({ tracker, summary: packageTrackerSummary(tracker), packages, can_edit: manager }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load the package' }, { status: 500 })
  }
}

type Body = {
  id?: string
  name?: string
  starts_month?: string
  ends_month?: string | null
  monthly_fee?: number | string | null
  items?: unknown
  notes?: string | null
}

function parse(body: Body) {
  const items = cleanPackageItems(body.items)
  if (!items || !items.length) return { error: 'Add at least one line — what type and how many each month.' }
  const starts = String(body.starts_month ?? '').slice(0, 7)
  if (!MONTH_RE.test(starts)) return { error: 'Pick the first month this package applies to.' }
  const ends = body.ends_month ? String(body.ends_month).slice(0, 7) : null
  if (ends && (!MONTH_RE.test(ends) || ends < starts)) return { error: 'The last month must be on or after the first month.' }
  const fee = body.monthly_fee === null || body.monthly_fee === undefined || body.monthly_fee === '' ? null : Number(body.monthly_fee)
  if (fee !== null && (!Number.isFinite(fee) || fee < 0 || fee > 100_000_000)) return { error: 'Monthly fee must be a positive amount.' }
  return {
    row: {
      name: (body.name ?? '').trim().slice(0, 120) || 'Monthly package',
      starts_month: `${starts}-01`,
      ends_month: ends ? `${ends}-01` : null,
      monthly_fee: fee === null ? null : Math.round(fee * 100) / 100,
      items,
      notes: (body.notes ?? '').toString().trim().slice(0, 2000) || null,
    },
  }
}

// POST → create a package period; PUT (with id) → update one.
async function save(req: NextRequest, params: { id: string }, mode: 'create' | 'update') {
  const auth = await requireRoles(MANAGERS, 'clients.write')
  if ('res' in auth) return auth.res
  const body = (await req.json().catch(() => ({}))) as Body
  const parsed = parse(body)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const db = serviceRole()
  const { data: client } = await db.from('clients').select('id, company_name').eq('id', params.id).maybeSingle()
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

  if (mode === 'update') {
    if (!body.id) return NextResponse.json({ error: 'Missing package id' }, { status: 400 })
    const { data, error } = await db.from('client_packages').update(parsed.row)
      .eq('id', body.id).eq('client_id', params.id).select('*').maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    if (!data) return NextResponse.json({ error: 'Package not found' }, { status: 404 })
    await logActivity(auth.user, 'update', 'client', params.id, `${client.company_name} · package updated`)
    return NextResponse.json(data)
  }

  const { data, error } = await db.from('client_packages')
    .insert({ ...parsed.row, client_id: params.id, created_by: auth.user.id }).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'update', 'client', params.id, `${client.company_name} · package set up`)
  return NextResponse.json(data)
}

export const POST = (req: NextRequest, ctx: { params: { id: string } }) => save(req, ctx.params, 'create')
export const PUT = (req: NextRequest, ctx: { params: { id: string } }) => save(req, ctx.params, 'update')

// DELETE ?package_id= → remove one package period.
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'clients.write')
  if ('res' in auth) return auth.res
  const packageId = req.nextUrl.searchParams.get('package_id')
  if (!packageId) return NextResponse.json({ error: 'Missing package_id' }, { status: 400 })
  const { error } = await serviceRole().from('client_packages').delete().eq('id', packageId).eq('client_id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await logActivity(auth.user, 'delete', 'client', params.id, 'package period removed')
  return NextResponse.json({ success: true })
}
