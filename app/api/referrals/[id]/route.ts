import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { applyReferralCredits } from '@/lib/referrals'
import { logActivity } from '@/lib/activityLog'
import { referralStaff } from '@/lib/referralAccess'

/**
 * POST — finance.write:
 *   { action: 'credit_note', note? }   settle the credit outside an invoice
 *   { action: 'apply', invoice_id }    put it on a specific unpaid invoice now
 *   { action: 'void', note? }          not eligible (e.g. a duplicate)
 * GET → the referrer's unpaid invoices the credit could go on.
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await referralStaff()
  if ('res' in gate) return gate.res
  if (!gate.finance) return NextResponse.json({ error: 'Needs finance access' }, { status: 403 })
  const db = serviceRole()
  const { data: r } = await db.from('referrals').select('referrer_client_id').eq('id', params.id).maybeSingle()
  if (!r) return NextResponse.json({ error: 'Referral not found' }, { status: 404 })
  const { data } = await db.from('invoices').select('id, invoice_number, status, total, issue_date, amount_paid')
    .eq('client_id', r.referrer_client_id).in('status', ['draft', 'sent']).order('issue_date', { ascending: false }).limit(10)
  return NextResponse.json((data ?? []).filter((i: any) => Number(i.amount_paid ?? 0) === 0))
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await referralStaff()
  if ('res' in gate) return gate.res
  if (!gate.write) return NextResponse.json({ error: 'Needs finance write access' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const db = serviceRole(gate.auth.user.id)
  const { data: r } = await db.from('referrals').select('id, referrer_client_id, referred_name, credit_status, credit_amount, credit_used').eq('id', params.id).maybeSingle()
  if (!r) return NextResponse.json({ error: 'Referral not found' }, { status: 404 })
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : null

  if (body.action === 'credit_note') {
    if (r.credit_status !== 'earned') return NextResponse.json({ error: 'Only an unused credit can be settled' }, { status: 400 })
    if (Number(r.credit_used) > 0) return NextResponse.json({ error: 'Part of this credit is already on an invoice' }, { status: 400 })
    const { data } = await db.from('referrals').update({ credit_status: 'credit_note', settled_at: new Date().toISOString(), settled_note: note ?? 'Credit note issued' })
      .eq('id', r.id).eq('credit_status', 'earned').select('id').maybeSingle()
    if (!data) return NextResponse.json({ error: 'It changed meanwhile — refresh' }, { status: 409 })
    await logActivity(gate.auth.user, 'update', 'referral', r.id, `credit note · ${r.referred_name}`)
    return NextResponse.json({ success: true })
  }
  if (body.action === 'void') {
    if (!['pending', 'earned'].includes(r.credit_status) || Number(r.credit_used) > 0) return NextResponse.json({ error: 'This credit is already used' }, { status: 400 })
    await db.from('referrals').update({ status: 'void', credit_status: 'void', settled_note: note ?? 'Marked not eligible' }).eq('id', r.id)
    await logActivity(gate.auth.user, 'update', 'referral', r.id, `void · ${r.referred_name}`)
    return NextResponse.json({ success: true })
  }
  if (body.action === 'apply') {
    if (r.credit_status !== 'earned') return NextResponse.json({ error: 'No unused credit on this referral' }, { status: 400 })
    if (typeof body.invoice_id !== 'string') return NextResponse.json({ error: 'Pick an invoice' }, { status: 400 })
    const { data: inv } = await db.from('invoices').select('id, client_id').eq('id', body.invoice_id).maybeSingle()
    if (!inv || inv.client_id !== r.referrer_client_id) return NextResponse.json({ error: 'That invoice isn’t the referrer’s' }, { status: 400 })
    const applied = await applyReferralCredits(db, inv.id, { allowSent: true })
    if (!applied) return NextResponse.json({ error: 'Nothing could be applied (paid or empty invoice?)' }, { status: 400 })
    await logActivity(gate.auth.user, 'update', 'invoice', inv.id, `referral credit AED ${applied}`)
    return NextResponse.json({ success: true, applied })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
