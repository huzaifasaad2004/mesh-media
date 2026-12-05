import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll, chunks, num, one, hoursBetween, salaryCosts } from '@/lib/cockpit/data'
import { dubaiToday, shiftMonth, monthRange, monthName } from '@/lib/cockpit/dates'
import type { Viewer } from '@/lib/cockpit/access'
import { rateToAED, round2 } from '@/lib/fx'
import { mapQuoteLines } from '@/lib/quoteOnboarding'
import { getGrowthSettings } from '@/lib/growthSettings'
import { deliverableLabel, type DeliverableType } from '@/lib/deliverables'

/**
 * Smart pricing for the quotation builder. For each line, find similar lines
 * in quotes clients accepted, look at what that work ACTUALLY cost us (the
 * same sources as the profit-per-client report: logged hours × salary cost,
 * client expenses, freelancer payments), and suggest a price that hits the
 * target margin:   suggested = cost ÷ (1 − margin), rounded up to AED 10.
 *
 * Privacy follows the profit report: team cost needs payroll access and
 * freelancer cost needs contractors access. Without them the cost is a floor
 * and the answer says so. Everything here is ex-VAT AED.
 *
 * `db` is a service-role client; the caller has already checked finance.read.
 */

export type PricingLineInput = { description: string; quantity: number; unit_price?: number }

export type PricingMatch = {
  quote_id: string
  quote_number: string | null
  client: string
  month: string
  description: string
  similarity: number
  monthly: boolean
  /** What we charged for that line, per unit (after the quote's discount). */
  charged_unit: number
  /** What delivering it cost, per unit (null = no cost data logged). */
  cost_unit: number | null
  margin: number | null
  /** Monthly lines with a recognised deliverable: delivered vs quoted per month. */
  delivered: { quoted: number; delivered: number } | null
}

export type PricingSuggestion = {
  line: number
  description: string
  suggested_unit: number | null
  basis: 'similar_work' | 'charged_before' | 'price_list' | 'none'
  confidence: 'high' | 'medium' | 'low'
  avg_cost_unit: number | null
  avg_charged_unit: number | null
  current_margin: number | null
  matches: PricingMatch[]
  reasoning: string
}

export type PricingResult = {
  target_margin: number
  cost_basis: { team: boolean; freelancers: boolean; note: string | null }
  window: { start: string; end: string }
  lines: PricingSuggestion[]
}

const STOP = new Set(['the', 'and', 'for', 'with', 'per', 'of', 'a', 'an', 'to', 'in', 'on', 'x', 'month', 'monthly', 'aed', 'incl', 'including', 'package', '&', '-', '+'])
const tokens = (s: string) =>
  new Set(String(s ?? '').toLowerCase().replace(/[^a-z0-9؀-ۿ ]+/g, ' ').split(/\s+/)
    .map((w) => w.replace(/s$/, '')).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w)))

function similarity(a: string, b: string, typesA: DeliverableType[], typesB: DeliverableType[], monthlyA: boolean, monthlyB: boolean) {
  const ta = tokens(a)
  const tb = tokens(b)
  let inter = 0
  for (const t of Array.from(ta)) if (tb.has(t)) inter++
  const union = ta.size + tb.size - inter
  let s = union ? inter / union : 0
  if (typesA.length && typesB.length) {
    const shared = typesA.filter((t) => typesB.includes(t)).length
    s = 0.55 * s + 0.45 * (shared / Math.max(typesA.length, typesB.length))
  }
  if (monthlyA !== monthlyB) s *= 0.7
  return Math.round(s * 100) / 100
}

const roundUp10 = (n: number) => Math.ceil(n / 10) * 10
const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null)
const aed = (n: number) => `AED ${Math.round(n).toLocaleString('en-AE')}`

type MonthCost = { team: number; expenses: number; freelancers: number; minutes: number }

