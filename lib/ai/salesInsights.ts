import type { SupabaseClient } from '@supabase/supabase-js'
import { PERIODS, resolveRange, rangeToTimestamps } from '@/lib/ai/dates'
import { speedStats } from '@/lib/leadSpeed'

/**
 * Aether read tool `ads_and_sales_insights` — Mesh Media's own ads health and
 * sales speed, in one Aether-friendly summary:
 *  - creative-fatigue warnings (ad_fatigue_alerts, from the daily sync),
 *  - lead quality per campaign (Good / Bad / Spam tags → good-lead rate,
 *    cost per lead vs cost per GOOD lead),
 *  - speed-to-lead (average first-response time per person).
 * Reads ONLY through the caller's RLS client (ctx.db) after the same checks
 * the API does: ads numbers = owner/admin/manager or finance.read; leads =
 * leads.read/write. Each part is skipped (with a note) when not allowed.
 */

type Ctx = { db: SupabaseClient; role: string; perms: Set<string> }

export const salesInsightsDeclaration = {
  name: 'ads_and_sales_insights',
  description: 'Mesh Media\'s OWN Facebook/Instagram ads health + sales speed. Use for "which ads need a new creative", "are our leads any good", "cost per good lead", "which campaign brings real clients", "how fast do we reply to leads", "who is slow to call leads back". Returns: creative-fatigue warnings (cost per lead rising / frequency high / CTR falling, with numbers), lead quality per campaign (good/bad/spam counts, good-lead rate, cost per lead and cost per GOOD lead), and average first-response time per person. Not for client ad accounts (those are campaign reports).',
  parameters: {
    type: 'object',
    properties: {
      period: { type: 'string', enum: [...PERIODS], description: 'Window for lead quality and response times (Dubai time). Default last_30_days.' },
      start_date: { type: 'string', description: 'Optional YYYY-MM-DD' },
      end_date: { type: 'string', description: 'Optional YYYY-MM-DD' },
    },
  },
}

const r2 = (n: number) => Math.round(n * 100) / 100
const MANAGERS = ['owner', 'admin', 'manager']

