import * as crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/crypto'
import { notifyUsers, staffIds } from '@/lib/notify'
import { startLeadRing } from '@/lib/leadSpeed'

/**
 * Lead capture — Facebook / Instagram Lead Ads (Meta) and Google Ads lead
 * forms land in the CRM pipeline as soon as someone submits a form.
 *
 *  Meta:   Settings → Lead sources → "Connect Facebook" (OAuth) stores each
 *          page's token; Meta then calls /api/webhooks/meta-leads for every
 *          new lead. A daily sync (and "Import now") catches anything missed.
 *  Google: each Google source has its own key; paste the webhook URL + key
 *          into the lead form in Google Ads. Google calls
 *          /api/webhooks/google-leads.
 */

export const META_VERSION = process.env.META_GRAPH_VERSION ?? 'v23.0'
export const metaConfigured = () => !!(process.env.META_APP_ID && process.env.META_APP_SECRET)
export const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae').replace(/\/$/, '')

export type LeadSourceRow = {
  id: string; provider: 'meta' | 'google'; name: string; external_id: string | null
  access_token_encrypted: string | null; webhook_key: string | null; assign_to: string | null; status: string
}

type Answer = { question: string; answer: string }
type Inbound = {
  provider: 'meta' | 'google'
  externalId: string
  sourceRow: LeadSourceRow
  source: 'facebook' | 'instagram' | 'google_ads'
  contactName?: string | null
  email?: string | null
  phone?: string | null
  company?: string | null
  answers: Answer[]
  details: Record<string, unknown>
  createdAt?: string | null
  isTest?: boolean
}

const LABEL: Record<Inbound['source'], string> = { facebook: 'Facebook', instagram: 'Instagram', google_ads: 'Google Ads' }
const tidy = (s: string) => s.replace(/[_?]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase())

/** Creates the CRM lead (once — repeats are ignored) and alerts the team. */
export async function createInboundLead(db: SupabaseClient, lead: Inbound): Promise<{ id: string; created: boolean } | null> {
  const { data: existing } = await db.from('leads').select('id')
    .eq('external_source', lead.provider).eq('external_id', lead.externalId).maybeSingle()
  if (existing) return { id: existing.id, created: false }

  const { data: first } = await db.from('pipeline_stages').select('id').order('position').limit(1).maybeSingle()
  const name = lead.contactName?.trim() || null
  const company = lead.company?.trim() || name || lead.email || lead.phone || `${LABEL[lead.source]} lead`
  const campaign = typeof lead.details.campaign_name === 'string' ? lead.details.campaign_name : null
  const form = typeof lead.details.form_name === 'string' ? lead.details.form_name : null
  const notes = [
    `${lead.isTest ? 'TEST lead' : 'Lead'} from ${LABEL[lead.source]}${form ? ` · form “${form}”` : ''}${campaign ? ` · campaign “${campaign}”` : ''}`,
    ...lead.answers.map((a) => `${a.question}: ${a.answer}`),
  ].join('\n')

  const { data: row, error } = await db.from('leads').insert({
    company_name: lead.isTest ? `[Test] ${company}` : company,
    contact_name: name, email: lead.email || null, phone: lead.phone || null,
    source: lead.source, stage_id: first?.id ?? null, status: 'open',
    assigned_to: lead.sourceRow.assign_to, notes,
    lead_source_id: lead.sourceRow.id, external_source: lead.provider, external_id: lead.externalId,
    ad_details: { ...lead.details, answers: lead.answers, platform_label: LABEL[lead.source], submitted_at: lead.createdAt ?? null },
  }).select('id').single()
  if (error) {
    // Two deliveries of the same lead at once — the unique index wins.
    if ((error as any).code === '23505') return null
    throw new Error(error.message)
  }

  await Promise.all([
    db.from('lead_activities').insert({ lead_id: row.id, type: 'note', note: notes.split('\n')[0] }),
    db.from('lead_sources').update({ last_lead_at: new Date().toISOString(), status: 'active', last_error: null }).eq('id', lead.sourceRow.id),
  ])

  // Speed-to-lead: ring the owner now (urgent push with Call / WhatsApp /
  // Snooze), re-ping every 5 min, escalate at 15 min — lib/leadSpeed.ts.
  await startLeadRing(db, row.id).catch(async () => {
    // Before the sales-speed migration (no ring columns) — plain alert as before.
    const recipients = lead.sourceRow.assign_to ? [lead.sourceRow.assign_to] : await staffIds(db, ['owner', 'admin', 'manager'])
    await notifyUsers(db, {
      userIds: recipients,
      title: `New ${LABEL[lead.source]} lead: ${name || company}`,
      body: [lead.phone, lead.email, campaign].filter(Boolean).join(' · ') || null,
      href: '/crm', category: 'task_assignment', email: false,
    }).catch(() => {})
  })
  return { id: row.id, created: true }
}

