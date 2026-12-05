import * as crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { computeTotals } from '@/lib/documentTotals'
import { getGrowthSettings, describeReward, type GrowthSettings } from '@/lib/growthSettings'
import { notifyUsers, staffIds } from '@/lib/notify'
import { portalUserIds } from '@/lib/portalAuth'

/**
 * Client referrals.
 *
 *  • Every client gets a personal code → m3m.ae/r/<code> (portal + app "Refer a friend").
 *  • The public page's form creates a CRM lead (source 'referral', tagged
 *    leads.referred_by_client_id) and a `referrals` row.
 *  • When the referred lead becomes a client AND pays its first invoice, the
 *    referrer earns a credit (growth_settings: flat AED or % of that first
 *    invoice before VAT, optional cap).
 *  • The credit is applied automatically as a negative "Referral credit" line
 *    on the referrer's next invoice (new invoices + drafts), or staff record
 *    it as a credit note. referral_credit_applications (unique per referral +
 *    invoice) and an optimistic credit_used check make double-applying
 *    impossible.
 *
 * Every function takes a SERVICE-ROLE client; callers gate first.
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O/1/I
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
export const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae').replace(/\/$/, '')
export const referralLink = (code: string) => `${appUrl()}/r/${code}`
export const CODE_RE = /^[A-Z0-9]{6,12}$/

function makeCode(company: string) {
  const prefix = (company || 'MESH').toUpperCase().replace(/[^A-Z]/g, '').replace(/[OI]/g, '').slice(0, 4).padEnd(3, 'X')
  const bytes = crypto.randomBytes(4)
  let tail = ''
  for (let i = 0; i < 4; i++) tail += ALPHABET[bytes[i] % ALPHABET.length]
  return `${prefix}${tail}`
}

/** The client's code (created the first time it's asked for). */
export async function ensureReferralCode(db: SupabaseClient, clientId: string): Promise<{ code: string; active: boolean }> {
  const { data: existing } = await db.from('referral_codes').select('code, active').eq('client_id', clientId).maybeSingle()
  if (existing) return existing
  const { data: client } = await db.from('clients').select('company_name').eq('id', clientId).single()
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = makeCode(client?.company_name ?? '')
    const { data, error } = await db.from('referral_codes').insert({ client_id: clientId, code }).select('code, active').single()
    if (!error && data) return data
    if ((error as any)?.code === '23505') {
      // Either the code clashed (try another) or another request created this client's code.
      const { data: again } = await db.from('referral_codes').select('code, active').eq('client_id', clientId).maybeSingle()
      if (again) return again
      continue
    }
    throw new Error(error?.message ?? 'Couldn’t create a referral code')
  }
  throw new Error('Couldn’t create a referral code')
}

export async function referrerForCode(db: SupabaseClient, code: string) {
  if (!CODE_RE.test(code)) return null
  const { data } = await db.from('referral_codes').select('client_id, code, active, client:clients(id, company_name, status, email, account_manager_id)').eq('code', code).maybeSingle()
  const client = Array.isArray((data as any)?.client) ? (data as any).client[0] : (data as any)?.client
  if (!data || !data.active || !client || client.status === 'churned') return null
  return { clientId: data.client_id as string, code: data.code as string, company: client.company_name as string, email: client.email as string | null, accountManagerId: (client.account_manager_id ?? null) as string | null }
}

export type PublicReferralInput = { name: string; company?: string | null; email?: string | null; phone?: string | null; message?: string | null }

/** Validates the public form. Returns cleaned values or an error message. */
export function cleanReferralForm(b: any): { value: PublicReferralInput } | { error: string } {
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')
  const name = text(b?.name, 120)
  const company = text(b?.company, 160)
  const email = text(b?.email, 200).toLowerCase()
  const phone = text(b?.phone, 40)
  const message = typeof b?.message === 'string' ? b.message.trim().slice(0, 1500) : ''
  if (name.length < 2) return { error: 'Please tell us your name.' }
  if (!email && !phone) return { error: 'Please leave an email or a phone number so we can reach you.' }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: 'That email doesn’t look right.' }
  if (phone && !/^[+\d][\d\s()-]{6,}$/.test(phone)) return { error: 'That phone number doesn’t look right.' }
  return { value: { name, company: company || null, email: email || null, phone: phone || null, message: message || null } }
}

