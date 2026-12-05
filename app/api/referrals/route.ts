import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { referralStaff } from '@/lib/referralAccess'
import { getGrowthSettings, describeReward } from '@/lib/growthSettings'
import { CREDIT_STATUS_LABEL, REFERRAL_STATUS_LABEL, ensureReferralCode, processReferralConversions, referralLink } from '@/lib/referrals'
import { logActivity } from '@/lib/activityLog'

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * GET → referral dashboard: every referral with its referrer, lead and
 * credit; totals; top referrers; the reward rule.
 * GET ?client_id= → that client's personal code + link (made on first ask).
 */
export async function GET(req: NextRequest) {
  const gate = await referralStaff()
  if ('res' in gate) return gate.res
  const db = serviceRole()
  const clientId = req.nextUrl.searchParams.get('client_id')
  try {
    if (clientId) {
      const { data: client } = await gate.auth.db.from('clients').select('id').eq('id', clientId).maybeSingle()
      if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 })
      const { code, active } = await ensureReferralCode(db, clientId)
      return NextResponse.json({ code, active, link: referralLink(code) })
    }
    const [settings, { data: rows }] = await Promise.all([
      getGrowthSettings(db),
      db.from('referrals')
        .select('id, code, status, referred_name, referred_company, credit_amount, credit_used, credit_status, earned_at, settled_note, created_at, lead_id, referrer:clients!referrals_referrer_client_id_fkey(id, company_name), converted:clients!referrals_converted_client_id_fkey(id, company_name), lead:leads(id, status, contact_name, company_name)')
        .order('created_at', { ascending: false }).limit(500),
    ])
    const one = (v: any) => (Array.isArray(v) ? v[0] : v) ?? null
    const list = (rows ?? []).map((r: any) => ({
      id: r.id, code: r.code, status: r.status, status_label: REFERRAL_STATUS_LABEL[r.status] ?? r.status,
      referred_name: one(r.lead)?.contact_name ?? r.referred_name, referred_company: r.referred_company ?? one(r.lead)?.company_name ?? null,
      referrer: one(r.referrer), converted: one(r.converted), lead_id: r.lead_id, lead_status: one(r.lead)?.status ?? null,
      credit_amount: gate.finance && r.credit_amount !== null ? Number(r.credit_amount) : null,
      credit_used: gate.finance ? Number(r.credit_used ?? 0) : null,
      credit_status: r.credit_status, credit_label: CREDIT_STATUS_LABEL[r.credit_status] ?? r.credit_status,
      earned_at: r.earned_at, settled_note: r.settled_note, created_at: r.created_at,
    }))
    const real = list.filter((r) => r.status !== 'void')
    const byReferrer = new Map<string, { id: string; name: string; count: number; won: number }>()
    for (const r of real) {
      if (!r.referrer) continue
      const cur = byReferrer.get(r.referrer.id) ?? { id: r.referrer.id, name: r.referrer.company_name, count: 0, won: 0 }
      cur.count++
      if (r.status === 'won') cur.won++
      byReferrer.set(r.referrer.id, cur)
    }
    const sum = (f: (r: (typeof list)[number]) => number) => round2(real.reduce((s, r) => s + f(r), 0))
    return NextResponse.json({
      reward: describeReward(settings),
      settings: gate.finance ? { referral_reward_type: settings.referral_reward_type, referral_reward_value: settings.referral_reward_value, referral_reward_cap: settings.referral_reward_cap } : null,
      can: { finance: gate.finance, write: gate.write },
      totals: {
        referrals: real.length,
        open: real.filter((r) => r.status === 'new').length,
        won: real.filter((r) => r.status === 'won').length,
        credits_earned: gate.finance ? sum((r) => (['earned', 'applied', 'credit_note'].includes(r.credit_status) ? r.credit_amount ?? 0 : 0)) : null,
        credits_outstanding: gate.finance ? sum((r) => (r.credit_status === 'earned' ? (r.credit_amount ?? 0) - (r.credit_used ?? 0) : 0)) : null,
      },
      top_referrers: Array.from(byReferrer.values()).sort((a, b) => b.won - a.won || b.count - a.count).slice(0, 5),
      referrals: list,
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load referrals' }, { status: 500 })
  }
}

/** POST { action: 'check' } → look for referred leads that just paid (finance.write). */
export async function POST(req: NextRequest) {
  const gate = await referralStaff()
  if ('res' in gate) return gate.res
  if (!gate.write) return NextResponse.json({ error: 'Needs finance write access' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  if (body.action !== 'check') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const result = await processReferralConversions(serviceRole(gate.auth.user.id))
  await logActivity(gate.auth.user, 'run', 'referrals', null, `${result.earned} earned · AED ${result.applied} applied`)
  return NextResponse.json(result)
}
