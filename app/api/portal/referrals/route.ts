import { NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requirePortalClient } from '@/lib/portalAuth'
import { clientReferralSummary } from '@/lib/referrals'

// GET → the signed-in client's own referral link, reward and referrals
// (first names + status + credits only — never anyone's contact details).
export async function GET() {
  const auth = await requirePortalClient()
  if ('res' in auth) return auth.res
  try {
    const summary = await clientReferralSummary(serviceRole(), auth.client.id)
    return NextResponse.json({ ...summary, company: auth.client.company_name }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load your referrals' }, { status: 500 })
  }
}
