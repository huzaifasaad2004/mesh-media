import { COMPANY } from '@/lib/company'

/**
 * One-tap contact helpers (no paid API — WhatsApp opens through wa.me links).
 * Pure functions, safe on the server and in the browser. The phone app keeps a
 * copy in src/features/crm/salesSpeed.ts — keep the two in step.
 */

/** wa.me wants the full international number, digits only. UAE numbers typed
 *  locally ("050 123 4567", "50 123 4567", "04 123 4567") become 971…;
 *  "+…" / "00…" keep their country code. Null when it can't be a phone number. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null
  let d = String(raw).trim().replace(/[^\d+]/g, '')
  if (!d) return null
  if (d.startsWith('+')) d = d.slice(1)
  else if (d.startsWith('00')) d = d.slice(2)
  else if (/^0[2-9]\d{7,8}$/.test(d)) d = `971${d.slice(1)}`     // 050…, 04…
  else if (/^5\d{8}$/.test(d)) d = `971${d}`                    // 50 123 4567
  d = d.replace(/\D/g, '')
  if (d.startsWith('9710')) d = `971${d.slice(4)}`              // +971 050… typed with the 0
  return d.length >= 8 && d.length <= 15 ? d : null
}

export const telHref = (raw: string) => `tel:+${normalizePhone(raw) ?? raw.replace(/[^\d]/g, '')}`

export type TemplateVars = {
  contact_name?: string | null
  company_name?: string | null
  campaign?: string | null
  ad?: string | null
  my_name?: string | null
}

const hasArabic = (s?: string | null) => !!s && /[؀-ۿ]/.test(s)
/** Arabic template first when the lead wrote their name in Arabic. */
export const preferredLanguage = (v: TemplateVars): 'ar' | 'en' => (hasArabic(v.contact_name) || hasArabic(v.company_name) ? 'ar' : 'en')

/** Fills {first_name} {company} {campaign} {ad} {my_name} {agency}. Empty
 *  values disappear cleanly instead of leaving "{…}" or double spaces. */
export function fillTemplate(body: string, v: TemplateVars) {
  const first = (v.contact_name ?? '').trim().split(/\s+/)[0] ?? ''
  const company = (v.company_name ?? '').trim()
  const values: Record<string, string> = {
    first_name: first,
    name: (v.contact_name ?? '').trim(),
    company: company && company !== (v.contact_name ?? '').trim() ? company : '',
    campaign: (v.campaign ?? '').trim(),
    ad: (v.ad ?? '').trim(),
    my_name: (v.my_name ?? '').trim().split(/\s+/)[0] ?? '',
    agency: 'Mesh Media',
  }
  return body
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k] : m))
    .replace(/[ \t]+([,.!?،])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+\n/g, '\n')
    .trim()
}

export const waLink = (phone: string, text?: string | null) => {
  const digits = normalizePhone(phone)
  if (!digits) return null
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ''}`
}

export type WaTemplate = { id: string; name: string; language: 'en' | 'ar'; body: string; is_default: boolean; position: number }

/** The template a one-tap button uses: the default in the lead's language. */
export function pickTemplate(templates: WaTemplate[], v: TemplateVars) {
  const lang = preferredLanguage(v)
  const sorted = [...templates].sort((a, b) => a.position - b.position)
  return sorted.find((t) => t.language === lang && t.is_default) ?? sorted.find((t) => t.language === lang)
    ?? sorted.find((t) => t.is_default) ?? sorted[0] ?? null
}

/** Built-in greeting if no templates exist yet. */
export const FALLBACK_TEMPLATE: WaTemplate = {
  id: 'fallback', name: 'First reply', language: 'en', is_default: true, position: 0,
  body: `Hi {first_name}, this is {my_name} from {agency} 👋\nThanks for your enquiry. When is a good time for a quick call?`,
}

export const AGENCY_PHONE = COMPANY.whatsapp

/** Lead-quality reasons offered as one-tap chips. */
export const QUALITY_REASONS: Record<'good' | 'bad' | 'spam', string[]> = {
  good: ['Has budget', 'Ready to start', 'Right fit'],
  bad: ['No budget', 'Not interested', 'Wrong number', 'Outside UAE', 'Job seeker', 'Duplicate'],
  spam: ['Fake details', 'Wrong number', 'Duplicate', 'Bot / test'],
}
export const QUALITY_LABEL = { good: 'Good', bad: 'Bad', spam: 'Spam' } as const
export type LeadQuality = keyof typeof QUALITY_LABEL
