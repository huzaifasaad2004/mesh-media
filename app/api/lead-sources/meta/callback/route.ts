import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireRoles } from '@/lib/apiAuth'
import { appUrl, graph } from '@/lib/leadCapture'
import { encrypt } from '@/lib/crypto'

/** Meta sends the person back here. We swap the code for a long-lived token
 *  and keep it (encrypted, 15 minutes) in a cookie while they choose which
 *  pages to connect — nothing is saved until they pick. */
export async function GET(req: NextRequest) {
  const auth = await requireRoles(MANAGERS)
  if ('res' in auth) return auth.res
  const p = req.nextUrl.searchParams
  // Also used by the Ads hub's "Connect ad account" (/api/ads/connect), which
  // sets mm_meta_intent=ads so the person lands back on /ads to pick accounts.
  const ads = req.cookies.get('mm_meta_intent')?.value === 'ads'
  const back = (q: string) => {
    const res = NextResponse.redirect(ads ? `${appUrl()}/ads?adsConnect=${q.replace(/^meta-/, '')}` : `${appUrl()}/crm?leadSources=${q}`)
    res.cookies.delete('mm_meta_state')
    res.cookies.delete('mm_meta_intent')
    return res
  }
  if (p.get('error')) return back('meta-cancelled')
  if (!p.get('code') || p.get('state') !== req.cookies.get('mm_meta_state')?.value) return back('meta-failed')

  try {
    const redirect = `${appUrl()}/api/lead-sources/meta/callback`
    const short = await graph<{ access_token: string }>('oauth/access_token', {
      client_id: process.env.META_APP_ID!, client_secret: process.env.META_APP_SECRET!, redirect_uri: redirect, code: p.get('code')!,
    })
    const long = await graph<{ access_token: string }>('oauth/access_token', {
      grant_type: 'fb_exchange_token', client_id: process.env.META_APP_ID!, client_secret: process.env.META_APP_SECRET!, fb_exchange_token: short.access_token,
    })
    const res = back('meta-pick')
    res.cookies.set('mm_meta_user', encrypt(long.access_token), { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 900, path: '/' })
    return res
  } catch (e) {
    console.error('Meta connect failed', e instanceof Error ? e.message : e)
    return back('meta-failed')
  }
}
