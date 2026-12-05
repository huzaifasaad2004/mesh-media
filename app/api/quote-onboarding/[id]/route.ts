import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { bookKickoff, runQuoteOnboarding, type ConfirmInput } from '@/lib/quoteOnboarding'

/**
 * Manage one quote-accepted onboarding. Managers (or clients.write).
 * Body:
 *   { action: 'retry' }                         redo every unfinished step
 *   { action: 'confirm', items?, skip_package?, monthly_fee?, account_manager_id?,
 *     role_people?, invite_email?, skip_invite?, add_tasks_anyway?, skip_tasks? }
 *                                               answer the "needs review" steps
 *   { action: 'book', start }                   book one of the proposed kickoff slots
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRoles(MANAGERS, 'clients.write')
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const db = serviceRole(auth.user.id)

  const { data: row } = await db.from('quote_onboardings').select('id, quotation_id, client_id').eq('id', params.id).maybeSingle()
  if (!row) return NextResponse.json({ error: 'Onboarding not found' }, { status: 404 })
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin

  try {
    if (body.action === 'book') {
      if (typeof body.start !== 'string') return NextResponse.json({ error: 'Pick a slot' }, { status: 400 })
      const meeting = await bookKickoff(db, row.id, body.start, { id: auth.user.id })
      await logActivity(auth.user, 'create', 'meeting', meeting.id, meeting.title)
      return NextResponse.json({ success: true, meeting_id: meeting.id })
    }

    let confirm: ConfirmInput | undefined
    if (body.action === 'confirm') {
      confirm = {}
      if (Array.isArray(body.items)) confirm.items = body.items.slice(0, 20).map((i: any) => ({ deliverable_type: String(i?.deliverable_type ?? ''), quantity: Number(i?.quantity) }))
      if (body.skip_package === true) confirm.skip_package = true
      if ('monthly_fee' in body) {
        const fee = body.monthly_fee === null || body.monthly_fee === '' ? null : Number(body.monthly_fee)
        if (fee !== null && (!Number.isFinite(fee) || fee < 0 || fee > 100_000_000)) return NextResponse.json({ error: 'Monthly fee must be a positive amount' }, { status: 400 })
        confirm.monthly_fee = fee
      }
      if (typeof body.account_manager_id === 'string') confirm.account_manager_id = body.account_manager_id
      if (body.role_people && typeof body.role_people === 'object') confirm.role_people = body.role_people
      if (typeof body.invite_email === 'string') {
        const email = body.invite_email.trim()
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'Enter a valid email' }, { status: 400 })
        if (email) {
          confirm.invite_email = email
          // Keep it on the client too, so invoices and reports reach them.
          await db.from('clients').update({ email }).eq('id', row.client_id).is('email', null)
        }
      }
      if (body.skip_invite === true) confirm.skip_invite = true
      if (body.add_tasks_anyway === true) confirm.add_tasks_anyway = true
      if (body.skip_tasks === true) confirm.skip_tasks = true
    } else if (body.action !== 'retry') {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    }

    const result = await runQuoteOnboarding(db, row.quotation_id, { trigger: 'retry', actorId: auth.user.id, baseUrl, confirm })
    if (!result) return NextResponse.json({ error: 'The quotation is no longer accepted' }, { status: 400 })
    await logActivity(auth.user, body.action === 'confirm' ? 'confirm' : 'retry', 'quote_onboarding', row.id, result.status)
    return NextResponse.json({ success: true, status: result.status })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Something went wrong' }, { status: 400 })
  }
}
