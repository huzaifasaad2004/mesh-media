import type { SupabaseClient } from '@supabase/supabase-js'
import { rateToAED, round2 } from '@/lib/fx'
import type { ProfitPeriod } from '@/lib/cockpit/dates'
import { WORK_HOURS_PER_MONTH, chunks, fetchAll, hoursBetween, num, one, profileNames, receiptsBetween, salaryCosts } from '@/lib/cockpit/data'
import type { Viewer } from '@/lib/cockpit/access'

/**
 * Profit per client for a month or quarter:
 *
 *   revenue      payments received in the period, ex-VAT (cash basis — the
 *                same rule as Finance → Reports)
 *   team cost    hours logged on the client × each person's hourly cost
 *                (monthly salary in AED ÷ WORK_HOURS_PER_MONTH)   [payroll only]
 *   expenses     expenses linked to the client (directly or via a project)
 *   freelancers  contractor payments on the client's projects  [contractors access]
 *
 * Finance people without payroll access get revenue, hours and expenses but
 * no salary-derived figure at all (team cost, true margin) — the fields are
 * null, not zero, so nothing can be worked backwards.
 */

export type ClientProfit = {
  id: string
  name: string
  status: string | null
  revenue: number
  hours: number
  team_cost: number | null
  expenses: number
  freelancers: number | null
  cost: number
  profit: number
  margin: number | null
  kind: 'maker' | 'thin' | 'drain' | 'idle'
}

export type ProfitReport = {
  period: { key: string; label: string; start: string; end: string }
  can: { team_cost: boolean; freelancers: boolean }
  basis: { hours_per_month: number; vat: 'excluded'; revenue: 'cash_received' }
  totals: { revenue: number; hours: number; team_cost: number | null; expenses: number; freelancers: number | null; cost: number; profit: number; margin: number | null }
  /** Team cost of hours not logged against any client (payroll only). */
  unassigned: { hours: number; team_cost: number | null }
  /** Salary cost of paid hours nobody logged at all (payroll only). */
  unlogged_team_cost: number | null
  clients: ClientProfit[]
}

const MAKER_MARGIN = 30 // % and up = money maker

function classify(revenue: number, cost: number, margin: number | null): ClientProfit['kind'] {
  if (revenue <= 0 && cost <= 0) return 'idle'
  if (revenue <= 0 || (margin !== null && margin < 0)) return 'drain'
  if (margin !== null && margin >= MAKER_MARGIN) return 'maker'
  return 'thin'
}

type Raw = {
  receipts: Awaited<ReturnType<typeof receiptsBetween>>
  hours: Awaited<ReturnType<typeof hoursBetween>>
  costs: Awaited<ReturnType<typeof salaryCosts>> | null
  expenses: { id: string; clientId: string; amount: number; date: string; description: string; category: string }[]
  freelancers: { id: string; clientId: string; amount: number; date: string; contractor: string; description: string | null }[] | null
}

async function gather(db: SupabaseClient, period: ProfitPeriod, v: Viewer, clientId?: string): Promise<Raw> {
  const { start, end } = period
  const [receipts, hours, costs, expenseRows, contractorRows] = await Promise.all([
    receiptsBetween(db, start, end),
    hoursBetween(db, start, end),
    v.payroll ? salaryCosts(db, start, end) : Promise.resolve(null),
    // Salary expenses never carry a client — and are payroll-only anyway.
    fetchAll<any>((a, b) => db.from('expenses').select('id, client_id, project_id, amount, date, description, category, source')
      .gte('date', start).lte('date', end).range(a, b)),
    v.contractors
      ? fetchAll<any>((a, b) => db.from('contractor_payments').select('id, project_id, amount, currency, payment_date, description, contractor:contractors(name)')
        .gte('payment_date', start).lte('payment_date', end).not('project_id', 'is', null).range(a, b))
      : Promise.resolve(null),
  ])

  const projectIds = [
    ...expenseRows.filter((e) => !e.client_id && e.project_id).map((e) => e.project_id),
    ...(contractorRows ?? []).map((c) => c.project_id),
  ]
  const projectClient = new Map<string, string | null>()
  for (const ids of chunks(projectIds)) {
    const { data } = await db.from('projects').select('id, client_id').in('id', ids)
    for (const p of data ?? []) projectClient.set(p.id, p.client_id ?? null)
  }

  const expenses = expenseRows
    .filter((e) => e.source !== 'salary')
    .map((e) => ({ id: e.id, clientId: (e.client_id ?? projectClient.get(e.project_id) ?? null) as string | null, amount: num(e.amount), date: e.date, description: e.description, category: e.category }))
    .filter((e): e is Raw['expenses'][number] => !!e.clientId)

  let freelancers: Raw['freelancers'] = null
  if (contractorRows) {
    const rates: Record<string, number> = {}
    freelancers = []
    for (const c of contractorRows) {
      const client = projectClient.get(c.project_id)
      if (!client) continue
      const cur = String(c.currency || 'AED').toUpperCase()
      if (rates[cur] === undefined) rates[cur] = await rateToAED(db, cur).then((r) => r.rate).catch(() => 0)
      freelancers.push({ id: c.id, clientId: client, amount: num(c.amount) * rates[cur], date: c.payment_date, contractor: one<any>(c.contractor)?.name ?? 'Freelancer', description: c.description ?? null })
    }
  }

  const only = <T extends { clientId: string | null }>(rows: T[]) => (clientId ? rows.filter((r) => r.clientId === clientId) : rows)
  return {
    receipts: clientId ? receipts.filter((r) => r.clientId === clientId) : receipts,
    hours: clientId ? hours.filter((h) => h.clientId === clientId) : hours,
    costs,
    expenses: only(expenses),
    freelancers: freelancers ? only(freelancers) : null,
  }
}

