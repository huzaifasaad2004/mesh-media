import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { cleanReferralForm, createReferralLead, CODE_RE } from '@/lib/referrals'

/**
 * PUBLIC (no session — listed in middleware public paths): the form on
 * m3m.ae/r/<code>. Creates a CRM lead tagged with the referring client.
 * Guards: honeypot field, per-IP and per-code rate limits, strict validation,
 * and it never reveals whether the person is already a client.
 */
export async function POST(req: NextRequest, { params }: { params: { code: string } }) {
  const code = String(params.code ?? '').toUpperCase()
  if (!CODE_RE.test(code)) return NextResponse.json({ error: 'This referral link isn’t valid.' }, { status: 404 })
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Please fill in the form.' }, { status: 400 })
  // Bots fill every field; people never see this one.
  if (typeof body.website === 'string' && body.website.trim()) return NextResponse.json({ success: true })

  const cleaned = cleanReferralForm(body)
  if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 })

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('x-real-ip') || null
  // Service role only after validation + rate limiting (inside createReferralLead).
  const result = await createReferralLead(serviceRole(), code, cleaned.value, ip)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ success: true })
}