export const ipHash = (ip: string | null) =>
  ip ? crypto.createHash('sha256').update(`${ip}|${process.env.CRON_SECRET ?? 'mesh-referrals'}`).digest('hex').slice(0, 32) : null

const escapeLike = (v: string) => v.replace(/[%_\\]/g, (m) => `\\${m}`)

/**
 * Public form → CRM lead + referral row. Returns { ok } (never tells the
 * visitor whether they're already a client), or { error, status } for
 * validation / rate-limit problems.
 */
export async function createReferralLead(db: SupabaseClient, code: string, input: PublicReferralInput, ip: string | null): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const ref = await referrerForCode(db, code)
  if (!ref) return { ok: false, status: 404, error: 'This referral link isn’t active any more.' }

  const hash = ipHash(ip)
  const hourAgo = new Date(Date.now() - 3600_000).toISOString()
  const dayAgo = new Date(Date.now() - 86400_000).toISOString()
  const [byIp, byCode] = await Promise.all([
    hash ? db.from('referrals').select('id', { count: 'exact', head: true }).eq('ip_hash', hash).gte('created_at', hourAgo) : Promise.resolve({ count: 0 }),
    db.from('referrals').select('id', { count: 'exact', head: true }).eq('code', code).gte('created_at', dayAgo),
  ])
  if ((byIp.count ?? 0) >= 5 || (byCode.count ?? 0) >= 40) return { ok: false, status: 429, error: 'Thanks — we’ve already received a few of these. Please try again later.' }

  const first = input.name.split(' ')[0]
  const base = { referrer_client_id: ref.clientId, code, referred_name: first, referred_company: input.company, ip_hash: hash }

  // Already a client, or referring themselves → recorded, but no credit.
  if (input.email) {
    const [{ data: client }, ] = await Promise.all([
      db.from('clients').select('id').ilike('email', escapeLike(input.email)).limit(1).maybeSingle(),
    ])
    if (client || (ref.email && ref.email.toLowerCase() === input.email)) {
      await db.from('referrals').insert({ ...base, status: 'void', credit_status: 'void', settled_note: client ? 'Already a client' : 'Self-referral' })
      return { ok: true }
    }
    // An open lead with the same email: tag it instead of duplicating.
    const { data: open } = await db.from('leads').select('id, referred_by_client_id').ilike('email', escapeLike(input.email)).eq('status', 'open').limit(1).maybeSingle()
    if (open) {
      const { data: taken } = await db.from('referrals').select('id').eq('lead_id', open.id).maybeSingle()
      if (!taken) {
        if (!open.referred_by_client_id) await db.from('leads').update({ referred_by_client_id: ref.clientId }).eq('id', open.id)
        await db.from('referrals').insert({ ...base, lead_id: open.id })
        await db.from('lead_activities').insert({ lead_id: open.id, type: 'note', note: `Referred by ${ref.company} (referral link)` })
      }
      return { ok: true }
    }
  }

  const { data: stage } = await db.from('pipeline_stages').select('id').order('position').limit(1).maybeSingle()
  const notes = [`Referred by ${ref.company} (referral link ${code})`, input.message].filter(Boolean).join('\n')
  const { data: lead, error } = await db.from('leads').insert({
    company_name: input.company || input.name,
    contact_name: input.name, email: input.email, phone: input.phone,
    source: 'referral', stage_id: stage?.id ?? null, status: 'open',
    assigned_to: ref.accountManagerId, notes, referred_by_client_id: ref.clientId,
  }).select('id').single()
  if (error) return { ok: false, status: 500, error: 'Something went wrong — please try again.' }

  await Promise.all([
    db.from('lead_activities').insert({ lead_id: lead.id, type: 'note', note: `Referral from ${ref.company}` }),
    db.from('referrals').insert({ ...base, lead_id: lead.id }),
  ])

  const team = await staffIds(db, ['owner', 'admin', 'manager']).catch(() => [] as string[])
  await notifyUsers(db, {
    userIds: [...team, ref.accountManagerId],
    title: `New referral: ${input.name}${input.company ? ` (${input.company})` : ''}`,
    body: `Referred by ${ref.company}. ${[input.phone, input.email].filter(Boolean).join(' · ')}`,
    href: '/crm', category: 'task_assignment', email: false, pushCategory: 'lead',
    pushData: { leadId: lead.id, ...(input.phone ? { phone: input.phone } : {}) },
  }).catch(() => {})
  return { ok: true }
}

