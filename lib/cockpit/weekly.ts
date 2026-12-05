import type { SupabaseClient } from '@supabase/supabase-js'
import { callGemini, CHAT_MODEL } from '@/lib/ai/gemini'
import { rateToAED, round2 } from '@/lib/fx'
import { addDays, dubaiStart, dubaiToday } from '@/lib/cockpit/dates'
import { fetchAll, hoursBetween, num, openInvoices, receiptsBetween } from '@/lib/cockpit/data'
import { goalsForViewer, VIDEO_TYPES } from '@/lib/cockpit/goals'
import { KIND_LABEL, type AlertKind } from '@/lib/cockpit/alerts'
import type { Viewer } from '@/lib/cockpit/access'

/**
 * Sunday-morning voice note: last week's real numbers → Gemini writes a
 * ~60-second friendly spoken summary → stored in weekly_summaries → the phone
 * (expo-speech) and the website (speechSynthesis) read it aloud on-device.
 * Includes money, so owner/admin only.
 */

export type WeeklyFacts = {
  week: { start: string; end: string }
  money: { revenue: number; cash_in: number; payments: number; top_client: { name: string; amount: number } | null; expenses: number; overdue_count: number; overdue_amount: number }
  leads: { new: number; won: number; top_source: string | null }
  delivery: { tasks_done: number; videos: number; content_approved: number; hours: number; busiest_client: { name: string; hours: number } | null }
  ads: { spend: number; leads: number } | null
  risks: { kind: string; count: number }[]
  goals: { label: string; who: string; actual: number; target: number; unit: string; pace: string }[]
}

/** The 7 days before `day` (Sunday's run covers last Sunday → Saturday). */
export function lastWeek(day = dubaiToday()) {
  return { start: addDays(day, -7), end: addDays(day, -1) }
}