const marginOf = (revenue: number, profit: number) => (revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : null)

export async function profitReport(db: SupabaseClient, period: ProfitPeriod, v: Viewer): Promise<ProfitReport> {
  const raw = await gather(db, period, v)
  const canTeam = !!raw.costs
  const canFree = raw.freelancers !== null

  type Acc = { revenue: number; minutes: number; teamCost: number; expenses: number; freelancers: number }
  const acc = new Map<string, Acc>()
  const get = (id: string) => {
    if (!acc.has(id)) acc.set(id, { revenue: 0, minutes: 0, teamCost: 0, expenses: 0, freelancers: 0 })
    return acc.get(id)!
  }
  for (const r of raw.receipts) if (r.clientId) get(r.clientId).revenue += r.net
  let unassignedMinutes = 0
  let unassignedCost = 0
  const loggedMinutesByUser = new Map<string, number>()
  for (const h of raw.hours) {
    const cost = raw.costs ? (h.minutes / 60) * (raw.costs.get(h.userId)?.hourlyAED ?? 0) : 0
    loggedMinutesByUser.set(h.userId, (loggedMinutesByUser.get(h.userId) ?? 0) + h.minutes)
    if (!h.clientId) { unassignedMinutes += h.minutes; unassignedCost += cost; continue }
    const a = get(h.clientId)
    a.minutes += h.minutes
    a.teamCost += cost
  }
  for (const e of raw.expenses) get(e.clientId).expenses += e.amount
  for (const f of raw.freelancers ?? []) get(f.clientId).freelancers += f.amount

  // Names + status for every client that shows up (and active clients with nothing at all).
  const { data: activeClients } = await db.from('clients').select('id, company_name, status').eq('status', 'active')
  for (const c of activeClients ?? []) get(c.id)
  const names = new Map<string, { name: string; status: string | null }>()
  for (const c of activeClients ?? []) names.set(c.id, { name: c.company_name, status: c.status })
  for (const ids of chunks(Array.from(acc.keys()).filter((id) => !names.has(id)))) {
    const { data } = await db.from('clients').select('id, company_name, status').in('id', ids)
    for (const c of data ?? []) names.set(c.id, { name: c.company_name, status: c.status })
  }

  const clients: ClientProfit[] = Array.from(acc.entries()).map(([id, a]) => {
    const teamCost = canTeam ? round2(a.teamCost) : null
    const free = canFree ? round2(a.freelancers) : null
    const cost = round2((teamCost ?? 0) + a.expenses + (free ?? 0))
    const revenue = round2(a.revenue)
    const profit = round2(revenue - cost)
    const margin = marginOf(revenue, profit)
    return {
      id, name: names.get(id)?.name ?? 'Unknown client', status: names.get(id)?.status ?? null,
      revenue, hours: Math.round((a.minutes / 60) * 10) / 10, team_cost: teamCost, expenses: round2(a.expenses), freelancers: free,
      cost, profit, margin, kind: classify(revenue, cost, margin),
    }
  }).sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)

  const sum = (f: (c: ClientProfit) => number) => round2(clients.reduce((s, c) => s + f(c), 0))
  const revenue = sum((c) => c.revenue)
  const cost = sum((c) => c.cost)

  // Paid-for hours nobody logged: salary cost of the period minus what was logged.
  let unlogged: number | null = null
  if (raw.costs) {
    const months = period.months.length
    unlogged = 0
    for (const [userId, c] of Array.from(raw.costs.entries())) {
      const paidHours = WORK_HOURS_PER_MONTH * months
      const logged = (loggedMinutesByUser.get(userId) ?? 0) / 60
      unlogged += Math.max(0, paidHours - logged) * c.hourlyAED
    }
    unlogged = round2(unlogged)
  }

  return {
    period: { key: period.key, label: period.label, start: period.start, end: period.end },
    can: { team_cost: canTeam, freelancers: canFree },
    basis: { hours_per_month: WORK_HOURS_PER_MONTH, vat: 'excluded', revenue: 'cash_received' },
    totals: {
      revenue, hours: Math.round(clients.reduce((s, c) => s + c.hours, 0) * 10) / 10,
      team_cost: canTeam ? sum((c) => c.team_cost ?? 0) : null,
      expenses: sum((c) => c.expenses),
      freelancers: canFree ? sum((c) => c.freelancers ?? 0) : null,
      cost, profit: round2(revenue - cost), margin: marginOf(revenue, revenue - cost),
    },
    unassigned: { hours: Math.round((unassignedMinutes / 60) * 10) / 10, team_cost: canTeam ? round2(unassignedCost) : null },
    unlogged_team_cost: unlogged,
    clients,
  }
}

