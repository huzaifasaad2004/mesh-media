import { createHash, randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { dubaiToday } from '@/lib/taskDates'

/**
 * Bank texts → company expenses.
 *
 * The owner's iPhone runs a Shortcuts automation ("When I get a message
 * containing AED → Get contents of URL") that posts each bank text to
 * /api/bank-sms/ingest with a personal key. We keep ONLY card purchases /
 * debits: one-time codes, credits, declines and anything else are dropped
 * without being stored. Each purchase becomes a "pending" item and a phone
 * notification with Add as expense / Not company buttons.
 *
 * The key is write-only (it can hand texts in, never read anything back),
 * stored as a sha256 hash, and can be replaced at any time from the app.
 */

export const newBankKey = () => `mbk_${randomBytes(24).toString('base64url')}`
export const hashBankKey = (key: string) => createHash('sha256').update(key.trim()).digest('hex')

export type BankTxn = {
  amount: number
  currency: string
  merchant: string | null
  card_last4: string | null
  occurred_on: string
}

export type ParseResult =
  | { kind: 'purchase'; txn: BankTxn }
  | { kind: 'ignored'; reason: 'otp' | 'credit' | 'declined' | 'not_a_purchase' | 'no_amount' }

const OTP = /\b(otp|one[\s-]?time|passcode|pass code|verification|security code|activation code|auth(?:entication|orisation|orization)? code|do not share|don'?t share)\b/i
const CREDIT = /\b(credited|has been credited|received|deposit(?:ed)?|refund(?:ed)?|reversal|reversed|salary|cash ?back|incoming|transfer(?:red)? to your)\b/i
const DECLINED = /\b(declined|unsuccessful|not successful|failed|insufficient|rejected|blocked)\b/i
const DEBIT = /\b(purchase[sd]?|spent|spend|used|using|debited|debit|transaction|txn|payment|paid|withdrawn|withdrawal|charged|pos|e-?com|online)\b/i

const CUR = '(AED|USD|EUR|GBP|SAR|PKR|INR|QAR|OMR|KWD|BHD|Dhs?\\.?|DH|US\\$|\\$|€|£)'
const AMOUNT_BEFORE = new RegExp(`${CUR}\\s?([0-9][0-9,]*(?:\\.[0-9]{1,3})?)`, 'gi')
const AMOUNT_AFTER = new RegExp(`\\b([0-9][0-9,]*(?:\\.[0-9]{1,3})?)\\s?${CUR}(?![a-z])`, 'gi')
/** Amounts right after these words are balances / limits, not the purchase. */
const BALANCE_WORDS = /(avl|avail|available|bal(?:ance)?|limit|outstanding|due|min(?:imum)?|total amount due)[^0-9]{0,25}$/i

function normCurrency(raw: string) {
  const c = raw.toUpperCase().replace(/\./g, '')
  if (c === 'DH' || c === 'DHS') return 'AED'
  if (c === '$' || c === 'US$') return 'USD'
  if (c === '€') return 'EUR'
  if (c === '£') return 'GBP'
  return c
}

function findAmount(text: string): { amount: number; currency: string } | null {
  const hits: { index: number; amount: number; currency: string }[] = []
  for (const m of Array.from(text.matchAll(AMOUNT_BEFORE))) hits.push({ index: m.index ?? 0, currency: normCurrency(m[1]), amount: Number(m[2].replace(/,/g, '')) })
  for (const m of Array.from(text.matchAll(AMOUNT_AFTER))) hits.push({ index: m.index ?? 0, currency: normCurrency(m[2]), amount: Number(m[1].replace(/,/g, '')) })
  hits.sort((a, b) => a.index - b.index)
  const spend = hits.find((h) => h.amount > 0 && Number.isFinite(h.amount) && !BALANCE_WORDS.test(text.slice(Math.max(0, h.index - 40), h.index)))
  return spend ? { amount: Math.round(spend.amount * 100) / 100, currency: spend.currency } : null
}

const tidy = (s: string) => {
  const t = s.replace(/\s+/g, ' ').replace(/[\s,.;:-]+$/, '').trim()
  // "CARREFOUR HYPERMARKET" → "Carrefour Hypermarket"; leave mixed case alone.
  return t === t.toUpperCase() ? t.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()) : t
}

function findMerchant(text: string): string | null {
  const patterns = [
    /\bmerchant(?: name)?\s*[:\-]\s*([^\n,;]{2,60})/i,
    /\bat\s+([A-Za-z0-9*'&][^\n;]{1,70}?)(?=\s+(?:on|dated|for|via|using|with|through|in|ref|avl|available|card|is)\b|[,.;\n]|$)/i,
    /\b(?:to|towards)\s+([A-Za-z0-9*'&][^\n;]{1,60}?)(?=\s+(?:on|dated|for|via|using|with|from|ref|avl|available)\b|[,.;\n]|$)/i,
  ]
  for (const p of patterns) {
    const m = text.match(p)
    if (m?.[1]) {
      const name = tidy(m[1])
      if (name && !/^(your|the|a|an)\b/i.test(name) && !/^\d+$/.test(name) && name.length >= 2) return name
    }
  }
  return null
}

function findCard(text: string) {
  const m = text.match(/(?:ending(?: with| in)?|end(?:ing)?\s*no\.?|x{2,}|\*{2,}|card(?: no\.?| number)?)\s*[:#-]?\s*(\d{4})\b/i)
  return m?.[1] ?? null
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const iso = (y: number, m: number, d: number) => {
  if (y < 100) y += 2000
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

function findDate(text: string, today: string): string {
  let out: string | null = null
  const ymd = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/)
  const dmy = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/)
  const dMonY = text.match(/\b(\d{1,2})[-\s]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-\s,]*(\d{2,4})?\b/i)
  if (ymd) out = iso(+ymd[1], +ymd[2], +ymd[3])
  else if (dmy) out = iso(+dmy[3], +dmy[2], +dmy[1]) // UAE banks write day first
  else if (dMonY) out = iso(dMonY[3] ? +dMonY[3] : +today.slice(0, 4), MONTHS[dMonY[2].toLowerCase().slice(0, 3)], +dMonY[1])
  // Ignore anything in the future or more than 60 days back (a misread).
  if (!out || out > today) return today
  const age = (Date.parse(today) - Date.parse(out)) / 86_400_000
  return age > 60 ? today : out
}

export function parseBankSms(raw: string, today = dubaiToday()): ParseResult {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (OTP.test(text)) return { kind: 'ignored', reason: 'otp' }
  if (DECLINED.test(text)) return { kind: 'ignored', reason: 'declined' }
  const debit = DEBIT.test(text)
  if (CREDIT.test(text) && !/\b(debited|purchase|spent)\b/i.test(text)) return { kind: 'ignored', reason: 'credit' }
  if (!debit) return { kind: 'ignored', reason: 'not_a_purchase' }
  const amt = findAmount(text)
  if (!amt) return { kind: 'ignored', reason: 'no_amount' }
  return {
    kind: 'purchase',
    txn: { ...amt, merchant: findMerchant(text), card_last4: findCard(text), occurred_on: findDate(text, today) },
  }
}

/** Same text twice (an automation that fires twice, a resend) is one item. */
export const smsHash = (text: string) => createHash('sha256').update(text.replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex')

/** Whose key is this? Null when unknown / replaced. Marks it as used. */
export async function userForBankKey(db: SupabaseClient, key: string | null | undefined) {
  if (!key || key.length < 20) return null
  const { data } = await db.from('bank_sms_keys').select('user_id').eq('key_hash', hashBankKey(key)).maybeSingle()
  if (!data) return null
  await db.from('bank_sms_keys').update({ last_used_at: new Date().toISOString() }).eq('user_id', data.user_id)
  return data.user_id as string
}

export const BANK_CATEGORIES = ['software', 'ads', 'freelancer', 'office', 'travel', 'other'] as const

/** Free first guess from the shop name; the AI reader may refine it. */
export function guessCategory(merchant: string | null): (typeof BANK_CATEGORIES)[number] {
  const m = (merchant ?? '').toLowerCase()
  if (/(facebk|facebook|meta|google ?ads|tiktok|snap|linkedin|twitter|x corp|ads)/.test(m)) return 'ads'
  if (/(adobe|canva|figma|notion|openai|chatgpt|anthropic|claude|apple\.com|icloud|google|microsoft|zoom|slack|dropbox|vercel|github|supabase|godaddy|namecheap|shopify|capcut|envato|higgsfield|midjourney|gamma|elevenlabs|spotify)/.test(m)) return 'software'
  if (/(emirates|etihad|flydubai|air ?arabia|airline|hotel|booking\.com|airbnb|uber|careem|taxi|rta|salik|adnoc|enoc|eppco|petrol|parking|darb|mawaqif)/.test(m)) return 'travel'
  if (/(fiverr|upwork|freelanc)/.test(m)) return 'freelancer'
  if (/(carrefour|lulu|spinneys|waitrose|choithrams|ikea|ace|amazon|noon|sharaf|virgin megastore|jumbo|office|stationer|du |etisalat|e&|dewa|addc|taqa)/.test(m)) return 'office'
  return 'other'
}
