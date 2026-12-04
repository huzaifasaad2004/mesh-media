import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { decrypt, encrypt } from '@/lib/crypto'
import { listMetaAdAccounts, syncAdAccount, tokenExpiry, INITIAL_DAYS, type AdAccountRow } from '@/lib/adsHub'

export const runtime = 'nodejs'
export const maxDuration = 300

const signInExpired = () => NextResponse.json({ error: 'Connect again — the Facebook sign-in expired.' }, { status: 410 })

/** After "Connect ad account": the ad accounts this Facebook login can read. */
export async function GET(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const cookie = req.cookies.get('mm_meta_user')?.value
  if (!cookie) return signInExpired()
  try {
    const list = await listMetaAdAccounts(decrypt(cookie))
    const { data: connected } = await serviceRole().from('ad_accounts').select('external_id').eq('provider', 'meta')
    const have = new Set((connected ?? []).map((c) => c.external_id))
    return NextResponse.json(list.map((a) => ({
      id: a.id, name: a.name, currency: a.currency, business: a.business?.name ?? null,
      // 1 = active; anything else (disabled, unsettled, closed…) still shows, flagged.
      active: a.account_status === undefined || a.account_status === 1,
      connected: have.has(a.id),
    })))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load ad accounts' }, { status: 400 })
  }
}

/** Connect the chosen ad accounts and pull the last 90 days.
 *  Body: { accountIds: string[] }  ('act_…' ids from GET) */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const ids: string[] = Array.isArray(body.accountIds) ? body.accountIds.map(String) : []
  if (!ids.length) return NextResponse.json({ error: 'Pick at least one ad account' }, { status: 400 })
  const cookie = req.cookies.get('mm_meta_user')?.value
  if (!cookie) return signInExpired()

  const token = decrypt(cookie)
  let list
  try { list = await listMetaAdAccounts(token) } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load ad accounts' }, { status: 400 })
  }
  const expires = await tokenExpiry(token)
  const db = serviceRole()
  const results: { account: string; rows?: number; ads?: number; error?: string }[] = []
  for (const a of list.filter((x) => ids.includes(x.id))) {
    try {
      const { data: row, error } = await db.from('ad_accounts').upsert({
        provider: 'meta', external_id: a.id, name: a.name, currency: a.currency || 'AED',
        timezone_name: a.timezone_name ?? null, business_name: a.business?.name ?? null,
        access_token_encrypted: encrypt(token), token_expires_at: expires,
        status: 'active', last_error: null, created_by: auth.user.id, updated_at: new Date().toISOString(),
      }, { onConflict: 'provider,external_id' }).select('*').single()
      if (error || !row) throw new Error(error?.message ?? 'Could not save the ad account')
      const sync = await syncAdAccount(db, row as AdAccountRow, INITIAL_DAYS, auth.user.id)
      results.push({ account: a.name, rows: sync.rows, ads: sync.ads })
    } catch (e) {
      results.push({ account: a.name, error: e instanceof Error ? e.message : 'Failed' })
    }
  }
  const res = NextResponse.json({ results })
  res.cookies.delete('mm_meta_user')
  return res
}