export type ClientProfitDetail = {
  client: { id: string; name: string; status: string | null; monthly_retainer: number | null }
  period: ProfitReport['period']
  can: ProfitReport['can']
  totals: ClientProfit
  months: { month: string; revenue: number; cost: number; profit: number; hours: number }[]
  people: { id: string; name: string; avatar_url: string | null; hours: number; cost: number | null }[]
  payments: { date: string; invoice: string | null; amount: number }[]
  expenses: { id: string; date: string; description: string; category: string; amount: number }[]
  freelancers: { id: string; date: string; contractor: string; description: string | null; amount: number }[] | null
}

export async function clientProfitDetail(db: SupabaseClient, period: ProfitPeriod, v: Viewer, clientId: string): Promise<ClientProfitDetail | null> {
  const { data: client } = await db.from('clients').select('id, company_name, status, monthly_retainer').eq('id', clientId).maybeSingle()
  if (!client) return null
  const raw = await gather(db, period, v, clientId)
  const canTeam = !!raw.costs
  const canFree = raw.freelancers !== null
  const hourly = (userId: string) => raw.costs?.get(userId)?.hourlyAED ?? 0

  const months = period.months.map((m) => {
    const inMonth = (d: string) => d.startsWith(m)
    const revenue = raw.receipts.filter((r) => inMonth(r.date)).reduce((s, r) => s + r.net, 0)
    const hrs = raw.hours.filter((h) => inMonth(h.date))
    const team = canTeam ? hrs.reduce((s, h) => s + (h.minutes / 60) * hourly(h.userId), 0) : 0
    const exp = raw.expenses.filter((e) => inMonth(e.date)).reduce((s, e) => s + e.amount, 0)
    const free = (raw.freelancers ?? []).filter((f) => inMonth(f.date)).reduce((s, f) => s + f.amount, 0)
    const cost = team + exp + free
    return { month: m, revenue: round2(revenue), cost: round2(cost), profit: round2(revenue - cost), hours: Math.round((hrs.reduce((s, h) => s + h.minutes, 0) / 60) * 10) / 10 }
  })

  const byPerson = new Map<string, number>()
  for (const h of raw.hours) byPerson.set(h.userId, (byPerson.get(h.userId) ?? 0) + h.minutes)
  const names = await profileNames(db, Array.from(byPerson.keys()))
  const people = Array.from(byPerson.entries()).map(([id, minutes]) => ({
    id, name: names.get(id)?.name ?? 'Team member', avatar_url: names.get(id)?.avatar_url ?? null,
    hours: Math.round((minutes / 60) * 10) / 10,
    cost: canTeam ? round2((minutes / 60) * hourly(id)) : null,
  })).sort((a, b) => b.hours - a.hours)

  const revenue = round2(months.reduce((s, m) => s + m.revenue, 0))
  const teamCost = canTeam ? round2(people.reduce((s, p) => s + (p.cost ?? 0), 0)) : null
  const expenses = round2(raw.expenses.reduce((s, e) => s + e.amount, 0))
  const freelancers = canFree ? round2((raw.freelancers ?? []).reduce((s, f) => s + f.amount, 0)) : null
  const cost = round2((teamCost ?? 0) + expenses + (freelancers ?? 0))
  const profit = round2(revenue - cost)
  const margin = marginOf(revenue, profit)

  return {
    client: { id: client.id, name: client.company_name, status: client.status ?? null, monthly_retainer: client.monthly_retainer ?? null },
    period: { key: period.key, label: period.label, start: period.start, end: period.end },
    can: { team_cost: canTeam, freelancers: canFree },
    totals: {
      id: client.id, name: client.company_name, status: client.status ?? null,
      revenue, hours: people.reduce((s, p) => Math.round((s + p.hours) * 10) / 10, 0), team_cost: teamCost, expenses, freelancers,
      cost, profit, margin, kind: classify(revenue, cost, margin),
    },
    months,
    people,
    payments: raw.receipts.sort((a, b) => b.date.localeCompare(a.date)).map((r) => ({ date: r.date, invoice: r.invoiceNumber, amount: round2(r.net) })),
    expenses: raw.expenses.sort((a, b) => b.date.localeCompare(a.date)).map((e) => ({ id: e.id, date: e.date, description: e.description, category: e.category, amount: round2(e.amount) })),
    freelancers: raw.freelancers ? raw.freelancers.sort((a, b) => b.date.localeCompare(a.date)).map((f) => ({ id: f.id, date: f.date, contractor: f.contractor, description: f.description, amount: round2(f.amount) })) : null,
  }
}
