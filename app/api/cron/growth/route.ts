import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { processReferralConversions, appUrl } from '@/lib/referrals'
import { runQuoteOnboarding } from '@/lib/quoteOnboarding'
import { getGrowthSettings } from '@/lib/growthSettings'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * Daily growth housekeeping (10:15 Dubai / 06:15 UTC):
 *  1. Referrals — a referred lead whose client has paid a first invoice earns
 *     the referrer their credit; earned credits go onto the referrer's DRAFT
 *     invoices (never one already sent).
 *  2. Onboarding safety net — any quote accepted since auto-onboarding was
 *     switched on that has no onboarding yet (e.g. the accept hook timed out)
 *     gets one now. Idempotent: one onboarding per quote, ever.
 * Response: counts only.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const out: Record<string, unknown> = {}
  try {
    out.referrals = await processReferralConversions(db)
  } catch (e) {
    out.referrals_error = e instanceof Error ? e.message : 'failed'
  }
  try {
    const settings = await getGrowthSettings(db)
    let started = 0
    if (settings.onboarding_auto && settings.onboarding_auto_since) {
      const since = settings.onboarding_auto_since
      const { data: quotes } = await db.from('quotations').select('id, decided_at, updated_at')
        .eq('status', 'accepted').or(`decided_at.gte.${since},and(decided_at.is.null,updated_at.gte.${since})`).limit(200)
      const ids = (quotes ?? []).map((q: any) => q.id as string)
      if (ids.length) {
        const { data: existing } = await db.from('quote_onboardings').select('quotation_id').in('quotation_id', ids)
        const have = new Set((existing ?? []).map((r: any) => r.quotation_id))
        for (const id of ids.filter((x) => !have.has(x)).slice(0, 20)) {
          const row = await runQuoteOnboarding(db, id, { trigger: 'cron', baseUrl: appUrl() }).catch(() => null)
          if (row) started++
        }
      }
    }
    out.onboardings_started = started
  } catch (e) {
    out.onboarding_error = e instanceof Error ? e.message : 'failed'
  }
  return NextResponse.json({ ok: true, ...out })
}