/** The credit for a first paid invoice, by the current settings. */
export function rewardFor(s: Pick<GrowthSettings, 'referral_reward_type' | 'referral_reward_value' | 'referral_reward_cap'>, invoice: { total: number; tax_amount: number }) {
  if (s.referral_reward_type === 'percent') {
    const preVat = Math.max(0, Number(invoice.total) - Number(invoice.tax_amount))
    const v = round2(preVat * (s.referral_reward_value / 100))
    return s.referral_reward_cap ? Math.min(v, s.referral_reward_cap) : v
  }
  return round2(s.referral_reward_value)
}

/**
 * Referred leads that became paying clients → credit earned. Safe to run
 * any number of times (each referral moves pending → earned once).
 */
export async function processReferralConversions(db: SupabaseClient) {
  const settings = await getGrowthSettings(db)
  const { data: open } = await db.from('referrals')
    .select('id, referrer_client_id, referred_name, lead_id, status, credit_status, lead:leads(converted_client_id, prospect_client_id, status)')
    .in('status', ['new', 'won']).eq('credit_status', 'pending').not('lead_id', 'is', null).limit(500)
  let earned = 0
  let voided = 0
  for (const r of (open ?? []) as any[]) {
    const lead = Array.isArray(r.lead) ? r.lead[0] : r.lead
    if (!lead) continue
    if (lead.status === 'lost') {
      await db.from('referrals').update({ status: 'lost' }).eq('id', r.id).eq('credit_status', 'pending')
      continue
    }
    const clientId = lead.converted_client_id ?? lead.prospect_client_id
    if (!clientId) continue
    if (clientId === r.referrer_client_id) {
      await db.from('referrals').update({ status: 'void', credit_status: 'void', settled_note: 'Self-referral' }).eq('id', r.id).eq('credit_status', 'pending')
      voided++
      continue
    }
    const { data: inv } = await db.from('invoices').select('id, total, tax_amount, paid_date')
      .eq('client_id', clientId).eq('status', 'paid').order('paid_date', { ascending: true }).limit(1).maybeSingle()
    if (!inv) {
      if (r.status === 'new') await db.from('referrals').update({ status: 'won', converted_client_id: clientId }).eq('id', r.id).eq('status', 'new')
      continue
    }
    const amount = rewardFor(settings, { total: Number(inv.total), tax_amount: Number(inv.tax_amount) })
    const { data: updated } = await db.from('referrals').update({
      status: 'won', converted_client_id: clientId, first_paid_invoice_id: inv.id,
      credit_amount: amount, credit_status: amount > 0 ? 'earned' : 'void', earned_at: new Date().toISOString(),
    }).eq('id', r.id).eq('credit_status', 'pending').select('id').maybeSingle()
    if (!updated || amount <= 0) continue
    earned++

    const aed = `AED ${amount.toLocaleString('en-AE', { minimumFractionDigits: 2 })}`
    const [clientUsers, finance, { data: referrer }] = await Promise.all([
      portalUserIds(r.referrer_client_id).catch(() => [] as string[]),
      staffIds(db, ['owner', 'admin']).catch(() => [] as string[]),
      db.from('clients').select('company_name').eq('id', r.referrer_client_id).maybeSingle(),
    ])
    await notifyUsers(db, {
      userIds: clientUsers, title: `You earned a ${aed} referral credit`,
      body: `Thank you for referring ${r.referred_name}! It comes off your next invoice automatically.`,
      href: '/portal/referrals', category: 'critical_alert',
    }).catch(() => {})
    await notifyUsers(db, {
      userIds: finance, title: `Referral credit earned: ${referrer?.company_name ?? 'a client'}`,
      body: `${r.referred_name} paid their first invoice — ${aed} comes off ${referrer?.company_name ?? 'the referrer'}’s next invoice.`,
      href: '/referrals', category: 'critical_alert', email: false,
    }).catch(() => {})
  }
  const applied = await applyCreditsToDrafts(db)
  return { earned, voided, applied }
}

