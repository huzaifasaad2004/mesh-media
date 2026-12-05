import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, requireStaff, serviceRole } from '@/lib/apiAuth'
import { hasPermission } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { cleanPreset, PRESET_FIELDS } from '@/lib/salesSettings'

/** Price list / package presets for one-tap proposals. Readable by anyone who
 *  can see the CRM or finance; ?all=1 includes switched-off presets. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  if (!isAdmin(auth.role)) {
    const checks = await Promise.all(['leads.read', 'leads.write', 'finance.read'].map((p) => hasPermission(db, auth.user.id, auth.role, p)))
    if (!checks.some(Boolean)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }
  let q = db.from('service_presets').select(PRESET_FIELDS).order('position').order('name')
  if (req.nextUrl.searchParams.get('all') !== '1') q = q.eq('active', true)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

/** Managers (or finance.write) add presets. Body: { name, description?, unit_price, quantity?, unit? } */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS, 'finance.write')
  if ('res' in auth) return auth.res
  const clean = cleanPreset(await req.json().catch(() => ({})))
  if (!clean.name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  const db = serviceRole()
  const { count } = await db.from('service_presets').select('id', { count: 'exact', head: true })
  const { data, error } = await db.from('service_presets').insert({ position: count ?? 0, ...clean, created_by: auth.user.id }).select(PRESET_FIELDS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}