export async function salesInsights(ctx: Ctx, args: any) {
  const isAdmin = ctx.role === 'owner' || ctx.role === 'admin'
  const canAds = MANAGERS.includes(ctx.role) || ctx.perms.has('finance.read')
  const canLeads = isAdmin || ctx.perms.has('leads.read') || ctx.perms.has('leads.write')
  if (!canAds && !canLeads) return { error: 'permission_denied', message: 'This user can see neither the Ads hub nor the CRM.' }

  const range = resolveRange(args ?? {}, 'last_30_days')
  const ts = rangeToTimestamps(range)
  const out: Record<string, unknown> = { period: range.label, link: '/ads' }
  const notes: string[] = []

  // 1. Fatigue warnings (last 3 days, open).
  if (canAds) {
    const since = new Date(Date.now() + 4 * 3600_000 - 2 * 86400_000).toISOString().slice(0, 10)
    const { data, error } = await ctx.db.from('ad_fatigue_alerts')
      .select('level, object_name, campaign_name, adset_name, detected_on, reasons, metrics, summary')
      .eq('status', 'open').gte('detected_on', since).order('detected_on', { ascending: false }).limit(40)
    if (error) notes.push('Fatigue warnings unavailable (migration not applied yet?)')
    else {
      const seen = new Set<string>()
      out.creative_fatigue = (data ?? []).filter((a) => {
        const k = `${a.level}:${a.object_name}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      }).map((a) => ({
        what: a.level === 'ad' ? `ad "${a.object_name}"` : `ad set "${a.object_name}"`,
        campaign: a.campaign_name, detected_on: a.detected_on, reasons: a.reasons, numbers: a.summary, metrics: a.metrics,
      }))
      if (!(data ?? []).length) notes.push('No ads are showing fatigue right now.')
    }
  } else notes.push('Ad spend / fatigue hidden: needs manager role or finance access.')

  // 2. Lead quality per campaign (+ cost per good lead when spend is visible).
  if (canLeads) {
    let q = ctx.db.from('leads').select('source, quality, quality_reason, status, ad_details, created_at')
      .in('source', ['facebook', 'instagram', 'google_ads'])
    if (ts.from) q = q.gte('created_at', ts.from)
    if (ts.to) q = q.lte('created_at', ts.to)
    const { data: leads, error } = await q.limit(5000)
    if (error) notes.push(`Lead quality unavailable: ${error.message}`)
    else {
      const by = new Map<string, { leads: number; good: number; bad: number; spam: number; won: number; reasons: Record<string, number> }>()
      for (const l of (leads ?? []) as any[]) {
        const k = l.ad_details?.campaign_name || (l.source === 'google_ads' ? 'Google Ads (campaign unknown)' : 'Unknown campaign')
        const t = by.get(k) ?? { leads: 0, good: 0, bad: 0, spam: 0, won: 0, reasons: {} }
        t.leads++
        if (l.quality === 'good' || l.quality === 'bad' || l.quality === 'spam') t[l.quality as 'good' | 'bad' | 'spam']++
        if (l.status === 'won') t.won++
        if (l.quality_reason) t.reasons[l.quality_reason] = (t.reasons[l.quality_reason] ?? 0) + 1
        by.set(k, t)
      }
      // Spend per campaign name over the same days (RLS: managers / finance.read).
      const spend = new Map<string, number>()
      let currency: string | null = null
      if (canAds && range.start) {
        let sq = ctx.db.from('ad_insights_daily').select('campaign_name, spend, currency').gte('date', range.start)
        if (range.end) sq = sq.lte('date', range.end)
        const { data: rows, error: sErr } = await sq.limit(20000)
        if (sErr) notes.push('Ad spend unavailable for cost per good lead.')
        for (const r of (rows ?? []) as any[]) {
          spend.set(r.campaign_name ?? '', (spend.get(r.campaign_name ?? '') ?? 0) + (Number(r.spend) || 0))
          currency = currency ?? r.currency ?? null
        }
        if (currency && currency !== 'AED') notes.push(`Spend is in the ad account currency (${currency}), not converted.`)
      }
      out.lead_quality_by_campaign = Array.from(by.entries()).map(([campaign, t]) => {
        const rated = t.good + t.bad + t.spam
        const s = spend.get(campaign)
        return {
          campaign, crm_leads: t.leads, rated, good: t.good, bad: t.bad, spam: t.spam, won: t.won,
          good_lead_rate_percent: rated ? r2((t.good / rated) * 100) : null,
          top_bad_reasons: Object.entries(t.reasons).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `${r} (${n})`),
          ...(s !== undefined ? {
            spend: r2(s), cost_per_lead: t.leads ? r2(s / t.leads) : null, cost_per_good_lead: t.good ? r2(s / t.good) : null,
          } : {}),
        }
      }).sort((a, b) => b.crm_leads - a.crm_leads).slice(0, 25)
      const untagged = (leads ?? []).filter((l: any) => !l.quality).length
      if (untagged) notes.push(`${untagged} ad leads in the period are not tagged Good/Bad/Spam yet — rates only use tagged leads.`)
    }

    // 3. Speed to lead.
    const since = ts.from ?? new Date(Date.now() - 30 * 86400_000).toISOString()
    const { data: rows, error: spErr } = await ctx.db.from('leads')
      .select('created_at, created_by, status, assigned_to, first_contacted_at, assignee:profiles!leads_assigned_to_fkey(full_name)')
      .is('created_by', null).gte('created_at', since).limit(5000)
    if (spErr) notes.push('Response times unavailable (migration not applied yet?)')
    else {
      const s = speedStats((rows ?? []).map((r: any) => ({ ...r, assignee: Array.isArray(r.assignee) ? r.assignee[0] : r.assignee })), since)
      out.speed_to_lead = {
        overall: { ...s.overall, note: 'minutes from the lead arriving to the first call / WhatsApp / email / stage move' },
        per_person: s.people.map((p) => ({ person: p.name, leads: p.leads, contacted: p.contacted, still_waiting: p.waiting, avg_minutes: p.avg_minutes, median_minutes: p.median_minutes, within_5_min: p.within_5 })),
      }
    }
  } else notes.push('Lead quality and response times hidden: no CRM access.')

  if (notes.length) out.notes = notes
  return out
}
