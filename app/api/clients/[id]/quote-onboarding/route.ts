import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { onboardingsForClient, mapQuoteLines, runQuoteOnboarding, STEP_KEYS, STEP_LABEL } from '@/lib/quoteOnboarding'
import { MONTHLY_PACKAGE, templateRoles } from '@/lib/taskTemplates'

/**
 * GET → this client's quote-accepted onboardings (newest first) for the
 * "Onboarding" checklist card, plus what the review screen needs: the
 * automatic line mapping, the team (for account manager / who-makes-what
 * pickers) and the template's roles. Managers only (it shows the quote).
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'clients.write')
  if ('res' in auth) return auth.res
  const db = serviceRole()
  try {
    const [rows, { data: team }, { data: client }, { data: accepted }] = await Promise.all([
      onboardingsForClient(db, params.id),
      db.from('profiles').select('id, full_name, email, role').in('role', ['owner', 'admin', 'manager', 'member']).is('archived_at', null).order('full_name'),
      db.from('clients').select('id, company_name, email, account_manager_id').eq('id', params.id).maybeSingle(),
      db.from('quotations').select('id, quote_number, total, decided_at, issue_date').eq('client_id', params.id).eq('status', 'accepted')
        .order('issue_date', { ascending: false }).limit(10),
    ])
    const started = new Set(rows.map((r: any) => r.quotation_id))
    const onboardings = rows.map((r: any) => {
      const items = ((r.quote?.items ?? []) as any[]).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      const plan = mapQuoteLines(items)
      return {
        id: r.id, quotation_id: r.quotation_id, status: r.status, trigger: r.trigger,
        quote: r.quote ? { quote_number: r.quote.quote_number, total: Number(r.quote.total), subject: r.quote.subject } : null,
        steps: STEP_KEYS.map((k) => ({ key: k, label: STEP_LABEL[k], ...r.steps[k] })),
        plan: { lines: plan.lines, items: plan.items, monthly_fee: plan.monthly_fee, reasons: plan.reasons },
        package_id: r.package_id, task_month: r.task_month, task_count: r.task_count,
        kickoff_slots: r.kickoff_meeting_id ? [] : r.kickoff_slots ?? [], kickoff_meeting_id: r.kickoff_meeting_id,
        account_manager_id: r.account_manager_id, last_error: r.last_error,
        created_at: r.created_at, completed_at: r.completed_at,
        running: !!r.locked_until && Date.parse(r.locked_until) > Date.now(),
      }
    })
    return NextResponse.json({
      onboardings,
      client: client ? { id: client.id, company_name: client.company_name, email: client.email, account_manager_id: client.account_manager_id ?? null } : null,
      team: (team ?? []).map((p: any) => ({ id: p.id, name: p.full_name || p.email || 'Team member' })),
      roles: templateRoles(MONTHLY_PACKAGE),
      not_started: (accepted ?? []).filter((q: any) => !started.has(q.id))
        .map((q: any) => ({ id: q.id, quote_number: q.quote_number, total: Number(q.total), decided_at: q.decided_at ?? q.issue_date })),
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    // Before the migration the table doesn't exist — show nothing rather than an error.
    return NextResponse.json({ onboardings: [], client: null, team: [], roles: [], not_started: [], error: e instanceof Error ? e.message : null })
  }
}

/** POST { quotation_id } → start onboarding for an accepted quote of this
 *  client that never had one (e.g. accepted while auto-onboarding was off). */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'clients.write')
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  if (typeof body.quotation_id !== 'string') return NextResponse.json({ error: 'Pick a quotation' }, { status: 400 })
  const db = serviceRole(auth.user.id)
  const { data: quote } = await db.from('quotations').select('id, status, client_id').eq('id', body.quotation_id).maybeSingle()
  if (!quote || quote.client_id !== params.id) return NextResponse.json({ error: 'Quotation not found' }, { status: 404 })
  if (quote.status !== 'accepted') return NextResponse.json({ error: 'Only accepted quotations start onboarding' }, { status: 400 })
  try {
    const row = await runQuoteOnboarding(db, quote.id, { trigger: 'retry', actorId: auth.user.id, baseUrl: process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin })
    return NextResponse.json({ success: true, id: row?.id ?? null, status: row?.status ?? null })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t start onboarding' }, { status: 400 })
  }
}
