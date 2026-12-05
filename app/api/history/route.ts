import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { isAdmin } from '@/lib/roles'
import { getEffectivePermissions } from '@/lib/permissions'
import { ACTIVITY_TYPES, HISTORY_TABLES, buildHistory, type HistoryTable } from '@/lib/recordHistory'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET ?table=invoices|quotations|expenses|clients|salaries|salary_payments&id=
 *  — who changed what on one record, newest first. The same people who can
 *  see the record see its history: checked here AND by the record_changes
 *  RLS policy (the rows are read with the caller's own session). Salary
 *  history needs a payroll permission. */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const table = req.nextUrl.searchParams.get('table') as HistoryTable
  const id = req.nextUrl.searchParams.get('id') ?? ''
  if (!HISTORY_TABLES.includes(table) || !UUID.test(id)) return NextResponse.json({ error: 'Unknown record' }, { status: 400 })

  const lookup = serviceRole()
  if (!isAdmin(auth.role)) {
    const perms = await getEffectivePermissions(lookup, auth.user.id, auth.role)
    const payroll = perms.has('payroll.read') || perms.has('payroll.write')
    const finance = perms.has('finance.read')
    const ok = table === 'clients' ? true
      : table === 'salaries' || table === 'salary_payments' ? payroll
      : finance
    if (!ok) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }

  // RLS client: record_changes only returns rows this person may see.
  const { data: rows, error } = await auth.db.from('record_changes')
    .select('id, action, changes, label, actor_id, changed_at')
    .eq('table_name', table).eq('record_id', id).order('changed_at', { ascending: false }).limit(150)
  if (error) {
    const missing = /record_changes/.test(error.message)
    return NextResponse.json({ error: missing ? 'History isn’t switched on yet (database update pending).' : error.message }, { status: missing ? 503 : 400 })
  }
  // No visible field history and no access to the record → nothing to show.
  // Lifecycle events from the audit log ("sent", "paid") are only added when
  // the person could see at least one change (i.e. passed the RLS check).
  let events: any[] = []
  if ((rows ?? []).length) {
    const { data } = await lookup.from('activity_log').select('id, action, entity_label, actor_id, actor_email, created_at')
      .in('entity_type', ACTIVITY_TYPES[table]).eq('entity_id', id)
      .not('action', 'in', '(create,update,delete)').order('created_at', { ascending: false }).limit(50)
    events = data ?? []
  }
  const entries = await buildHistory(lookup, table, (rows ?? []) as any, events)
  return NextResponse.json({ table, id, entries })
}
