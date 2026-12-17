import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { isAdmin, isStaff, type Role } from '@/lib/roles'
import { hasPermission } from '@/lib/permissions'
import { guessCategory, parseBankSms, smsHash, userForBankKey } from '@/lib/bankSms'
import { extractExpenseFromText } from '@/lib/expenseExtraction'
import { sendBrowserPush } from '@/lib/push'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** Shortcuts can send the text as JSON, a form or plain text — take any. */
async function readText(req: NextRequest): Promise<string> {
  const type = req.headers.get('content-type') ?? ''
  try {
    if (type.includes('application/json')) {
      const b = await req.json()
      return String(b?.text ?? b?.message ?? b?.content ?? b?.body ?? '')
    }
    if (type.includes('form')) {
      const f = await req.formData()
      return String(f.get('text') ?? f.get('message') ?? f.get('content') ?? '')
    }
    return await req.text()
  } catch {
    return ''
  }
}

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))])

/**
 * POST /api/bank-sms/ingest — the iPhone's Shortcuts automation hands in a bank
 * text. No staff session: the personal key (header `Authorization: Bearer …`,
 * `x-mesh-key`, or `?key=`) is checked against its stored hash, and the person
 * must still be allowed to add expenses. Only card purchases / debits are kept
 * (codes, credits and declines are dropped unread-and-unsaved); each one
 * becomes a pending item plus a phone notification with buttons.
 * Middleware lists this path as public for exactly this reason.
 */
export async function POST(req: NextRequest) {
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  const key = bearer || req.headers.get('x-mesh-key') || req.nextUrl.searchParams.get('key')
  const db = serviceRole()
  const userId = await userForBankKey(db, key)
  if (!userId) return json({ error: 'This bank-texts key isn’t active — make a new one in the Mesh Media app' }, 401)

  const { data: profile } = await db.from('profiles').select('role, archived_at').eq('id', userId).maybeSingle()
  const role = (profile?.role ?? 'client') as Role
  const allowed = !profile?.archived_at && (isAdmin(role) || (isStaff(role) && await hasPermission(db, userId, role, 'finance.write')))
  if (!allowed) return json({ error: 'Not allowed to add expenses' }, 403)

  const text = (await readText(req)).trim().slice(0, 1500)
  if (!text) return json({ error: 'No message text' }, 400)

  const parsed = parseBankSms(text)
  if (parsed.kind === 'ignored') return json({ ok: true, ignored: parsed.reason })
  const { txn } = parsed

  const text_hash = smsHash(text)
  const { data: existing } = await db.from('bank_sms_items').select('id').eq('user_id', userId).eq('text_hash', text_hash).maybeSingle()
  if (existing) return json({ ok: true, duplicate: true, id: existing.id })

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
    if (error.code === '23505') return json({ ok: true, duplicate: true })
    return json({ error: error.message }, 400)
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

  return json({ ok: true, id: item.id })
}