/* ───────────────────────── Meta (Facebook / Instagram) ───────────────────────── */

export async function graph<T = any>(path: string, params: Record<string, string> = {}, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const url = new URL(`https://graph.facebook.com/${META_VERSION}/${path.replace(/^\//, '')}`)
  const body = new URLSearchParams(params)
  if (method === 'GET') body.forEach((v, k) => url.searchParams.set(k, v))
  const res = await fetch(url, method === 'POST' ? { method, body } : undefined)
  const json: any = await res.json().catch(() => ({}))
  if (!res.ok || json.error) throw new Error(json.error?.message ?? `Meta request failed (${res.status})`)
  return json as T
}

/** Meta signs each webhook with the app secret (X-Hub-Signature-256). */
export function validMetaSignature(raw: string, header: string | null) {
  const secret = process.env.META_APP_SECRET
  if (!secret || !header?.startsWith('sha256=')) return false
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex')
  const given = header.slice(7)
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}

const LEAD_FIELDS_FULL = 'id,created_time,field_data,ad_id,ad_name,adset_name,campaign_name,form_id,platform,is_organic'
const LEAD_FIELDS_BASIC = 'id,created_time,field_data,ad_id,form_id,platform,is_organic'

const formNames = new Map<string, string>()
async function formName(formId: string | undefined, token: string) {
  if (!formId) return null
  if (formNames.has(formId)) return formNames.get(formId)!
  const f = await graph<{ name?: string }>(formId, { fields: 'name', access_token: token }).catch(() => ({ name: undefined }))
  if (f.name) formNames.set(formId, f.name)
  return f.name ?? null
}

/** Turns one Meta lead (from the webhook or a sync) into a CRM lead. */
export async function importMetaLead(db: SupabaseClient, sourceRow: LeadSourceRow, lead: any) {
  const token = decrypt(sourceRow.access_token_encrypted!)
  const fields: Record<string, string> = {}
  const answers: Answer[] = []
  for (const f of lead.field_data ?? []) {
    const value = (f.values ?? []).join(', ').trim()
    if (!value) continue
    const key = String(f.name ?? '').toLowerCase()
    fields[key] = value
    if (!['full_name', 'first_name', 'last_name', 'email', 'phone_number', 'company_name'].includes(key)) {
      answers.push({ question: tidy(String(f.name)), answer: value })
    }
  }
  const contact = fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(' ') || null
  return createInboundLead(db, {
    provider: 'meta', externalId: String(lead.id), sourceRow,
    source: lead.platform === 'ig' ? 'instagram' : 'facebook',
    contactName: contact, email: fields.email ?? fields.work_email, phone: fields.phone_number ?? fields.work_phone_number,
    company: fields.company_name, answers, createdAt: lead.created_time ?? null,
    details: {
      page: sourceRow.name, form_id: lead.form_id ?? null, form_name: await formName(lead.form_id, token),
      campaign_name: lead.campaign_name ?? null, adset_name: lead.adset_name ?? null, ad_name: lead.ad_name ?? null,
      ad_id: lead.ad_id ?? null, organic: !!lead.is_organic,
    },
  })
}

