import type { SupabaseClient } from '@supabase/supabase-js'
import { rateToAED, round2 } from '@/lib/fx'
import { syncAdAccount, type AdAccountRow } from '@/lib/adsHub'
import { addDays, dubaiStart, dubaiToday } from '@/lib/cockpit/dates'
import { fetchAll, num, one, openInvoices, profileNames, receiptsBetween } from '@/lib/cockpit/data'
import type { Viewer } from '@/lib/cockpit/access'

/**
 * Morning briefing: the facts gathered ONCE (service role), then cut down
 * per person by `shapeBriefing` — a manager without finance access never
 * receives a single money figure, not even in the JSON.
 */

export type BriefingRaw = {
  day: string
  yesterday: string
  generatedAt: string
  cash: {
    inToday: number; inTodayCount: number; inYesterday: number
    received: { client: string; amount: number; invoice: string | null }[]
    spentToday: number; spentTodayCount: number
  }
  salaries: { dueAED: number; dueCount: number; paidThisMonthAED: number }
  overdue: { count: number; amount: number; items: { id: string; client: string; number: string | null; owed: number; days: number }[] }
  leads: { count: number; items: { id: string; name: string; source: string; ad: boolean }[]; bySource: Record<string, number> }
  ads: { spend: number; leads: number; accounts: number; syncedAt: string | null }
  working: { id: string; name: string; avatar_url: string | null; since: string | null; client: string | null; via: 'tracker' | 'timer' }[]
  approvals: { expenses: number; timeOff: number; other: number; content: number; contentWithClient: number; clientRequests: number }
}

const SOURCE_LABEL: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', google_ads: 'Google Ads', website: 'Website', referral: 'Referral',
  cold_outreach: 'Outreach', event: 'Event', existing_network: 'Network', tiktok: 'TikTok', linkedin: 'LinkedIn', whatsapp: 'WhatsApp', other: 'Other',
}

/** Ad numbers for "yesterday" are only complete once today's sync ran. The
 *  9:00 push calls this first; the screens just read the cache. */
export async function ensureAdsFresh(db: SupabaseClient) {
  const { data: accounts } = await db.from('ad_accounts').select('*').neq('status', 'paused')
  const midnight = dubaiStart(dubaiToday())
  for (const a of (accounts ?? []) as AdAccountRow[]) {
    if (a.last_synced_at && a.last_synced_at >= midnight) continue
    await syncAdAccount(db, a, 2).catch((e) => console.error('Briefing ads refresh failed', e instanceof Error ? e.message : e))
  }
}

