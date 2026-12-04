import { NextRequest, NextResponse } from 'next/server'
import { requireLeadsWrite, serviceRole } from '@/lib/apiAuth'
import { hasPermission } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { logActivity } from '@/lib/activityLog'
import { computeTotals } from '@/lib/documentTotals'
import { DEFAULT_QUOTE_NOTES, DEFAULT_TERMS } from '@/lib/company'

type Item = { description: string; quantity: number; unit_price: number }
const dubaiDay = (offsetDays = 0) => new Date(Date.now() + 4 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10)

/**
 * One tap: qualified lead → draft quotation.
 *  - Reuses the lead's client (converted, or made for an earlier proposal),
 *    or a client with the same email, or creates one as status "lead".
 *  - Lines come from the price-list presets picked (and/or custom items).
 *  - Logs it on the lead and moves the lead to "Proposal sent" (if that stage
 *    exists and the lead isn't past it).
 * Body: { preset_ids?: string[], quantities?: { [presetId]: number }, items?: Item[],
 *         subject?, tax_rate? }. Needs CRM write + finance write.
 * Returns { quotationId, quoteNumber, clientId, stage }.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireLeadsWrite()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  if (!isAdmin(auth.role) && !(await hasPermission(db, auth.user.id, auth.role, 'finance.write'))) {
    return NextResponse.json({ error: 'Creating a quotation needs finance access — ask an admin.' }, { status: 403 })
  }
  const b = await req.json().catch(() => ({}))

  const { data: lead } = await db.from('leads')
    .select('id, company_name, contact_name, email, phone, website, notes, stage_id, status, converted_client_id, prospect_client_id, estimated_value')
    .eq('id', params.id).maybeSingle()
  if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 })

  // Lines: presets (in the order picked) + any custom lines.
  const ids: string[] = Array.isArray(b.preset_ids) ? b.preset_ids.filter((x: unknown) => typeof x === 'string').slice(0, 30) : []
  const items: Item[] = []
  if (ids.length) {
    const { data: presets, error } = await db.from('service_presets').select('id, name, description, unit_price, quantity').in('id', ids)
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    for (const id of ids) {
      const p = presets?.find((x) => x.id === id)
      if (!p) continue
      const q = Number(b.quantities?.[id])
      items.push({ description: (p.description || p.name).trim(), quantity: q > 0 ? q : Number(p.quantity) || 1, unit_price: Number(p.unit_price) || 0 })
    }
  }
  for (const it of Array.isArray(b.items) ? b.items.slice(0, 30) : []) {
    const description = typeof it?.description === 'string' ? it.description.trim() : ''
    if (!description) continue
    items.push({ description, quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1, unit_price: Number(it.unit_price) || 0 })
  }
  if (!items.length) return NextResponse.json({ error: 'Pick at least one package or add a line' }, { status: 400 })

  // Client: converted → earlier proposal → same email → new "lead" client.
  let clientId: string | null = lead.converted_client_id ?? lead.prospect_client_id ?? null
  if (clientId) {
    const { data: c } = await db.from('clients').select('id').eq('id', clientId).maybeSingle()
    if (!c) clientId = null
  }
  if (!clientId && lead.email) {
    const { data: same } = await db.from('clients').select('id').ilike('email', lead.email.trim().replace(/[%_\\]/g, (m: string) => `\\${m}`)).limit(1).maybeSingle()
    clientId = same?.id ?? null
  }
  if (!clientId) {
    const { data: c, error } = await db.from('clients').insert({
      company_name: lead.company_name, contact_person: lead.contact_name, email: lead.email, phone: lead.phone, website: lead.website,
      notes: ['From a CRM lead (proposal)', lead.notes].filter(Boolean).join('\n') || null, status: 'lead',
    }).select('id').single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    clientId = c.id
  }
  if (!lead.converted_client_id && lead.prospect_client_id !== clientId) {
    await db.from('leads').update({ prospect_client_id: clientId }).eq('id', lead.id)
  }

  const taxRate = Math.min(100, Math.max(0, Number(b.tax_rate) || 0))
  const { subtotal, taxAmount, total } = computeTotals(items, 'none', 0, taxRate)
  const subject = typeof b.subject === 'string' && b.subject.trim()
    ? b.subject.trim().slice(0, 200)
    : `Proposal for ${lead.company_name}`
  const { data: quote, error: qErr } = await db.from('quotations').insert({
    client_id: clientId, quote_number: '', status: 'draft', issue_date: dubaiDay(), expiry_date: dubaiDay(7),
    subject, notes: DEFAULT_QUOTE_NOTES, terms: DEFAULT_TERMS, discount_type: 'none', discount_value: 0,
    tax_rate: taxRate, subtotal, tax_amount: taxAmount, total, created_by: auth.user.id, lead_id: lead.id,
  }).select('id, quote_number').single()
  if (qErr) return NextResponse.json({ error: qErr.message }, { status: 400 })
  const { error: iErr } = await db.from('quotation_items').insert(items.map((it, i) => ({
    quotation_id: quote.id, description: it.description, quantity: it.quantity, unit_price: it.unit_price,
    amount: Math.round(it.quantity * it.unit_price * 100) / 100, sort_order: i,
  })))
  if (iErr) {
    await db.from('quotations').delete().eq('id', quote.id)
    return NextResponse.json({ error: iErr.message }, { status: 400 })
  }

  // Timeline + "Proposal sent" stage (only ever forward).
  await db.from('lead_activities').insert({
    lead_id: lead.id, type: 'note', created_by: auth.user.id,
    note: `Proposal drafted: ${quote.quote_number} · AED ${total.toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
  })
  let stage: string | null = null
  if (lead.status === 'open') {
    const { data: stages } = await db.from('pipeline_stages').select('id, name, position').order('position')
    const target = (stages ?? []).find((s) => /proposal/i.test(s.name))
    const current = (stages ?? []).find((s) => s.id === lead.stage_id)
    if (target && target.id !== lead.stage_id && (!current || current.position < target.position)) {
      await db.from('leads').update({ stage_id: target.id, ...(lead.estimated_value ? {} : { estimated_value: total }) }).eq('id', lead.id)
      await db.from('lead_activities').insert({ lead_id: lead.id, type: 'stage_change', created_by: auth.user.id, note: `Moved to ${target.name}` })
      stage = target.name
    } else if (!lead.estimated_value) {
      await db.from('leads').update({ estimated_value: total }).eq('id', lead.id)
    }
  }

  await logActivity(auth.user, 'create', 'quotation', quote.id, quote.quote_number)
  return NextResponse.json({ quotationId: quote.id, quoteNumber: quote.quote_number, clientId, stage, total })
}