export async function weeklyFacts(db: SupabaseClient, week = lastWeek()): Promise<WeeklyFacts> {
  const { start, end } = week
  const from = dubaiStart(start)
  const to = dubaiStart(addDays(end, 1))
  const [receipts, expenses, open, newLeads, wonLeads, doneTasks, approved, hours, adRows, alerts] = await Promise.all([
    receiptsBetween(db, start, end),
    fetchAll<any>((a, b) => db.from('expenses').select('amount, source').gte('date', start).lte('date', end).range(a, b)),
    openInvoices(db),
    fetchAll<any>((a, b) => db.from('leads').select('source').gte('created_at', from).lt('created_at', to).range(a, b)),
    db.from('leads').select('id', { count: 'exact', head: true }).eq('status', 'won').gte('updated_at', from).lt('updated_at', to),
    Promise.all([
      fetchAll<any>((a, b) => db.from('tasks').select('deliverable_type, completed_at, updated_at').eq('status', 'done').neq('visibility', 'private')
        .gte('completed_at', from).lt('completed_at', to).range(a, b)),
      // Finished before completed_at existed: the last update stands in.
      fetchAll<any>((a, b) => db.from('tasks').select('deliverable_type, completed_at, updated_at').eq('status', 'done').neq('visibility', 'private')
        .is('completed_at', null).gte('updated_at', from).lt('updated_at', to).range(a, b)),
    ]).then(([x, y]) => [...x, ...y]),
    db.from('content_items').select('id', { count: 'exact', head: true }).eq('status', 'client_approved').gte('client_decided_at', from).lt('client_decided_at', to),
    hoursBetween(db, start, end),
    fetchAll<any>((a, b) => db.from('ad_insights_daily').select('spend, leads, currency').gte('date', start).lte('date', end).range(a, b)),
    db.from('owner_alerts').select('kind').is('resolved_at', null),
  ])

  // Tasks finished inside the week (both queries are already limited to it).
  const done = doneTasks

  const byClient = new Map<string, { name: string; amount: number }>()
  for (const r of receipts) {
    const k = r.clientId ?? r.clientName
    const cur = byClient.get(k) ?? { name: r.clientName, amount: 0 }
    cur.amount += r.net
    byClient.set(k, cur)
  }
  const top = Array.from(byClient.values()).sort((a, b) => b.amount - a.amount)[0] ?? null

  const sources = new Map<string, number>()
  for (const l of newLeads) sources.set(l.source, (sources.get(l.source) ?? 0) + 1)
  const topSource = Array.from(sources.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null

  const clientHours = new Map<string, number>()
  for (const h of hours) if (h.clientId) clientHours.set(h.clientId, (clientHours.get(h.clientId) ?? 0) + h.minutes)
  const busiest = Array.from(clientHours.entries()).sort((a, b) => b[1] - a[1])[0]
  let busiestClient: WeeklyFacts['delivery']['busiest_client'] = null
  if (busiest) {
    const { data } = await db.from('clients').select('company_name').eq('id', busiest[0]).maybeSingle()
    busiestClient = { name: data?.company_name ?? 'a client', hours: Math.round(busiest[1] / 6) / 10 }
  }

  let ads: WeeklyFacts['ads'] = null
  if (adRows.length) {
    const rates: Record<string, number> = {}
    let spend = 0
    for (const r of adRows) {
      const c = String(r.currency || 'AED').toUpperCase()
      if (rates[c] === undefined) rates[c] = await rateToAED(db, c).then((x) => x.rate).catch(() => 0)
      spend += num(r.spend) * rates[c]
    }
    ads = { spend: round2(spend), leads: adRows.reduce((s, r) => s + num(r.leads), 0) }
  }

  const riskCounts = new Map<string, number>()
  for (const a of (alerts.data ?? []) as any[]) riskCounts.set(a.kind, (riskCounts.get(a.kind) ?? 0) + 1)

  const system: Viewer = { id: '00000000-0000-0000-0000-000000000000', role: 'owner', admin: true, manager: true, staff: true, finance: true, payroll: false, leads: true, contractors: false, ads: true }
  const { goals } = await goalsForViewer(db, system, dubaiToday().slice(0, 7)).catch(() => ({ goals: [] as Awaited<ReturnType<typeof goalsForViewer>>['goals'] }))

  const overdue = open.filter((i) => i.dueDate && i.dueDate < dubaiToday())
  return {
    week,
    money: {
      revenue: round2(receipts.reduce((s, r) => s + r.net, 0)),
      cash_in: round2(receipts.reduce((s, r) => s + r.gross, 0)),
      payments: receipts.length,
      top_client: top ? { name: top.name, amount: round2(top.amount) } : null,
      expenses: round2(expenses.filter((e) => e.source !== 'salary').reduce((s, e) => s + num(e.amount), 0)),
      overdue_count: overdue.length,
      overdue_amount: round2(overdue.reduce((s, i) => s + i.owed, 0)),
    },
    leads: { new: newLeads.length, won: wonLeads.count ?? 0, top_source: topSource },
    delivery: {
      tasks_done: done.length,
      videos: done.filter((t) => VIDEO_TYPES.includes(t.deliverable_type ?? '')).length,
      content_approved: approved.count ?? 0,
      hours: Math.round(hours.reduce((s, h) => s + h.minutes, 0) / 6) / 10,
      busiest_client: busiestClient,
    },
    ads,
    risks: Array.from(riskCounts.entries()).map(([kind, count]) => ({ kind, count })),
    goals: goals.filter((g) => g.scope === 'company').map((g) => ({ label: g.label, who: 'Company', actual: g.actual, target: g.target, unit: g.unit, pace: g.pace })),
  }
}

const dirhams = (n: number) => `${Math.round(n).toLocaleString('en-US')} dirhams`

function factsForPrompt(f: WeeklyFacts) {
  const lines = [
    `Week covered: ${f.week.start} to ${f.week.end} (Dubai).`,
    `Revenue received (ex-VAT): ${dirhams(f.money.revenue)} from ${f.money.payments} payment(s).${f.money.top_client ? ` Biggest payer: ${f.money.top_client.name} (${dirhams(f.money.top_client.amount)}).` : ''}`,
    `Expenses booked (not salaries): ${dirhams(f.money.expenses)}.`,
    `Overdue invoices right now: ${f.money.overdue_count}${f.money.overdue_count ? ` totalling ${dirhams(f.money.overdue_amount)}` : ''}.`,
    `New leads: ${f.leads.new}${f.leads.top_source ? ` (most from ${f.leads.top_source.replace(/_/g, ' ')})` : ''}. Leads won: ${f.leads.won}.`,
    `Tasks finished: ${f.delivery.tasks_done}. Videos delivered: ${f.delivery.videos}. Content approved by clients: ${f.delivery.content_approved}.`,
    `Hours tracked by the team: ${f.delivery.hours}.${f.delivery.busiest_client ? ` Most time went to ${f.delivery.busiest_client.name} (${f.delivery.busiest_client.hours} h).` : ''}`,
    f.ads ? `Mesh Media's own ads: spent ${dirhams(f.ads.spend)}, ${f.ads.leads} lead(s) from ads.` : 'No ad spend recorded.',
    f.risks.length
      ? `Open risks: ${f.risks.map((r) => `${r.count} ${r.count === 1 ? KIND_LABEL[r.kind as AlertKind]?.one ?? r.kind : KIND_LABEL[r.kind as AlertKind]?.many ?? r.kind}`).join('; ')}.`
      : 'Open risks: none flagged.',
    f.goals.length
      ? `This month's company goals: ${f.goals.map((g) => `${g.label} ${g.unit === 'AED' ? dirhams(g.actual) : g.actual} of ${g.unit === 'AED' ? dirhams(g.target) : g.target} (${g.pace.replace('_', ' ')})`).join('; ')}.`
      : 'No company goals set this month.',
  ]
  return lines.join('\n')
}

/** Plain version when Gemini is unavailable — still sounds human. */
export function templateScript(f: WeeklyFacts, name: string) {
  const s: string[] = []
  s.push(`Good morning ${name}, here's your week at Mesh Media.`)
  s.push(f.money.revenue > 0
    ? `You received ${dirhams(f.money.revenue)} before VAT${f.money.top_client ? `, with ${f.money.top_client.name} the biggest payer` : ''}.`
    : 'No client payments came in this week.')
  if (f.money.overdue_count) s.push(`${f.money.overdue_count} ${f.money.overdue_count === 1 ? 'invoice is' : 'invoices are'} overdue, ${dirhams(f.money.overdue_amount)} in total.`)
  s.push(f.leads.new ? `${f.leads.new} new ${f.leads.new === 1 ? 'lead' : 'leads'} arrived${f.leads.won ? ` and ${f.leads.won} ${f.leads.won === 1 ? 'was' : 'were'} won` : ''}.` : 'No new leads this week.')
  s.push(`The team finished ${f.delivery.tasks_done} ${f.delivery.tasks_done === 1 ? 'task' : 'tasks'}${f.delivery.videos ? `, including ${f.delivery.videos} ${f.delivery.videos === 1 ? 'video' : 'videos'}` : ''}, and tracked ${f.delivery.hours} hours.`)
  if (f.ads) s.push(`Your own ads spent ${dirhams(f.ads.spend)} and brought ${f.ads.leads} ${f.ads.leads === 1 ? 'lead' : 'leads'}.`)
  if (f.risks.length) s.push(`Worth a look: ${f.risks.map((r) => `${r.count} ${r.count === 1 ? KIND_LABEL[r.kind as AlertKind]?.one : KIND_LABEL[r.kind as AlertKind]?.many}`).join(', ')}.`)
  s.push('Have a great week ahead.')
  return s.join(' ')
}

export async function writeScript(f: WeeklyFacts, name: string): Promise<{ script: string; model: string }> {
  const prompt = `You are Aether, the assistant inside Mesh Media's Agency OS (a creative and marketing agency in Abu Dhabi). Write the founder's weekly voice note.

Rules:
- About 60 seconds when read aloud: 140 to 170 words.
- It will be read by text-to-speech: plain sentences only. No markdown, no bullet points, no emojis, no headings, no symbols like "AED" or "%" — write "dirhams" and "percent".
- Round money naturally ("about twelve thousand four hundred dirhams" or "12,400 dirhams").
- Order: a warm one-line opener naming ${name}; the best win of the week; money; leads; delivery; the risks worth watching; one practical focus for the week ahead; a short friendly sign-off.
- Use ONLY the facts below. They are complete and correct. Never invent names, clients or numbers. If something is zero, mention it briefly or skip it.

Facts:
${factsForPrompt(f)}`
  try {
    const data = await callGemini({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.6, maxOutputTokens: 700, thinkingConfig: { thinkingBudget: 0 } },
    })
    const text = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('').trim()
    const clean = text.replace(/[*#_`>]/g, '').replace(/\n{2,}/g, '\n').trim()
    if (clean.split(/\s+/).length < 60) throw new Error('Summary too short')
    return { script: clean, model: CHAT_MODEL }
  } catch (e) {
    console.error('Weekly summary: Gemini failed, using template', e instanceof Error ? e.message : e)
    return { script: templateScript(f, name), model: 'template' }
  }
}

/** Build + store the summary for a week (replaces that week's if `force`). */
export async function generateWeeklySummary(db: SupabaseClient, opts: { week?: { start: string; end: string }; force?: boolean; by?: string | null; generatedBy: 'cron' | 'manual' }) {
  const week = opts.week ?? lastWeek()
  const { data: existing } = await db.from('weekly_summaries').select('id, week_start, notified_at').eq('week_start', week.start).maybeSingle()
  if (existing && !opts.force) return { summary: existing, created: false }

  const { data: owner } = await db.from('profiles').select('full_name').eq('role', 'owner').is('archived_at', null).limit(1).maybeSingle()
  const name = (owner?.full_name ?? '').trim().split(/\s+/)[0] || 'there'
  const facts = await weeklyFacts(db, week)
  const { script, model } = await writeScript(facts, name)
  const row = { week_start: week.start, week_end: week.end, script, facts, model, generated_by: opts.generatedBy, created_by: opts.by ?? null, created_at: new Date().toISOString() }
  const { data, error } = await db.from('weekly_summaries').upsert(row, { onConflict: 'week_start' }).select('id, week_start, week_end, script, model, created_at, notified_at').single()
  if (error) throw new Error(error.message)
  return { summary: data, created: true }
}