export async function suggestPrices(db: SupabaseClient, viewer: Viewer, input: PricingLineInput[], opts: { excludeQuoteId?: string } = {}): Promise<PricingResult> {
  const settings = await getGrowthSettings(db)
  const margin = Math.min(0.9, Math.max(0, settings.target_margin / 100))
  const today = dubaiToday()
  const endMonth = today.slice(0, 7)
  const startMonth = shiftMonth(endMonth, -17)
  const start = `${startMonth}-01`
  const end = monthRange(endMonth).end
  const lines = input.slice(0, 30).map((l) => ({ description: String(l.description ?? '').slice(0, 500), quantity: Number(l.quantity) > 0 ? Number(l.quantity) : 1 }))
  const targetPlan = mapQuoteLines(lines.map((l) => ({ ...l, unit_price: 0 })))

  // 1. Accepted quotes in the window, with their lines.
  let qq = db.from('quotations')
    .select('id, quote_number, client_id, status, issue_date, decided_at, updated_at, discount_type, discount_value, client:clients(company_name), items:quotation_items(description, quantity, unit_price)')
    .eq('status', 'accepted').gte('issue_date', start).order('issue_date', { ascending: false }).limit(300)
  if (opts.excludeQuoteId) qq = qq.neq('id', opts.excludeQuoteId)
  const { data: quotes } = await qq
  type PastLine = { quote: any; description: string; quantity: number; unitNet: number; share: number; monthly: boolean; types: DeliverableType[]; counts: Map<DeliverableType, number>; month: string }
  const past: PastLine[] = []
  for (const q of quotes ?? []) {
    const items = (q.items ?? []).filter((i: any) => String(i.description ?? '').trim())
    const subtotal = items.reduce((s: number, i: any) => s + num(i.quantity) * num(i.unit_price), 0)
    if (subtotal <= 0 || !q.client_id) continue
    const disc = q.discount_type === 'percent' ? Math.min(100, num(q.discount_value)) / 100 * subtotal : q.discount_type === 'flat' ? Math.min(subtotal, num(q.discount_value)) : 0
    const factor = (subtotal - disc) / subtotal
    const plan = mapQuoteLines(items.map((i: any) => ({ description: i.description, quantity: num(i.quantity) || 1, unit_price: num(i.unit_price) })))
    const month = String(q.decided_at ?? q.issue_date ?? q.updated_at).slice(0, 7)
    items.forEach((i: any, idx: number) => {
      const qty = num(i.quantity) || 1
      const total = qty * num(i.unit_price)
      if (total <= 0) return
      const pl = plan.lines[idx]
      past.push({
        quote: q, description: i.description, quantity: qty, unitNet: (num(i.unit_price) * factor), share: total / subtotal,
        monthly: !!pl?.monthly, types: (pl?.matches ?? []).map((m) => m.deliverable_type),
        counts: new Map((pl?.matches ?? []).map((m) => [m.deliverable_type, m.quantity])), month,
      })
    })
  }

  // 2. Best matches per target line.
  const picks = lines.map((l, idx) => {
    const tl = targetPlan.lines[idx]
    const types = (tl?.matches ?? []).map((m) => m.deliverable_type)
    return past
      .map((p) => ({ p, s: similarity(l.description, p.description, types, p.types, !!tl?.monthly, p.monthly) }))
      .filter((x) => x.s >= 0.3)
      .sort((a, b) => b.s - a.s)
      .slice(0, 5)
  })

  // 3. Costs, only for the clients we actually need.
  const clientIds = Array.from(new Set(picks.flat().map((x) => x.p.quote.client_id as string)))
  const costByClientMonth = new Map<string, Map<string, MonthCost>>()
  const bucket = (client: string, month: string) => {
    if (!costByClientMonth.has(client)) costByClientMonth.set(client, new Map())
    const m = costByClientMonth.get(client)!
    if (!m.has(month)) m.set(month, { team: 0, expenses: 0, freelancers: 0, minutes: 0 })
    return m.get(month)!
  }
  const delivered = new Map<string, number>() // client|month|type → count
  if (clientIds.length) {
    const wanted = new Set(clientIds)
    const [hours, costs, expenseRows, contractorRows, doneTasks, approved] = await Promise.all([
      hoursBetween(db, start, end),
      viewer.payroll ? salaryCosts(db, start, end) : Promise.resolve(null),
      fetchAll<any>((a, b) => db.from('expenses').select('client_id, project_id, amount, date, source').gte('date', start).lte('date', end).range(a, b)),
      viewer.contractors
        ? fetchAll<any>((a, b) => db.from('contractor_payments').select('project_id, amount, currency, payment_date').gte('payment_date', start).lte('payment_date', end).not('project_id', 'is', null).range(a, b))
        : Promise.resolve(null),
      Promise.all(chunks(clientIds).map((c) => db.from('tasks').select('id, client_id, deliverable_type, completed_at, updated_at').in('client_id', c)
        .eq('status', 'done').eq('visibility', 'team').not('deliverable_type', 'is', null).gte('updated_at', `${start}T00:00:00+04:00`).limit(10000)))
        .then((rs) => rs.flatMap((r) => r.data ?? [])),
      Promise.all(chunks(clientIds).map((c) => db.from('content_items').select('client_id, task_id, deliverable_type, client_decided_at').in('client_id', c)
        .eq('status', 'client_approved').not('deliverable_type', 'is', null).gte('client_decided_at', `${start}T00:00:00+04:00`).limit(10000)))
        .then((rs) => rs.flatMap((r) => r.data ?? [])),
    ])
    for (const h of hours) {
      if (!h.clientId || !wanted.has(h.clientId)) continue
      const b = bucket(h.clientId, h.date.slice(0, 7))
      b.minutes += h.minutes
      if (costs) b.team += (h.minutes / 60) * (costs.get(h.userId)?.hourlyAED ?? 0)
    }
    const projectIds = [...expenseRows.filter((e) => !e.client_id && e.project_id).map((e) => e.project_id), ...(contractorRows ?? []).map((c) => c.project_id)]
    const projectClient = new Map<string, string | null>()
    for (const ids of chunks(projectIds)) {
      const { data } = await db.from('projects').select('id, client_id').in('id', ids)
      for (const p of data ?? []) projectClient.set(p.id, p.client_id ?? null)
    }
    for (const e of expenseRows) {
      if (e.source === 'salary') continue
      const client = e.client_id ?? projectClient.get(e.project_id) ?? null
      if (client && wanted.has(client)) bucket(client, String(e.date).slice(0, 7)).expenses += num(e.amount)
    }
    const rates: Record<string, number> = {}
    for (const c of contractorRows ?? []) {
      const client = projectClient.get(c.project_id)
      if (!client || !wanted.has(client)) continue
      const cur = String(c.currency || 'AED').toUpperCase()
      if (rates[cur] === undefined) rates[cur] = await rateToAED(db, cur).then((r) => r.rate).catch(() => 0)
      bucket(client, String(c.payment_date).slice(0, 7)).freelancers += num(c.amount) * rates[cur]
    }
    const linked = new Set(approved.map((a: any) => a.task_id).filter(Boolean))
    const count = (client: string, at: string | null, type: string) => {
      if (!at) return
      const k = `${client}|${new Date(Date.parse(at) + 4 * 3600_000).toISOString().slice(0, 7)}|${type}`
      delivered.set(k, (delivered.get(k) ?? 0) + 1)
    }
    for (const a of approved) count(a.client_id, a.client_decided_at, a.deliverable_type)
    for (const t of doneTasks) if (!linked.has(t.id)) count(t.client_id, t.completed_at ?? t.updated_at, t.deliverable_type)
  }
  const monthCost = (c: MonthCost) => c.team + c.expenses + c.freelancers

  // 4. Per-match cost: monthly lines → average month in the 6 months after
  //    acceptance; one-off lines → the 3 months after acceptance.
  const result: PricingSuggestion[] = lines.map((l, idx) => {
    const tl = targetPlan.lines[idx]
    const matches: PricingMatch[] = picks[idx].map(({ p, s }) => {
      const client = p.quote.client_id as string
      const span = p.monthly ? 6 : 3
      const months = Array.from({ length: span }, (_, i) => shiftMonth(p.month, i)).filter((m) => (p.monthly ? m < endMonth : m <= endMonth))
      const per = costByClientMonth.get(client)
      const active = months.map((m) => per?.get(m)).filter((c): c is MonthCost => !!c && (c.minutes > 0 || monthCost(c) > 0))
      let costLine: number | null = null
      if (active.length) {
        const total = active.reduce((t, c) => t + monthCost(c), 0)
        costLine = (p.monthly ? total / active.length : total) * p.share
        if (costLine <= 0) costLine = null
      }
      const costUnit = costLine === null ? null : costLine / p.quantity
      let deliveredInfo: PricingMatch['delivered'] = null
      if (p.monthly && p.counts.size) {
        const quoted = Array.from(p.counts.values()).reduce((t, n) => t + n, 0)
        const full = months.filter((m) => m < endMonth)
        if (full.length) {
          const got = full.reduce((t, m) => t + Array.from(p.counts.keys()).reduce((u, type) => u + (delivered.get(`${client}|${m}|${type}`) ?? 0), 0), 0)
          deliveredInfo = { quoted, delivered: Math.round((got / full.length) * 10) / 10 }
        }
      }
      return {
        quote_id: p.quote.id, quote_number: p.quote.quote_number ?? null, client: one<any>(p.quote.client)?.company_name ?? 'Client',
        month: p.month, description: p.description, similarity: s, monthly: p.monthly,
        charged_unit: round2(p.unitNet), cost_unit: costUnit === null ? null : round2(costUnit),
        margin: costUnit === null || p.unitNet <= 0 ? null : Math.round(((p.unitNet - costUnit) / p.unitNet) * 1000) / 10,
        delivered: deliveredInfo,
      }
    })

    const withCost = matches.filter((m) => m.cost_unit !== null)
    const avgCost = avg(withCost.map((m) => m.cost_unit!))
    const avgCharged = avg(matches.map((m) => m.charged_unit))
    const currentMargin = avg(withCost.map((m) => m.margin!).filter((v) => v !== null))
    const types = (tl?.matches ?? []).map((m) => deliverableLabel(m.deliverable_type, m.quantity)).join(', ')
    const names = Array.from(new Set(matches.map((m) => m.client))).slice(0, 3).join(', ')

    if (avgCost !== null && avgCost > 0) {
      const suggested = roundUp10(avgCost / (1 - margin))
      const under = matches.filter((m) => m.delivered && m.delivered.delivered < m.delivered.quoted * 0.85)
      const parts = [
        `Similar past work: ${names}.`,
        `It cost about ${aed(avgCost)} per unit${viewer.payroll ? '' : ' (excluding team salaries)'}; you charged ${aed(avgCharged ?? 0)}${currentMargin !== null ? ` — a ${Math.round(currentMargin)}% margin` : ''}.`,
        `${aed(suggested)} per unit gives a ${Math.round(margin * 100)}% margin.`,
      ]
      if (under.length) parts.push(`Note: ${under.length === 1 ? `${under[0].client} received` : 'those clients received'} fewer items than quoted on average, so the real cost of the full scope may be higher.`)
      if (types) parts.push(`Reads as: ${types}.`)
      return {
        line: idx, description: l.description, suggested_unit: suggested, basis: 'similar_work',
        confidence: withCost.length >= 3 && viewer.payroll ? 'high' : withCost.length >= 1 ? 'medium' : 'low',
        avg_cost_unit: round2(avgCost), avg_charged_unit: avgCharged === null ? null : round2(avgCharged), current_margin: currentMargin === null ? null : Math.round(currentMargin * 10) / 10,
        matches, reasoning: parts.join(' '),
      }
    }
    if (avgCharged !== null) {
      return {
        line: idx, description: l.description, suggested_unit: roundUp10(avgCharged), basis: 'charged_before', confidence: 'low',
        avg_cost_unit: null, avg_charged_unit: round2(avgCharged), current_margin: null, matches,
        reasoning: `Similar past work: ${names}. You charged about ${aed(avgCharged)} per unit, but no hours or costs were logged against that work, so the margin can't be checked.`,
      }
    }
    return { line: idx, description: l.description, suggested_unit: null, basis: 'none', confidence: 'low', avg_cost_unit: null, avg_charged_unit: null, current_margin: null, matches: [], reasoning: '' }
  })

  // 5. Fallback: the price list (service presets) for lines with nothing similar.
  const empty = result.filter((r) => r.basis === 'none' && r.description.trim())
  if (empty.length) {
    const { data: presets } = await db.from('service_presets').select('name, description, unit_price, quantity, unit').eq('active', true).limit(200)
    for (const r of empty) {
      const best = (presets ?? [])
        .map((p: any) => ({ p, s: similarity(r.description, `${p.name} ${p.description ?? ''}`, [], [], false, false) }))
        .sort((a, b) => b.s - a.s)[0]
      if (best && best.s >= 0.25 && num(best.p.unit_price) > 0) {
        r.suggested_unit = round2(num(best.p.unit_price))
        r.basis = 'price_list'
        r.reasoning = `No similar accepted quotes yet. Your price list has “${best.p.name}” at ${aed(num(best.p.unit_price))} per ${best.p.unit}.`
      } else {
        r.reasoning = 'No similar past work or price-list item found — price this one by hand.'
      }
    }
  }

  const missing = [!viewer.payroll && 'team salaries (needs payroll access)', !viewer.contractors && 'freelancer payments (needs contractors access)'].filter(Boolean)
  return {
    target_margin: settings.target_margin,
    cost_basis: { team: viewer.payroll, freelancers: viewer.contractors, note: missing.length ? `Costs exclude ${missing.join(' and ')}, so suggestions are a floor.` : null },
    window: { start, end: today },
    lines: result,
  }
}

export const pricingMonthLabel = (m: string) => monthName(m, { month: 'short', year: 'numeric' })
