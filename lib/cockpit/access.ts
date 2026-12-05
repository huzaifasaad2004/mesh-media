import type { SupabaseClient } from '@supabase/supabase-js'
import { getEffectivePermissions } from '@/lib/permissions'
import { isAdmin, isStaff } from '@/lib/roles'

/**
 * What one person may see in the owner cockpit. Owner/admin see everything;
 * everyone else follows their real effective permissions (role defaults +
 * per-person overrides), exactly like the rest of Agency OS.
 *
 *  finance   → money (cash in/out, invoices, revenue, profit)
 *  payroll   → anything derived from salaries (team cost, salaries due)
 *  leads     → CRM leads
 *  manager   → team-wide views (who's working, approvals, alerts)
 */
export type Viewer = {
  id: string
  role: string
  admin: boolean
  manager: boolean
  staff: boolean
  finance: boolean
  payroll: boolean
  leads: boolean
  contractors: boolean
  /** Ads hub rule (lib/roles.ts navVisible '/ads'): managers or finance. */
  ads: boolean
}

export const MANAGER_ROLES = ['owner', 'admin', 'manager']

export async function viewerFor(db: SupabaseClient, id: string, role: string): Promise<Viewer> {
  const admin = isAdmin(role)
  let perms = new Set<string>()
  if (!admin && isStaff(role)) {
    try { perms = await getEffectivePermissions(db, id, role) } catch { /* role defaults unavailable → least access */ }
  }
  const has = (p: string) => admin || perms.has(p)
  const manager = MANAGER_ROLES.includes(role)
  const finance = has('finance.read')
  return {
    id, role, admin, manager, staff: isStaff(role),
    finance,
    payroll: has('payroll.read') || has('payroll.write'),
    leads: has('leads.read') || has('leads.write'),
    contractors: has('contractors.read') || has('contractors.write'),
    ads: role === 'manager' || admin || finance,
  }
}

/** Everyone who runs the agency (owner/admin/manager), not archived. */
export async function managerViewers(db: SupabaseClient): Promise<Viewer[]> {
  const { data } = await db.from('profiles').select('id, role').in('role', MANAGER_ROLES).is('archived_at', null)
  const out: Viewer[] = []
  for (const p of data ?? []) out.push(await viewerFor(db, p.id, p.role))
  return out
}
