import * as crypto from 'crypto'
import { NextResponse } from 'next/server'
import { MANAGERS, requireRoles } from '@/lib/apiAuth'
import { appUrl, META_VERSION, metaConfigured } from '@/lib/leadCapture'

/** "Connect ad account" → Meta's login screen. Same Meta app and callback as
 *  CRM lead capture (so no extra redirect URL to register with Meta); the
 *  `mm_meta_intent=ads` cookie sends the person back to /ads to pick accounts.
 *  Read-only: ads_read (numbers + creatives) and business_management (to list
 *  ad accounts owned by the Business). */
const SCOPES = ['ads_read', 'business_management']

export async function GET() {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  if (!metaConfigured()) return NextResponse.redirect(`${appUrl()}/ads?adsConnect=not-configured`)
  const state = crypto.randomBytes(16).toString('hex')
  const url = new URL(`https://www.facebook.com/${META_VERSION}/dialog/oauth`)
  url.searchParams.set('client_id', process.env.META_APP_ID!)
  url.searchParams.set('redirect_uri', `${appUrl()}/api/lead-sources/meta/callback`)
  url.searchParams.set('state', state)
  url.searchParams.set('scope', SCOPES.join(','))
  url.searchParams.set('response_type', 'code')
  const res = NextResponse.redirect(url.toString())
  const cookie = { httpOnly: true, secure: true, sameSite: 'lax' as const, maxAge: 600, path: '/' }
  res.cookies.set('mm_meta_state', state, cookie)
  res.cookies.set('mm_meta_intent', 'ads', cookie)
  return res
}
