import * as crypto from 'crypto'
import { NextResponse } from 'next/server'
import { MANAGERS, requireRoles } from '@/lib/apiAuth'
import { appUrl, META_VERSION, metaConfigured } from '@/lib/leadCapture'

/** "Connect Facebook" → Meta's login screen. Only the permissions needed to
 *  read Lead Ad submissions from the pages you pick (and the ad names). */
const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_manage_ads', 'leads_retrieval', 'ads_read', 'business_management']

export async function GET() {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  if (!metaConfigured()) return NextResponse.redirect(`${appUrl()}/crm?leadSources=meta-not-configured`)
  const state = crypto.randomBytes(16).toString('hex')
  const url = new URL(`https://www.facebook.com/${META_VERSION}/dialog/oauth`)
  url.searchParams.set('client_id', process.env.META_APP_ID!)
  url.searchParams.set('redirect_uri', `${appUrl()}/api/lead-sources/meta/callback`)
  url.searchParams.set('state', state)
  url.searchParams.set('scope', SCOPES.join(','))
  url.searchParams.set('response_type', 'code')
  const res = NextResponse.redirect(url.toString())
  res.cookies.set('mm_meta_state', state, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600, path: '/' })
  return res
}