/**
 * Apply the referrer's available credits to one invoice as negative
 * "Referral credit" lines, then recompute the totals (same maths as the
 * invoice API, VAT on the reduced amount). Only unpaid invoices; `sent`
 * ones only when the caller says so (new invoices, before they're emailed,
 * or staff choosing it). Returns the total applied.
 */
export async function applyReferralCredits(db: SupabaseClient, invoiceId: string, opts: { allowSent?: boolean } = {}): Promise<number> {
  const { data: inv } = await db.from('invoices')
    .select('id, client_id, status, amount_paid, discount_type, discount_value, tax_rate')
    .eq('id', invoiceId).maybeSingle()
  if (!inv) return 0
  const allowed = inv.status === 'draft' || (opts.allowSent && inv.status === 'sent')
  if (!allowed || Number(inv.amount_paid ?? 0) > 0) return 0

  const { data: credits } = await db.from('referrals').select('id, referred_name, credit_amount, credit_used')
    .eq('referrer_client_id', inv.client_id).eq('credit_status', 'earned').order('earned_at', { ascending: true })
  if (!credits?.length) return 0

  const itemsOf = async () => ((await db.from('invoice_items').select('quantity, unit_price').eq('invoice_id', invoiceId)).data ?? []) as { quantity: number; unit_price: number }[]
  let applied = 0
  for (const c of credits) {
    const items = await itemsOf()
    const { taxable } = computeTotals(items, inv.discount_type, Number(inv.discount_value), Number(inv.tax_rate))
    const used = round2(Number(c.credit_used))
    const remaining = round2(Number(c.credit_amount) - used)
    const amount = round2(Math.min(remaining, taxable))
    if (amount <= 0) break

    // 1. Claim the credit (optimistic: only if nobody used it meanwhile).
    const newUsed = round2(used + amount)
    const { data: claimed } = await db.from('referrals').update({
      credit_used: newUsed,
      ...(newUsed >= round2(Number(c.credit_amount)) ? { credit_status: 'applied', settled_at: new Date().toISOString() } : {}),
    }).eq('id', c.id).eq('credit_status', 'earned').eq('credit_used', used).select('id').maybeSingle()
    if (!claimed) continue
    const undoClaim = () => db.from('referrals').update({ credit_used: used, credit_status: 'earned', settled_at: null }).eq('id', c.id)

    // 2. One application per referral + invoice (unique index).
    const { data: app, error: appErr } = await db.from('referral_credit_applications')
      .insert({ referral_id: c.id, invoice_id: invoiceId, amount }).select('id').single()
    if (appErr || !app) { await undoClaim(); continue }

    // 3. The line itself.
    const { data: item, error: itemErr } = await db.from('invoice_items').insert({
      invoice_id: invoiceId, description: `Referral credit — thank you for referring ${c.referred_name}`,
      quantity: 1, unit_price: -amount, amount: -amount, sort_order: 999,
    }).select('id').single()
    if (itemErr || !item) {
      await db.from('referral_credit_applications').delete().eq('id', app.id)
      await undoClaim()
      continue
    }
    await db.from('referral_credit_applications').update({ invoice_item_id: item.id }).eq('id', app.id)
    applied = round2(applied + amount)
  }

  if (applied > 0) {
    const items = await itemsOf()
    const { subtotal, taxAmount, total } = computeTotals(items, inv.discount_type, Number(inv.discount_value), Number(inv.tax_rate))
    await db.from('invoices').update({ subtotal, tax_amount: taxAmount, total }).eq('id', invoiceId)
  }
  return applied
}

