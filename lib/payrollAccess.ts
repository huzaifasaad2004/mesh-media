import type { SupabaseClient } from '@supabase/supabase-js'
import { isAdmin } from '@/lib/roles'
import { getEffectivePermissions } from '@/lib/permissions'

/** Owner/admin, or anyone with payroll.read / payroll.write — the same rule as
 *  the salaries RLS and the "salary expenses payroll only" expenses policy. */
export async function canSeePayroll(db: SupabaseClient, userId: string, role: string) {
  if (isAdmin(role)) return true
  const perms = await getEffectivePermissions(db, userId, role)
  return perms.has('payroll.read') || perms.has('payroll.write')
}

export async function canEditPayroll(db: SupabaseClient, userId: string, role: string) {
  if (isAdmin(role)) return true
  return (await getEffectivePermissions(db, userId, role)).has('payroll.write')
}