export async function gatherBriefing(db: SupabaseClient): Promise<BriefingRaw> {
  const day = dubaiToday()
  const yesterday = addDays(day, -1)
  const month = day.slice(0, 7)
  const since24h = new Date(Date.now() - 24 * 3600_000).toISOString()

  const [
    receipts, spent, open, leadsRes, adRows, adAccounts, trackerStatus, timers,
    approvalsRes, contentPending, contentClient, clientRequests, salaries, salaryPayments,
  ] = await Promise.all([
    receiptsBetween(db, yesterday, day),
    db.from('expenses').select('amount, source').eq('date', day),
    openInvoices(db),
    db.from('leads').select('id, company_name, contact_name, source, external_source, created_at').gte('created_at', since24h).order('created_at', { ascending: false }).limit(50),
    fetchAll<any>((a, b) => db.from('ad_insights_daily').select('spend, leads, currency').eq('date', yesterday).range(a, b)),
    db.from('ad_accounts').select('id, last_synced_at').neq('status', 'paused'),
    db.from('tracker_status').select('user_id, last_seen_at, tracking'),
    db.from('time_entries').select('user_id, started_at, client_id, client:clients(company_name)').not('started_at', 'is', null).is('ended_at', null),
    db.from('approvals').select('type').eq('status', 'pending'),
    db.from('content_items').select('id', { count: 'exact', head: true }).eq('status', 'pending_manager'),
    db.from('content_items').select('id', { count: 'exact', head: true }).eq('status', 'pending_client'),
    db.from('client_requests').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    db.from('salaries').select('id, amount, currency').is('effective_to', null).eq('pay_period', 'monthly').lte('effective_from', day),
    db.from('salary_payments').select('salary_id, amount, salary:salaries(currency)').eq('period', month),
  ])

  // Cash in (gross — it's cash) and out (expenses booked today; salaries are
  // reported separately so they're never counted twice).
  const todayReceipts = receipts.filter((r) => r.date === day)
  const spentRows = (spent.data ?? []).filter((e: any) => e.source !== 'salary')

  // Salaries still to pay this month (monthly salaries with no payment yet).
  const paidSalaryIds = new Set((salaryPayments.data ?? []).map((p: any) => p.salary_id))
  const rates: Record<string, number> = {}
  const aed = async (amount: number, currency: string | null | undefined) => {
    const c = String(currency || 'AED').toUpperCase()
    if (rates[c] === undefined) rates[c] = await rateToAED(db, c).then((r) => r.rate).catch(() => 0)
    return amount * rates[c]
  }
  let dueAED = 0
  let dueCount = 0
  for (const s of salaries.data ?? []) {
    if (paidSalaryIds.has(s.id)) continue
    dueCount++
    dueAED += await aed(num(s.amount), s.currency)
  }
  let paidThisMonthAED = 0
  for (const p of salaryPayments.data ?? []) paidThisMonthAED += await aed(num(p.amount), one<any>(p.salary)?.currency)

  // Overdue invoices.
  const overdue = open.filter((i) => i.dueDate && i.dueDate < day)
    .map((i) => ({ id: i.id, client: i.client, number: i.number, owed: i.owed, days: Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${i.dueDate}T12:00:00Z`)) / 86400_000) }))
    .sort((a, b) => b.owed - a.owed)

  // New leads.
  const leadRows = (leadsRes.data ?? []) as any[]
  const bySource: Record<string, number> = {}
  for (const l of leadRows) {
    const label = SOURCE_LABEL[l.source] ?? 'Other'
    bySource[label] = (bySource[label] ?? 0) + 1
  }

  // Ad spend yesterday, in AED.
  let adSpend = 0
  let adLeads = 0
  for (const r of adRows) {
    adSpend += await aed(num(r.spend), r.currency)
    adLeads += num(r.leads)
  }
  const syncedAt = (adAccounts.data ?? []).map((a: any) => a.last_synced_at).filter(Boolean).sort()[0] ?? null

  // Who's working now: Mesh Tracker running (seen in the last 3 minutes), or a
  // timer running on the website / phone.
  const now = Date.now()
  const workingMap = new Map<string, { since: string | null; client: string | null; via: 'tracker' | 'timer' }>()
  for (const t of (timers.data ?? []) as any[]) {
    // A timer left running for 16+ hours is forgotten, not "working".
    if (now - Date.parse(t.started_at) > 16 * 3600_000) continue
    workingMap.set(t.user_id, { since: t.started_at, client: one<any>(t.client)?.company_name ?? null, via: 'timer' })
  }
  for (const s of (trackerStatus.data ?? []) as any[]) {
    if (!s.tracking || now - Date.parse(s.last_seen_at) > 3 * 60_000) continue
    const cur = workingMap.get(s.user_id)
    workingMap.set(s.user_id, { since: cur?.since ?? null, client: cur?.client ?? null, via: 'tracker' })
  }
  const names = await profileNames(db, Array.from(workingMap.keys()))
  const working = Array.from(workingMap.entries())
    .map(([id, w]) => ({ id, name: names.get(id)?.name ?? 'Team member', avatar_url: names.get(id)?.avatar_url ?? null, ...w }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const approvalRows = (approvalsRes.data ?? []) as any[]

  return {
    day, yesterday, generatedAt: new Date().toISOString(),
    cash: {
      inToday: round2(todayReceipts.reduce((s, r) => s + r.gross, 0)),
      inTodayCount: todayReceipts.length,
      inYesterday: round2(receipts.filter((r) => r.date === yesterday).reduce((s, r) => s + r.gross, 0)),
      received: todayReceipts.sort((a, b) => b.gross - a.gross).slice(0, 5).map((r) => ({ client: r.clientName, amount: round2(r.gross), invoice: r.invoiceNumber })),
      spentToday: round2(spentRows.reduce((s: number, e: any) => s + num(e.amount), 0)),
      spentTodayCount: spentRows.length,
    },
    salaries: { dueAED: round2(dueAED), dueCount, paidThisMonthAED: round2(paidThisMonthAED) },
    overdue: { count: overdue.length, amount: round2(overdue.reduce((s, i) => s + i.owed, 0)), items: overdue.slice(0, 5) },
    leads: {
      count: leadRows.length,
      items: leadRows.slice(0, 6).map((l) => ({ id: l.id, name: l.company_name || l.contact_name || 'New lead', source: SOURCE_LABEL[l.source] ?? 'Other', ad: !!l.external_source })),
      bySource,
    },
    ads: { spend: round2(adSpend), leads: adLeads, accounts: (adAccounts.data ?? []).length, syncedAt },
    working,
    approvals: {
      expenses: approvalRows.filter((a) => a.type === 'expense').length,
      timeOff: approvalRows.filter((a) => a.type === 'time_off').length,
      other: approvalRows.filter((a) => a.type === 'other').length,
      content: contentPending.count ?? 0,
      contentWithClient: contentClient.count ?? 0,
      clientRequests: clientRequests.count ?? 0,
    },
  }
}

export type Briefing = {
  day: string
  generatedAt: string
  can: { finance: boolean; payroll: boolean; leads: boolean; ads: boolean; team: boolean }
  cash: (BriefingRaw['cash'] & { salariesDue: BriefingRaw['salaries'] | null }) | null
  overdue: BriefingRaw['overdue'] | null
  leads: BriefingRaw['leads'] | null
  ads: BriefingRaw['ads'] | null
  working: BriefingRaw['working'] | null
  approvals: (BriefingRaw['approvals'] & { total: number }) | null
}

/** What this person is allowed to see of the briefing. */
export function shapeBriefing(raw: BriefingRaw, v: Viewer): Briefing {
  const team = v.manager
  const approvals = team
    ? { ...raw.approvals, total: raw.approvals.expenses + raw.approvals.timeOff + raw.approvals.other + raw.approvals.content + raw.approvals.clientRequests }
    : null
  return {
    day: raw.day,
    generatedAt: raw.generatedAt,
    can: { finance: v.finance, payroll: v.payroll, leads: v.leads, ads: v.ads, team },
    cash: v.finance ? { ...raw.cash, salariesDue: v.payroll ? raw.salaries : null } : null,
    overdue: v.finance ? raw.overdue : null,
    leads: v.leads ? raw.leads : null,
    ads: v.ads && raw.ads.accounts > 0 ? raw.ads : null,
    working: team ? raw.working : null,
    approvals,
  }
}

const short = (n: number) => {
  const a = Math.abs(n)
  if (a >= 1_000_000) return `AED ${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (a >= 10_000) return `AED ${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `AED ${Math.round(n).toLocaleString('en-US')}`
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** One-line push body for the 9:00 notification. */
export function briefingPushText(b: Briefing): { title: string; body: string } {
  const parts: string[] = []
  if (b.cash) {
    parts.push(b.cash.inToday > 0 ? `${short(b.cash.inToday)} in today` : b.cash.inYesterday > 0 ? `${short(b.cash.inYesterday)} came in yesterday` : 'No payments yesterday')
  }
  if (b.overdue) parts.push(b.overdue.count ? `${plural(b.overdue.count, 'overdue invoice')} (${short(b.overdue.amount)})` : 'nothing overdue')
  if (b.leads) parts.push(b.leads.count ? `${plural(b.leads.count, 'new lead')}` : 'no new leads')
  if (b.ads) parts.push(`ads ${short(b.ads.spend)} yesterday${b.ads.leads ? ` → ${plural(b.ads.leads, 'lead')}` : ''}`)
  if (b.approvals?.total) parts.push(`${b.approvals.total} waiting for approval`)
  if (b.working?.length) parts.push(`${b.working.length} working now`)
  const body = parts.length ? `${parts.join(' · ')}.` : 'A quiet start — nothing needs you yet.'
  return { title: 'Your 9am briefing', body: body.charAt(0).toUpperCase() + body.slice(1) }
}