/** Daily: earned credits → the referrer's draft invoices (never a sent one). */
export async function applyCreditsToDrafts(db: SupabaseClient) {
  const { data: credits } = await db.from('referrals').select('referrer_client_id').eq('credit_status', 'earned').limit(500)
  const clients = Array.from(new Set((credits ?? []).map((c: any) => c.referrer_client_id)))
  let total = 0
  for (const clientId of clients) {
    const { data: drafts } = await db.from('invoices').select('id').eq('client_id', clientId).eq('status', 'draft')
      .order('issue_date', { ascending: true }).limit(3)
    for (const d of drafts ?? []) total = round2(total + await applyReferralCredits(db, d.id))
  }
  return total
}

/** Best-effort hook for invoice creation routes — never throws. */
export async function applyReferralCreditsBestEffort(db: SupabaseClient, invoiceId: string) {
  try {
    return await applyReferralCredits(db, invoiceId, { allowSent: true })
  } catch {
    return 0
  }
}

/* ───────────────────────── read models ───────────────────────── */

export const REFERRAL_STATUS_LABEL: Record<string, string> = {
  new: 'Talking to them', won: 'Became a client', lost: 'Didn’t go ahead', void: 'Not eligible',
}
export const CREDIT_STATUS_LABEL: Record<string, string> = {
  pending: 'Pending', earned: 'Credit ready', applied: 'Used on an invoice', credit_note: 'Credit note issued', void: '—',
}

/** What a client sees about their own referrals (no contact details). */
export async function clientReferralSummary(db: SupabaseClient, clientId: string) {
  const [{ code, active }, settings, { data: rows }] = await Promise.all([
    ensureReferralCode(db, clientId),
    getGrowthSettings(db),
    db.from('referrals').select('id, referred_name, referred_company, status, credit_amount, credit_used, credit_status, created_at, earned_at')
      .eq('referrer_client_id', clientId).neq('status', 'void').order('created_at', { ascending: false }).limit(100),
  ])
  const list = (rows ?? []).map((r: any) => ({
    id: r.id, name: r.referred_name, company: r.referred_company, status: r.status,
    status_label: REFERRAL_STATUS_LABEL[r.status] ?? r.status,
    credit_amount: r.credit_amount === null ? null : Number(r.credit_amount),
    credit_used: Number(r.credit_used ?? 0), credit_status: r.credit_status,
    credit_label: CREDIT_STATUS_LABEL[r.credit_status] ?? r.credit_status,
    created_at: r.created_at,
  }))
  const earned = round2(list.filter((r) => ['earned', 'applied', 'credit_note'].includes(r.credit_status)).reduce((s, r) => s + (r.credit_amount ?? 0), 0))
  const used = round2(list.reduce((s, r) => s + (r.credit_status === 'credit_note' ? r.credit_amount ?? 0 : r.credit_used), 0))
  return {
    code, active, link: referralLink(code),
    reward: describeReward(settings),
    share_text: `I work with Mesh Media for our marketing and content — they’re great. Tell them I sent you: ${referralLink(code)}`,
    referrals: list,
    totals: { count: list.length, won: list.filter((r) => r.status === 'won').length, earned, used, available: round2(earned - used) },
  }
}
