import { NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { getEffectivePermissions } from '@/lib/permissions'
import { isAdmin, isStaff } from '@/lib/roles'

/** Staff with CRM or finance access (owner/admin always). `write` = finance.write. */
export async function referralStaff() {
  const auth = await requireUser()
  if ('res' in auth) return { res: auth.res }
  if (!isStaff(auth.role)) return { res: NextResponse.json({ error: 'Not allowed' }, { status: 403 }) }
  const admin = isAdmin(auth.role)
  const perms = admin ? new Set<string>() : await getEffectivePermissions(serviceRole(), auth.user.id, auth.role)
  const read = admin || perms.has('leads.read') || perms.has('leads.write') || perms.has('finance.read')
  if (!read) return { res: NextResponse.json({ error: 'Referrals need CRM or finance access' }, { status: 403 }) }
  return { auth, finance: admin || perms.has('finance.read'), write: admin || perms.has('finance.write') }
}