/** Reads one lead by id (webhook). Falls back to fewer fields if the token
 *  can't see ad/campaign names (needs ads_read on the ad account). */
export async function fetchMetaLead(leadgenId: string, token: string) {
  try {
    return await graph(leadgenId, { fields: LEAD_FIELDS_FULL, access_token: token })
  } catch {
    return graph(leadgenId, { fields: LEAD_FIELDS_BASIC, access_token: token })
  }
}

/** Pulls every lead from the page's forms since `sinceDays` ago — the safety
 *  net for missed webhooks and the first import after connecting. */
export async function syncMetaSource(db: SupabaseClient, sourceRow: LeadSourceRow, sinceDays = 30) {
  const token = decrypt(sourceRow.access_token_encrypted!)
  const since = Math.floor(Date.now() / 1000) - sinceDays * 86400
  let created = 0, seen = 0
  try {
    const forms = await graph<{ data: { id: string; name: string }[] }>(`${sourceRow.external_id}/leadgen_forms`, { fields: 'id,name', limit: '100', access_token: token })
    for (const form of forms.data ?? []) {
      formNames.set(form.id, form.name)
      const firstPage = (fields: string) => graph(`${form.id}/leads`, {
        fields, limit: '100', access_token: token,
        filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]),
      })
      let next: string | null = null
      let page = 0
      do {
        const res: any = next
          ? await fetch(next).then((r) => r.json())
          // Without ads_read the ad/campaign names are refused — retry without them.
          : await firstPage(LEAD_FIELDS_FULL).catch(() => firstPage(LEAD_FIELDS_BASIC))
        if (res.error) throw new Error(res.error.message)
        for (const lead of res.data ?? []) {
          seen++
          const r = await importMetaLead(db, sourceRow, { ...lead, form_id: lead.form_id ?? form.id })
          if (r?.created) created++
        }
        next = res.paging?.next ?? null
        page++
      } while (next && page < 20)
    }
    await db.from('lead_sources').update({ last_synced_at: new Date().toISOString(), status: 'active', last_error: null }).eq('id', sourceRow.id)
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Sync failed'
    await db.from('lead_sources').update({ last_synced_at: new Date().toISOString(), status: 'error', last_error: message }).eq('id', sourceRow.id)
    throw e
  }
  return { created, seen }
}

/* ───────────────────────── Google Ads lead forms ───────────────────────── */

/** Google's lead form webhook body → CRM lead. */
export async function importGoogleLead(db: SupabaseClient, sourceRow: LeadSourceRow, body: any) {
  const cols: Record<string, string> = {}
  const answers: Answer[] = []
  for (const c of body.user_column_data ?? []) {
    const value = String(c.string_value ?? '').trim()
    if (!value) continue
    const id = String(c.column_id ?? '').toUpperCase()
    cols[id] = value
    if (!['FULL_NAME', 'FIRST_NAME', 'LAST_NAME', 'EMAIL', 'WORK_EMAIL', 'PHONE_NUMBER', 'WORK_PHONE', 'COMPANY_NAME'].includes(id)) {
      answers.push({ question: c.column_name || tidy(id.toLowerCase()), answer: value })
    }
  }
  const contact = cols.FULL_NAME || [cols.FIRST_NAME, cols.LAST_NAME].filter(Boolean).join(' ') || null
  return createInboundLead(db, {
    provider: 'google', externalId: String(body.lead_id ?? crypto.randomUUID()), sourceRow, source: 'google_ads',
    contactName: contact, email: cols.EMAIL ?? cols.WORK_EMAIL, phone: cols.PHONE_NUMBER ?? cols.WORK_PHONE,
    company: cols.COMPANY_NAME, answers, isTest: !!body.is_test,
    details: {
      campaign_id: body.campaign_id ?? null, adgroup_id: body.adgroup_id ?? null, creative_id: body.creative_id ?? null,
      form_id: body.form_id ?? null, gclid: body.gcl_id ?? null, account: sourceRow.name,
    },
  })
}
