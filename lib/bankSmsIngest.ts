import type { SupabaseClient } from '@supabase/supabase-js'
import { guessCategory, parseBankSms, smsHash } from '@/lib/bankSms'
import { extractExpenseFromText } from '@/lib/expenseExtraction'
import { sendBrowserPush } from '@/lib/push'

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))])

export type IngestResult = { status: number; body: Record<string, unknown> }
const out = (body: Record<string, unknown>, status = 200): IngestResult => ({ status, body })

/** One bank text → a pending item + a phone notification. Shared by the
 *  Shortcuts link (key auth) and the in-app paste (session auth). */
export async function ingestBankText(db: SupabaseClient, userId: string, rawText: string): Promise<IngestResult> {
  const text = rawText.trim().slice(0, 1500)
  if (!text) return out({ error: 'No message text' }, 400)

  const parsed = parseBankSms(text)
  if (parsed.kind === 'ignored') return out({ ok: true, ignored: parsed.reason })
  const { txn } = parsed

  const text_hash = smsHash(text)
  const { data: existing } = await db.from('bank_sms_items').select('id').eq('user_id', userId).eq('text_hash', text_hash).maybeSingle()
  if (existing) return out({ ok: true, duplicate: true, id: existing.id })

  // Free guess from the shop name; when that says "other", ask the receipt
  // reader — sending only "card purchase of X at SHOP", never the bank text.
  let category: string = guessCategory(txn.merchant)
  let description = txn.merchant ?? 'Card purchase'
  if (txn.merchant && process.env.GEMINI_API_KEY) {
    const ai = await withTimeout(
      extractExpenseFromText(`Card purchase of ${txn.currency} ${txn.amount} at ${txn.merchant}`).catch(() => null), 6000)
    if (ai && ai.confidence === 'high') {
      if (category === 'other' && ai.category) category = ai.category
      if (ai.description) description = ai.description
    }
  }

  const { data: item, error } = await db.from('bank_sms_items').insert({
    user_id: userId, raw_text: text, text_hash, amount: txn.amount, currency: txn.currency,
    merchant: txn.merchant, card_last4: txn.card_last4, occurred_on: txn.occurred_on, description, category,
  }).select('id').single()
  if (error) {
    if (error.code === '23505') return out({ ok: true, duplicate: true })
    return out({ error: error.message }, 400)
  }

  const amount = `${txn.currency} ${txn.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  await sendBrowserPush([userId], {
    title: `💳 ${amount}${txn.merchant ? ` · ${txn.merchant}` : ''}`,
    body: `Company expense?${txn.card_last4 ? ` Card ••${txn.card_last4}.` : ''} Add it, or mark it as not company.`,
    href: `/finance/expenses?bank=${item.id}`,
    tag: 'bank-sms',
    categoryId: 'bank',
    data: { bankItemId: item.id },
  }).catch(() => {})

  return out({ ok: true, id: item.id })
}
