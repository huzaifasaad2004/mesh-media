import { NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { hashBankKey, newBankKey } from '@/lib/bankSms'

/** POST /api/bank-sms/key — make (or replace) my personal bank-texts key.
 *  The key is shown once; only its hash is stored. Replacing it turns the old
 *  one off at once. DELETE turns bank texts off. */
export async function POST() {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const key = newBankKey()
  const { error } = await serviceRole().from('bank_sms_keys').upsert({
    user_id: auth.user.id, key_hash: hashBankKey(key), created_at: new Date().toISOString(), last_used_at: null,
  })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae').replace(/\/$/, '')
  return NextResponse.json({ key, url: `${base}/api/bank-sms/ingest?key=${key}` }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function DELETE() {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  await serviceRole().from('bank_sms_keys').delete().eq('user_id', auth.user.id)
  return NextResponse.json({ success: true })
}
