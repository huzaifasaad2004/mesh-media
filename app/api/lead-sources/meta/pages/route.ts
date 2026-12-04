import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles, serviceRole } from '@/lib/apiAuth'
import { appUrl, graph, syncMetaSource, type LeadSourceRow } from '@/lib/leadCapture'
import { decrypt, encrypt } from '@/lib/crypto'

export const maxDuration = 120

type Page = { id: string; name: string; access_token: string; picture?: { data?: { url?: string } } }

async function pagesFor(req: NextRequest): Promise<Page[] | null> {
  const cookie = req.cookies.get('mm_meta_user')?.value
  if (!cookie) return null
  const token = decrypt(cookie)
  const out: Page[] = []
  let next: any = await graph('me/accounts', { fields: 'id,name,access_token,picture{url}', limit: '100', access_token: token })
  for (let i = 0; next && i < 10; i++) {
    out.push(...(next.data ?? []))
    next = next.paging?.next ? await fetch(next.paging.next).then((r) => r.json()) : null
  }
  return out
}

/** The pages the person can connect (after "Connect Facebook"). */
export async function GET(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  try {
    const pages = await pagesFor(req)
    if (!pages) return NextResponse.json({ error: 'Connect Facebook again — the sign-in expired.' }, { status: 410 })
    const { data: connected } = await serviceRole().from('lead_sources').select('external_id').eq('provider', 'meta')
    const have = new Set((connected ?? []).map((c) => c.external_id))
    return NextResponse.json(pages.map((p) => ({ id: p.id, name: p.name, picture: p.picture?.data?.url ?? null, connected: have.has(p.id) })))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load pages' }, { status: 400 })
  }
}

/** Connect the chosen pages: store each page token, subscribe the page to
 *  lead notifications, register our webhook with the app, import the last
 *  30 days. Body: { pageIds: string[], assign_to?: string } */
export async function POST(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const ids: string[] = Array.isArray(body.pageIds) ? body.pageIds.map(String) : []
  if (!ids.length) return NextResponse.json({ error: 'Pick at least one page' }, { status: 400 })
  const pages = await pagesFor(req).catch(() => null)
  if (!pages) return NextResponse.json({ error: 'Connect Facebook again — the sign-in expired.' }, { status: 410 })

  const db = serviceRole()
  // App-level webhook (idempotent): Meta calls our GET to verify it.
  const appToken = `${process.env.META_APP_ID}|${process.env.META_APP_SECRET}`
  let webhookError: string | null = null
  await graph(`${process.env.META_APP_ID}/subscriptions`, {
    object: 'page', fields: 'leadgen', callback_url: `${appUrl()}/api/webhooks/meta-leads`,
    verify_token: process.env.META_WEBHOOK_VERIFY_TOKEN ?? '', include_values: 'true', access_token: appToken,
  }, 'POST').catch((e) => { webhookError = e instanceof Error ? e.message : 'Webhook registration failed' })

  const results: { page: string; imported?: number; error?: string }[] = []
  for (const page of pages.filter((p) => ids.includes(p.id))) {
    try {
      await graph(`${page.id}/subscribed_apps`, { subscribed_fields: 'leadgen', access_token: page.access_token }, 'POST')
      const { data: row, error } = await db.from('lead_sources').upsert({
        provider: 'meta', name: page.name, external_id: page.id, access_token_encrypted: encrypt(page.access_token),
        status: 'active', last_error: webhookError, created_by: auth.user.id,
        ...(typeof body.assign_to === 'string' && body.assign_to ? { assign_to: body.assign_to } : {}),
      }, { onConflict: 'provider,external_id' }).select('*').single()
      if (error || !row) throw new Error(error?.message ?? 'Could not save page')
      const sync = await syncMetaSource(db, row as LeadSourceRow, 30).catch((e) => ({ created: 0, error: e instanceof Error ? e.message : 'Import failed' }))
      results.push({ page: page.name, imported: sync.created, ...('error' in sync ? { error: sync.error } : {}) })
    } catch (e) {
      results.push({ page: page.name, error: e instanceof Error ? e.message : 'Failed' })
    }
  }
  const res = NextResponse.json({ results, webhookError, crm: `${appUrl()}/crm` })
  res.cookies.delete('mm_meta_user')
  return res
}
