import { ownStorageRef } from '@/lib/ownStorage'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { resolvePeriod, ALL_PERIODS, type ReportPeriod } from '@/lib/reportPeriods'
import { generateEmbedding, toVectorLiteral } from '@/lib/ai/embeddings'
import { PERIODS, resolveRange, inRange, rangeToTimestamps, lastMonths, dubaiToday, periodRange, type DateRange } from '@/lib/ai/dates'
import { rankMatches, normalize } from '@/lib/ai/fuzzy'
import { evaluate, convertCurrency, round2 } from '@/lib/ai/calc'
import { selectTasks, visibleTasks } from '@/lib/ai/taskAccess'
import { searchGuide } from '@/lib/ai/appGuide'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { salesInsights, salesInsightsDeclaration } from '@/lib/ai/salesInsights'
// ── Content engine tools (Content Studio) — own block, see lib/ai/contentEngineTools.ts ──
import { CONTENT_ENGINE_STATUS, CONTENT_ENGINE_TOOLS, contentEngineDeclarations, runContentEngineTool } from '@/lib/ai/contentEngineTools'
import { clientHealthTool, clientHealthDeclaration } from '@/lib/ai/growthTools'

export interface ToolContext {
  /** RLS-scoped client, authenticated as the caller — every read tool uses
   *  this, so a 'member' automatically only ever sees clients/projects/tasks
   *  they're actually assigned to. Never swap this for a service-role client. */
  db: SupabaseClient
  /** Service-role client — used only by the write tools, after the same
   *  permission check the matching API route does, and only once the user
   *  has pressed Confirm. */
  writeDb: SupabaseClient
  role: string
  userId: string
  user?: User
  /** Effective permissions (role defaults + per-user overrides). */
  perms: Set<string>
  /** True only when executing an action the user explicitly confirmed. */
  confirmed?: boolean
}

const MANAGERS = ['owner', 'admin', 'manager']
const isAdminRole = (role: string) => role === 'owner' || role === 'admin'
const isManager = (ctx: ToolContext) => MANAGERS.includes(ctx.role)
/** Owner/admin always pass; everyone else needs the effective permission (same rule as lib/apiAuth). */
const can = (ctx: ToolContext, ...anyOf: string[]) => isAdminRole(ctx.role) || anyOf.some(p => ctx.perms.has(p))
const canFinance = (ctx: ToolContext) => can(ctx, 'finance.read')
const NO_FINANCE = { error: 'permission_denied', message: 'This user does not have finance access, so money figures are not available to them. Say so plainly and do not estimate.' }

const today = () => dubaiToday()
const one = (v: any) => (Array.isArray(v) ? v[0] : v)
const num = (v: any) => Number(v ?? 0) || 0
const OPEN_INVOICE = ['sent', 'overdue', 'partially_paid']

// Gemini schema fragments
const PERIOD_PARAM = { type: 'string', enum: [...PERIODS], description: 'Named period in Dubai time. this_month = the whole calendar month. Ignored if start_date/end_date are given.' }
const START_PARAM = { type: 'string', description: 'Optional explicit start date YYYY-MM-DD (inclusive)' }
const END_PARAM = { type: 'string', description: 'Optional explicit end date YYYY-MM-DD (inclusive)' }

// ─── Lookups (all RLS-scoped through ctx.db) ───────────────────

type ClientRow = { id: string; company_name: string; contact_person?: string | null; status?: string | null }

/** Fuzzy client resolution over company name, contact person, and contacts. */
async function resolveClient(ctx: ToolContext, name: string): Promise<
  | { client: ClientRow; matched_on: string; score: number; alternatives: string[] }
  | { client: null; message: string; suggestions: string[] }
> {
  const q = String(name ?? '').trim()
  if (!q) return { client: null, message: 'No client name given', suggestions: [] }
  const [{ data: clients }, { data: contacts }] = await Promise.all([
    ctx.db.from('clients').select('id, company_name, contact_person, status').limit(2000),
    ctx.db.from('contacts').select('client_id, full_name').limit(5000),
  ])
  const contactsBy = new Map<string, string[]>()
  for (const c of (contacts ?? []) as any[]) {
    if (!c.client_id || !c.full_name) continue
    contactsBy.set(c.client_id, [...(contactsBy.get(c.client_id) ?? []), c.full_name])
  }
  const ranked = rankMatches(q, (clients ?? []) as ClientRow[], c => [c.company_name, c.contact_person, ...(contactsBy.get(c.id) ?? [])], 0.6)
  if (!ranked.length) {
    const near = rankMatches(q, (clients ?? []) as ClientRow[], c => [c.company_name, c.contact_person], 0.35).slice(0, 5)
    return { client: null, message: `No client matching "${q}" that this user can see.`, suggestions: near.map(r => r.item.company_name) }
  }
  const [top, ...rest] = ranked
  return {
    client: top.item,
    matched_on: top.matched_on,
    score: top.score,
    alternatives: rest.filter(r => r.score >= top.score - 0.08).slice(0, 4).map(r => `${r.item.company_name}${r.matched_on !== r.item.company_name ? ` (contact: ${r.matched_on})` : ''}`),
  }
}

async function resolvePerson(ctx: ToolContext, name: string): Promise<{ id: string; full_name: string } | null> {
  const q = String(name ?? '').trim()
  if (!q) return null
  if (/^(me|myself|i|my)$/i.test(q)) {
    const { data } = await ctx.db.from('profiles').select('id, full_name').eq('id', ctx.userId).maybeSingle()
    return { id: ctx.userId, full_name: data?.full_name ?? 'you' }
  }
  const { data } = await ctx.db.from('profiles').select('id, full_name, email, role').not('role', 'in', '(client,contractor)').limit(500)
  const ranked = rankMatches(q, (data ?? []) as any[], p => [p.full_name, p.email?.split('@')[0]], 0.6)
  return ranked[0] ? { id: ranked[0].item.id, full_name: ranked[0].item.full_name } : null
}

async function resolveProject(ctx: ToolContext, name: string, clientId?: string | null) {
  let q = ctx.db.from('projects').select('id, name, client_id, status').limit(1000)
  if (clientId) q = q.eq('client_id', clientId)
  const { data } = await q
  const ranked = rankMatches(String(name ?? ''), (data ?? []) as any[], p => [p.name], 0.6)
  return ranked[0]?.item as { id: string; name: string; client_id: string | null } | undefined
}

/** Shared "who/what is this about" resolution for the filter-style tools. */
async function resolveFilters(ctx: ToolContext, args: any) {
  const notes: string[] = []
  let client: ClientRow | null = null, project: { id: string; name: string } | null = null, person: { id: string; full_name: string } | null = null
  let clientMatch: any = null
  if (args.client_name) {
    const r = await resolveClient(ctx, args.client_name)
    if (!r.client) return { stop: { found: false, message: r.message, did_you_mean: r.suggestions } }
    client = r.client
    clientMatch = { name: r.client.company_name, matched_on: r.matched_on, ...(r.alternatives.length ? { other_possible_matches: r.alternatives } : {}) }
  }
  if (args.project_name) {
    const p = await resolveProject(ctx, args.project_name, client?.id)
    if (p) project = p; else notes.push(`project "${args.project_name}" not found — ignored`)
  }
  if (args.assignee_name) {
    const p = await resolvePerson(ctx, args.assignee_name)
    if (!p) return { stop: { found: false, message: `No teammate matching "${args.assignee_name}"` } }
    person = p
  }
  return { client, clientMatch, project, person, notes }
}

// ─── Work classification (long vs short video, etc.) ───────────

type Category = { label: string; keywords: string[] }

const PRESETS: Record<string, Category[]> = {
  video_formats: [
    { label: 'long video', keywords: ['long video', 'long form', 'longform', 'long-form', 'youtube', 'vlog', 'documentary', 'podcast', 'episode', 'brand film', 'corporate video', 'interview', 'explainer', 'long'] },
    { label: 'short video', keywords: ['reel', 'short video', 'short form', 'short-form', 'shorts', 'short', 'tiktok', 'story', 'stories', 'clip', 'teaser', 'snippet'] },
    { label: 'video (format unclear)', keywords: ['video', 'edit', 'montage', 'motion'] },
  ],
  content_types: [
    { label: 'video', keywords: ['video', 'reel', 'tiktok', 'shorts', 'youtube', 'vlog', 'clip', 'film', 'motion'] },
    { label: 'static post / design', keywords: ['post', 'design', 'carousel', 'static', 'banner', 'poster', 'graphic', 'flyer', 'thumbnail', 'creative'] },
    { label: 'story', keywords: ['story', 'stories'] },
    { label: 'copy / caption', keywords: ['caption', 'copy', 'script', 'blog', 'article'] },
    { label: 'photo shoot', keywords: ['shoot', 'photo', 'photography', 'photoshoot'] },
  ],
}

function classify(text: string, categories: Category[]): string | null {
  const hay = ` ${normalize(text)} `
  let best: string | null = null, bestHits = 0
  for (const c of categories) {
    let hits = 0
    for (const kw of c.keywords) {
      const k = normalize(kw)
      if (!k) continue
      if (hay.includes(` ${k} `) || hay.includes(` ${k}s `)) hits += k.includes(' ') ? 2 : 1 // phrases are stronger evidence
    }
    if (hits > bestHits) { best = c.label; bestHits = hits }
  }
  return best
}

// ─── Finance helper (unchanged maths from the dashboard) ───────

async function cashReceiptsFor(db: SupabaseClient, start: string | null, end: string | null) {
  let paymentQuery = db.from('invoice_payments').select('invoice_id, amount, payment_date, invoice:invoices(total, tax_amount, client:clients(company_name))')
  let legacyQuery = db.from('invoices').select('id, total, tax_amount, paid_date, client:clients(company_name), payments:invoice_payments(id)').eq('status', 'paid')
  if (start) { paymentQuery = paymentQuery.gte('payment_date', start); legacyQuery = legacyQuery.gte('paid_date', start) }
  if (end) { paymentQuery = paymentQuery.lte('payment_date', end); legacyQuery = legacyQuery.lte('paid_date', end) }
  const [payments, legacyInvoices] = await Promise.all([paymentQuery, legacyQuery])
  if (payments.error) throw payments.error
  if (legacyInvoices.error) throw legacyInvoices.error
  return [
    ...(payments.data ?? []).map((payment: any) => {
      const invoice = one(payment.invoice)
      const total = num(invoice?.total)
      const ratio = total > 0 ? Math.max(0, total - num(invoice?.tax_amount)) / total : 1
      return { amount: num(payment.amount) * ratio, client: one(invoice?.client)?.company_name ?? 'Unknown', date: payment.payment_date as string }
    }),
    ...(legacyInvoices.data ?? []).filter((invoice: any) => (invoice.payments?.length ?? 0) === 0).map((invoice: any) => ({
      amount: Math.max(0, num(invoice.total) - num(invoice.tax_amount)),
      client: one(invoice.client)?.company_name ?? 'Unknown',
      date: invoice.paid_date as string,
    })),
  ]
}

// ─── Gemini function declarations ──────────────────────────────
export const toolDeclarations = [
  // ── Clients & work ──
  {
    name: 'find_client',
    description: 'Look up ONE client by a forgiving name match — company name, contact person, or any contact\'s name ("Mr. Moise", "al noor", typos ok) — and get the full picture: status, contacts, projects, open/overdue task counts, this month\'s content, upcoming meetings, recent notes, contracts, and (finance users only) monthly retainer, outstanding balance, open invoices and the latest quotations with line items (often the agreed package, e.g. "40 short videos"). Use this first whenever a client is mentioned.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'Client company or contact name, partial/fuzzy ok' } }, required: ['name'] },
  },
  {
    name: 'count_work',
    description: 'Count and list work (tasks and/or content-approval items) for a client/project/person over a period, classified into categories you define — the tool to answer "how many long vs short videos have we done for X this month", "how many reels were approved last month", "how many posts did Sara finish this week". Returns per-category totals (done vs not done), status breakdowns, the matching item titles (so you can sanity-check the classification), and possible duplicates between a task and a content item for the same deliverable. Done = task status "done", or content approved by the client.',
    parameters: {
      type: 'object',
      properties: {
        client_name: { type: 'string' },
        project_name: { type: 'string' },
        assignee_name: { type: 'string', description: 'Teammate name, or "me"' },
        period: PERIOD_PARAM,
        start_date: START_PARAM,
        end_date: END_PARAM,
        date_basis: { type: 'string', enum: ['activity', 'completed', 'due', 'created'], description: 'Which date puts an item "in" the period. activity (default) = due, created or completed in the period. completed = only items finished in the period (use for "how many have we done/delivered this month").' },
        sources: { type: 'string', enum: ['both', 'tasks', 'content'], description: 'Default both' },
        preset: { type: 'string', enum: ['video_formats', 'content_types', 'none'], description: 'Built-in categories. video_formats = long video / short video (reel, tiktok, story…) / video (format unclear). content_types = video / static post / story / copy / shoot.' },
        categories: {
          type: 'array',
          description: 'Custom categories instead of a preset — each item gets the category whose keywords it matches most (title + description).',
          items: { type: 'object', properties: { label: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } } }, required: ['label', 'keywords'] },
        },
        query: { type: 'string', description: 'Optional text that must appear in the title/description' },
      },
    },
  },
  {
    name: 'list_tasks',
    description: 'Search tasks with filters and get counts + grouping. Use for "what\'s on my plate", "overdue tasks", "what is Sara working on", "tasks for client X due this week", "anything about the Ramadan shoot". Returns total matching, counts by status and by assignee, and up to `limit` tasks.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to find in the title/description' },
        client_name: { type: 'string' },
        project_name: { type: 'string' },
        assignee_name: { type: 'string', description: 'Teammate name, or "me" for the current user' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'review', 'done', 'open', 'any'], description: 'open = not done. Default open.' },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
        overdue_only: { type: 'boolean' },
        due_period: PERIOD_PARAM,
        due_start: START_PARAM,
        due_end: END_PARAM,
        limit: { type: 'number', description: 'Max tasks to list (default 25, max 100)' },
      },
    },
  },
  {
    name: 'list_projects',
    description: 'List projects with client, status, dates and task progress. Filter by client, status or text.',
    parameters: {
      type: 'object',
      properties: {
        client_name: { type: 'string' },
        query: { type: 'string' },
        status: { type: 'string', enum: ['active', 'completed', 'paused', 'cancelled', 'any'], description: 'Default any' },
      },
    },
  },
  {
    name: 'team_workload',
    description: 'Team workload: per person open tasks, overdue, due this week, in review, finished in the period, and hours logged this week. Managers see everyone; others only themselves. Use for "who is overloaded", "who has capacity", "how is the team doing".',
    parameters: { type: 'object', properties: { period: PERIOD_PARAM } },
  },
  {
    name: 'time_report',
    description: 'Hours tracked (time entries) for a period, grouped by person, client or project. Non-managers only see their own time.',
    parameters: {
      type: 'object',
      properties: {
        person_name: { type: 'string', description: 'Teammate name or "me"' },
        client_name: { type: 'string' },
        project_name: { type: 'string' },
        period: PERIOD_PARAM, start_date: START_PARAM, end_date: END_PARAM,
        group_by: { type: 'string', enum: ['person', 'client', 'project'], description: 'Default person' },
      },
    },
  },
  {
    name: 'list_meetings',
    description: 'Meetings on the calendar (with Google Meet links and attendees). Default the next 7 days. Use for "what meetings do I have", "when are we meeting client X".',
    parameters: {
      type: 'object',
      properties: {
        period: PERIOD_PARAM, start_date: START_PARAM, end_date: END_PARAM,
        client_name: { type: 'string' },
        mine_only: { type: 'boolean', description: 'Only meetings the current user organises or attends' },
        include_cancelled: { type: 'boolean' },
      },
    },
  },
  // ── Money (finance permission) ──
  {
    name: 'get_financials',
    description: 'Finance users only. Live summary for a period: cash COLLECTED (net of VAT, counted on the date received), outstanding balance (all-time), expenses, payroll (payroll users only), net result, active clients, overdue invoice count.',
    parameters: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ALL_PERIODS, description: 'this_week, this_month, last_month, this_quarter, this_year or all_time. Default this_month.' },
        start_date: START_PARAM, end_date: END_PARAM,
      },
    },
  },
  {
    name: 'finance_trend',
    description: 'Finance users only. Month-by-month revenue collected, amount invoiced, expenses and net for the last N months, with month-over-month change. Use for "compare this month with last month", "how are we trending", "best month this year".',
    parameters: { type: 'object', properties: { months: { type: 'number', description: 'How many months back including this one (default 6, max 24)' } } },
  },
  {
    name: 'expenses_breakdown',
    description: 'Finance users only. Expenses for a period grouped by category, client, or month, with totals and the largest items.',
    parameters: {
      type: 'object',
      properties: {
        period: PERIOD_PARAM, start_date: START_PARAM, end_date: END_PARAM,
        group_by: { type: 'string', enum: ['category', 'client', 'month'], description: 'Default category' },
        client_name: { type: 'string' },
        category: { type: 'string', enum: ['software', 'ads', 'freelancer', 'office', 'travel', 'other'] },
      },
    },
  },
  {
    name: 'list_invoices',
    description: 'Finance users only. Invoices with totals. status=outstanding (default) gives what clients still owe (sent/overdue/partially paid) — use for "who owes us", "what should I chase". Can filter by client and issue period.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['outstanding', 'overdue', 'draft', 'paid', 'any'] },
        client_name: { type: 'string' },
        issued_period: PERIOD_PARAM,
      },
    },
  },
  {
    name: 'top_clients_by_revenue',
    description: 'Finance users only. Rank clients by cash collected in a period ("highest paying clients", "who pays us the most").',
    parameters: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ALL_PERIODS, description: 'Defaults to this_month.' },
        limit: { type: 'number', description: 'How many clients, default 5' },
      },
    },
  },
  {
    name: 'get_client_statement',
    description: 'Finance users only. A client\'s account statement: total invoiced, paid, outstanding, and every invoice.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'Client name, fuzzy ok' } }, required: ['name'] },
  },
  // ── CRM ──
  {
    name: 'leads_pipeline',
    description: 'CRM users only. Pipeline stats: open leads and value by stage and by source, new leads in the period, won/lost in the period, win rate, overdue follow-ups, biggest open deals.',
    parameters: { type: 'object', properties: { period: PERIOD_PARAM } },
  },
  {
    name: 'search_leads',
    description: 'CRM users only. Search leads (prospects who are NOT yet clients). Not for existing clients — use find_client for those.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Company or contact name, fuzzy ok' },
        status: { type: 'string', enum: ['open', 'won', 'lost'], description: 'Default open' },
        stage_name: { type: 'string' },
        due_follow_ups_only: { type: 'boolean', description: 'Only leads whose follow-up is today or overdue' },
      },
    },
  },
  salesInsightsDeclaration,
  // ── Content engine (footage, what's working, seasons, competitors) ──
  ...contentEngineDeclarations,
  // ── Money & growth (lib/ai/growthTools.ts) ──
  clientHealthDeclaration,
  // ── Utilities ──
  {
    name: 'calculate',
    description: 'Exact arithmetic. ALWAYS use this for any sum, division, percentage, VAT, per-unit price, remaining quantity or comparison you state — never do maths in your head. Supports + - * / ^ ( ), % (15% = 0.15), and round(x, dp) floor ceil abs sqrt min max sum avg pow. Pass several labelled expressions at once.',
    parameters: {
      type: 'object',
      properties: {
        expressions: {
          type: 'array',
          items: { type: 'object', properties: { label: { type: 'string' }, expression: { type: 'string' } }, required: ['expression'] },
          description: 'e.g. [{label:"per video", expression:"2000 / (2 + 40)"}, {label:"5% VAT", expression:"2000 * 5%"}]',
        },
      },
      required: ['expressions'],
    },
  },
  {
    name: 'convert_currency',
    description: 'Convert an amount between currencies (AED, PKR, USD, GBP, INR, EUR, SAR…). AED↔USD uses the official peg; others use an indicative live rate unless the user gave a rate — always mention which.',
    parameters: {
      type: 'object',
      properties: {
        amount: { type: 'number' },
        from: { type: 'string', description: 'ISO code, e.g. AED' },
        to: { type: 'string', description: 'ISO code, e.g. PKR' },
        rate: { type: 'number', description: 'Optional: units of `to` per 1 `from`, if the user specified one' },
      },
      required: ['amount', 'from', 'to'],
    },
  },
  {
    name: 'app_guide',
    description: 'How-to and "where is…" help for Mesh Media Agency OS (website m3m.ae and the phone app): returns the right page, a deep link, and the exact buttons to press — limited to pages this user can open. Use for any "how do I…", "where can I…", "can I…" question about the app.',
    parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
  },
  {
    name: 'search_knowledge',
    description: 'Semantic search across clients, projects, tasks, client notes and published knowledge-base/SOP articles — for open-ended questions the structured tools don\'t answer ("what did we discuss with X about the rebrand", "our SOP for onboarding", "anything about the Ramadan campaign").',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  // ── Actions (prepared, then confirmed by the user in the UI) ──
  {
    name: 'create_task',
    description: 'Prepare a new task for the user to confirm (nothing is saved until they press Confirm). Resolve people/clients/projects by name. due_date must be absolute YYYY-MM-DD.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        due_date: { type: 'string', description: 'YYYY-MM-DD' },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
        client_name: { type: 'string' },
        project_name: { type: 'string' },
        assignee_name: { type: 'string', description: 'Teammate name or "me"' },
        visibility: { type: 'string', enum: ['private', 'managers', 'team'], description: 'Who can see it: private = only the person asking ("just for me", "personal"), managers = them + managers, team = everyone (default).' },
      },
      required: ['title'],
    },
  },
  {
    name: 'create_client',
    description: 'Prepare a new client record (status "lead") for the user to confirm.',
    parameters: {
      type: 'object',
      properties: { company_name: { type: 'string' }, email: { type: 'string' }, industry: { type: 'string' } },
      required: ['company_name'],
    },
  },
  {
    name: 'create_expense',
    description: 'Prepare a business expense for the user to confirm, e.g. "log 500 AED for Facebook ads today".',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        amount: { type: 'number', description: 'AED' },
        category: { type: 'string', enum: ['software', 'ads', 'freelancer', 'office', 'travel', 'other'] },
        date: { type: 'string', description: 'YYYY-MM-DD, defaults to today' },
        client_name: { type: 'string', description: 'Optional — if billable to a client' },
        vendor: { type: 'string', description: 'Optional — shop/supplier on the receipt' },
        vat_amount: { type: 'number', description: 'Optional — VAT in AED, only if shown on the receipt' },
        original_amount: { type: 'number', description: 'Optional — total in the receipt currency when it was not AED' },
        original_currency: { type: 'string', description: 'Optional — ISO code of the receipt currency, e.g. USD, PKR' },
      },
      required: ['description', 'amount'],
    },
  },
  {
    name: 'create_lead',
    description: 'Prepare a new CRM lead (prospect) for the user to confirm.',
    parameters: {
      type: 'object',
      properties: {
        company_name: { type: 'string' },
        contact_name: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        source: { type: 'string', enum: ['referral', 'instagram', 'website', 'cold_outreach', 'event', 'existing_network', 'other'] },
        estimated_value: { type: 'number', description: 'AED' },
        next_follow_up: { type: 'string', description: 'YYYY-MM-DD' },
        stage_name: { type: 'string' },
        assignee_name: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['company_name'],
    },
  },
  {
    name: 'create_invoice',
    description: 'Prepare a DRAFT invoice for the user to confirm, e.g. "invoice Mr. Mamoon 4000 for the Abu Dhabi bottled water shoot". The client is matched forgivingly (company OR contact name, typos OK). If the user mentions a quotation/reference, pass it as quotation_ref — its line items are reused when no items are given. Without items, one line is made from the reference and amount.',
    parameters: {
      type: 'object',
      properties: {
        client_name: { type: 'string', description: 'Company or contact name as the user said it — spelling can be rough' },
        amount: { type: 'number', description: 'AED before VAT, when the user gave one total' },
        items: { type: 'array', description: 'Optional line items', items: { type: 'object', properties: { description: { type: 'string' }, quantity: { type: 'number' }, unit_price: { type: 'number' } }, required: ['description', 'unit_price'] } },
        reference: { type: 'string', description: 'Project / reference / subject, e.g. "Abu Dhabi bottled water"' },
        quotation_ref: { type: 'string', description: 'Optional — quotation number or subject the invoice is based on' },
        due_in_days: { type: 'number', description: 'Default 14' },
        vat: { type: 'boolean', description: 'Add 5% VAT. Default: same as this client\'s last invoice' },
        notes: { type: 'string' },
      },
      required: ['client_name'],
    },
  },
  {
    name: 'create_quotation',
    description: 'Prepare a DRAFT quotation for the user to confirm. Turn the user\'s rough points into a detailed, professional quote: clear subject, well-written line items (deliverables, quantities, what each includes), and a scope/notes paragraph — but never invent prices: use the amounts the user gave (split a total sensibly across items only if they asked for one total), otherwise their usual package prices from past quotations (look them up first), otherwise ask. Client matched forgivingly; if it is a new prospect, say so.',
    parameters: {
      type: 'object',
      properties: {
        client_name: { type: 'string' },
        subject: { type: 'string', description: 'Short title, e.g. "Monthly social media package — January"' },
        items: { type: 'array', items: { type: 'object', properties: { description: { type: 'string', description: 'Detailed: deliverable + what it includes' }, quantity: { type: 'number' }, unit_price: { type: 'number', description: 'AED' } }, required: ['description', 'unit_price'] } },
        scope: { type: 'string', description: 'Scope & deliverables paragraph written from the user\'s points' },
        valid_days: { type: 'number', description: 'Default 14' },
        vat: { type: 'boolean' },
      },
      required: ['client_name', 'items'],
    },
  },
  {
    name: 'log_lead_activity',
    description: 'Prepare a note/call/meeting/email/WhatsApp entry on a lead\'s timeline for the user to confirm.',
    parameters: {
      type: 'object',
      properties: {
        lead_name: { type: 'string' },
        type: { type: 'string', enum: ['note', 'call', 'meeting', 'email', 'whatsapp'] },
        note: { type: 'string' },
      },
      required: ['lead_name', 'note'],
    },
  },
]

// Tools that change data — never run without the user's explicit confirmation.
export const WRITE_TOOLS = ['create_task', 'create_client', 'create_expense', 'create_lead', 'log_lead_activity', 'create_invoice', 'create_quotation']

/** Short "Looking up…" status line for the streaming UI. */
export const TOOL_STATUS: Record<string, string> = {
  create_invoice: 'Preparing the invoice…',
  create_quotation: 'Writing the quotation…',
  find_client: 'Looking up the client…',
  count_work: 'Counting the work…',
  list_tasks: 'Checking tasks…',
  list_projects: 'Checking projects…',
  team_workload: 'Checking team workload…',
  time_report: 'Adding up hours…',
  list_meetings: 'Checking the calendar…',
  get_financials: 'Pulling the numbers…',
  finance_trend: 'Comparing months…',
  expenses_breakdown: 'Breaking down expenses…',
  list_invoices: 'Checking invoices…',
  top_clients_by_revenue: 'Ranking clients…',
  get_client_statement: 'Building the statement…',
  leads_pipeline: 'Reading the pipeline…',
  search_leads: 'Searching leads…',
  ads_and_sales_insights: 'Checking ads and lead quality…',
  client_health: 'Checking client health…',
  calculate: 'Calculating…',
  convert_currency: 'Converting currency…',
  app_guide: 'Finding the right page…',
  search_knowledge: 'Searching notes and SOPs…',
  // Content engine
  ...CONTENT_ENGINE_STATUS,
}

// ─── Executors ─────────────────────────────────────────────────
export async function executeTool(name: string, args: any, ctx: ToolContext): Promise<any> {
  try {
    return await run(name, args ?? {}, ctx)
  } catch (e: any) {
    return { error: e?.message ?? String(e) }
  }
}

async function run(name: string, args: any, ctx: ToolContext): Promise<any> {
  const { db } = ctx
  switch (name) {
    // ── Clients & work ────────────────────────────────────────
    case 'find_client': {
      const r = await resolveClient(ctx, args.name)
      if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
      const c = r.client
      const month = periodRange('this_month')
      const monthTs = rangeToTimestamps(month)
      const next30 = new Date(Date.now() + 30 * 86400_000).toISOString()
      const finance = canFinance(ctx)

      const [{ data: full }, { data: contacts }, { data: projects }, taskRes, { data: content }, { data: meetings }, { data: notes }, { data: contracts }] = await Promise.all([
        db.from('clients').select('*').eq('id', c.id).maybeSingle(),
        db.from('contacts').select('full_name, email, phone, role, is_primary').eq('client_id', c.id).limit(10),
        db.from('projects').select('name, status, start_date, end_date').eq('client_id', c.id).order('created_at', { ascending: false }).limit(15),
        selectTasks(db, 'title, status, due_date, updated_at', q => q.eq('client_id', c.id).limit(1000)),
        db.from('content_items').select('title, status, created_at').eq('client_id', c.id).gte('created_at', monthTs.from!).limit(500),
        db.from('meetings').select('title, start_time, status, meet_link').eq('client_id', c.id).gte('start_time', new Date().toISOString()).lte('start_time', next30).neq('status', 'cancelled').order('start_time').limit(5),
        db.from('client_notes').select('content, created_at').eq('client_id', c.id).order('created_at', { ascending: false }).limit(3),
        db.from('contracts').select('title, status, value, start_date, end_date').eq('client_id', c.id).order('created_at', { ascending: false }).limit(5),
      ])
      const tasks = visibleTasks(taskRes.data, ctx.userId, ctx.role)
      const open = tasks.filter(t => t.status !== 'done')
      const contentByStatus: Record<string, number> = {}
      for (const ci of (content ?? []) as any[]) contentByStatus[ci.status] = (contentByStatus[ci.status] ?? 0) + 1

      const out: any = {
        found: true,
        company_name: c.company_name,
        matched_on: r.matched_on !== c.company_name ? `contact "${r.matched_on}"` : 'company name',
        ...(r.alternatives.length ? { other_possible_matches: r.alternatives } : {}),
        status: full?.status, industry: full?.industry, email: full?.email, phone: full?.phone,
        contact_person: full?.contact_person, website: full?.website,
        link: `/clients/${c.id}`,
        contacts: contacts ?? [],
        projects: projects ?? [],
        tasks: {
          open: open.length,
          overdue: open.filter(t => t.due_date && t.due_date < today()).length,
          done_this_month: tasks.filter(t => t.status === 'done' && inRange(t.updated_at, month)).length,
          next_due: open.filter(t => t.due_date).sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 5).map(t => ({ title: t.title, due: t.due_date, status: t.status })),
        },
        content_this_month_by_status: contentByStatus,
        upcoming_meetings: (meetings ?? []).map((m: any) => ({ title: m.title, start: fmtDubai(m.start_time), meet_link: m.meet_link })),
        recent_notes: (notes ?? []).map((n: any) => ({ date: n.created_at?.slice(0, 10), note: String(n.content).slice(0, 300) })),
        contracts: (contracts ?? []).map((k: any) => ({ title: k.title, status: k.status, start: k.start_date, end: k.end_date, ...(finance ? { value_aed: k.value } : {}) })),
      }
      if (finance) {
        const [{ data: invoices }, { data: quotes }] = await Promise.all([
          db.from('invoices').select('invoice_number, status, total, amount_paid, issue_date, due_date').eq('client_id', c.id).order('issue_date', { ascending: false }).limit(50),
          db.from('quotations').select('quote_number, status, subject, total, issue_date, items:quotation_items(description, quantity, unit_price, amount, sort_order)').eq('client_id', c.id).order('issue_date', { ascending: false }).limit(3),
        ])
        const openInv = (invoices ?? []).filter((i: any) => OPEN_INVOICE.includes(i.status))
        out.monthly_retainer_aed = full?.monthly_retainer ?? null
        out.auto_invoice_retainer = full?.auto_invoice_retainer ?? false
        out.outstanding_balance_aed = round2(openInv.reduce((s: number, i: any) => s + num(i.total) - num(i.amount_paid), 0))
        out.open_invoices = openInv.map((i: any) => ({ number: i.invoice_number, status: i.status, total: i.total, paid: i.amount_paid ?? 0, due: i.due_date }))
        out.latest_quotations = (quotes ?? []).map((q: any) => ({
          number: q.quote_number, status: q.status, subject: q.subject, total_aed: q.total, issued: q.issue_date,
          line_items: ((q.items ?? []) as any[]).sort((a, b) => a.sort_order - b.sort_order).map(i => ({ description: i.description, qty: i.quantity, unit_price: i.unit_price, amount: i.amount })),
        }))
      } else {
        out.money = 'hidden — this user has no finance access'
      }
      return out
    }

    case 'count_work': {
      const f = await resolveFilters(ctx, args)
      if ('stop' in f) return f.stop
      const range = resolveRange(args, 'this_month')
      const basis: 'activity' | 'completed' | 'due' | 'created' = ['activity', 'completed', 'due', 'created'].includes(args.date_basis) ? args.date_basis : 'activity'
      const sources = ['tasks', 'content'].includes(args.sources) ? args.sources : 'both'
      const categories: Category[] = Array.isArray(args.categories) && args.categories.length
        ? args.categories.filter((c: any) => c?.label && Array.isArray(c.keywords)).slice(0, 12)
        : PRESETS[args.preset] ?? []
      const query = args.query ? normalize(args.query) : ''
      const ts = rangeToTimestamps(range)

      type Item = { source: 'task' | 'content'; title: string; status: string; done: boolean; date: string | null; assignee?: string | null; category?: string | null; text: string }
      const items: Item[] = []

      if (sources !== 'content') {
        const res = await selectTasks(db, 'title, description, status, due_date, created_at, updated_at, client_id, project_id, assignee:profiles!tasks_assigned_to_fkey(full_name)', q => {
          let x = q
          if (f.client) x = x.eq('client_id', f.client.id)
          if (f.project) x = x.eq('project_id', f.project.id)
          if (f.person) x = x.eq('assigned_to', f.person.id)
          // Coarse pre-filter: anything touched/due/created since the range start.
          if (ts.from) x = x.or(`updated_at.gte."${ts.from}",created_at.gte."${ts.from}",due_date.gte.${range.start}`)
          return x.limit(3000)
        })
        if (res.error) return { error: res.error.message }
        for (const t of visibleTasks(res.data, ctx.userId, ctx.role)) {
          const done = t.status === 'done'
          const inP =
            basis === 'completed' ? done && inRange(t.updated_at, range)
            : basis === 'due' ? inRange(t.due_date, range)
            : basis === 'created' ? inRange(t.created_at, range)
            : inRange(t.due_date, range) || inRange(t.created_at, range) || (done && inRange(t.updated_at, range))
          if (!inP) continue
          items.push({
            source: 'task', title: t.title, status: t.status, done,
            date: done ? String(t.updated_at).slice(0, 10) : t.due_date ?? String(t.created_at).slice(0, 10),
            assignee: one(t.assignee)?.full_name ?? null, text: `${t.title} ${t.description ?? ''}`,
          })
        }
      }

      if (sources !== 'tasks') {
        let q = db.from('content_items').select('title, description, status, created_at, manager_decided_at, client_decided_at, created_by, creator:profiles!content_items_created_by_fkey(full_name)')
        if (f.client) q = q.eq('client_id', f.client.id)
        if (f.project) q = q.eq('project_id', f.project.id)
        if (f.person) q = q.eq('created_by', f.person.id)
        if (ts.from) q = q.or(`created_at.gte."${ts.from}",manager_decided_at.gte."${ts.from}",client_decided_at.gte."${ts.from}"`)
        let { data, error } = await q.limit(3000)
        if (error && /creator|relationship/i.test(error.message)) {
          // FK name guess failed — retry without the creator join.
          let q2 = db.from('content_items').select('title, description, status, created_at, manager_decided_at, client_decided_at, created_by')
          if (f.client) q2 = q2.eq('client_id', f.client.id)
          if (f.project) q2 = q2.eq('project_id', f.project.id)
          if (f.person) q2 = q2.eq('created_by', f.person.id)
          if (ts.from) q2 = q2.or(`created_at.gte."${ts.from}",manager_decided_at.gte."${ts.from}",client_decided_at.gte."${ts.from}"`)
          ;({ data, error } = await q2.limit(3000) as any)
        }
        if (error) return { error: error.message }
        for (const ci of (data ?? []) as any[]) {
          const done = ci.status === 'client_approved'
          const deliveredAt = ci.client_decided_at ?? ci.manager_decided_at
          const inP =
            basis === 'completed' ? done && inRange(ci.client_decided_at, range)
            : basis === 'created' || basis === 'due' ? inRange(ci.created_at, range)
            : inRange(ci.created_at, range) || inRange(ci.manager_decided_at, range) || inRange(ci.client_decided_at, range)
          if (!inP) continue
          items.push({
            source: 'content', title: ci.title, status: ci.status, done,
            date: String(deliveredAt ?? ci.created_at).slice(0, 10),
            assignee: one(ci.creator)?.full_name ?? null, text: `${ci.title} ${ci.description ?? ''}`,
          })
        }
      }

      const filtered = query ? items.filter(i => normalize(i.text).includes(query)) : items
      for (const i of filtered) i.category = categories.length ? classify(i.text, categories) : null

      const summarize = (list: Item[]) => {
        const by_status: Record<string, number> = {}
        for (const i of list) by_status[i.status] = (by_status[i.status] ?? 0) + 1
        return { total: list.length, done: list.filter(i => i.done).length, not_done: list.filter(i => !i.done).length, by_status }
      }
      // Same deliverable logged as a task AND a content item?
      const taskTitles = new Set(filtered.filter(i => i.source === 'task').map(i => normalize(i.title)))
      const dupes = filtered.filter(i => i.source === 'content' && taskTitles.has(normalize(i.title))).map(i => i.title)

      const out: any = {
        scope: {
          client: f.clientMatch ?? 'all clients this user can see',
          project: f.project?.name, person: f.person?.full_name,
          period: range.label, from: range.start, to: range.end, date_basis: basis, sources,
        },
        tasks: summarize(filtered.filter(i => i.source === 'task')),
        content_items: summarize(filtered.filter(i => i.source === 'content')),
        notes: [
          ...f.notes,
          'Task completion date = the task\'s last update (no separate completed-at field). Content counts as done when the client approved it.',
          ...(dupes.length ? [`${dupes.length} item(s) appear both as a task and a content item (same title) — avoid double counting: ${dupes.slice(0, 8).join('; ')}`] : []),
        ],
      }
      if (categories.length) {
        out.by_category = [...categories.map(c => c.label), 'uncategorized'].map(label => {
          const list = filtered.filter(i => (i.category ?? 'uncategorized') === label)
          return { category: label, ...summarize(list), titles: list.slice(0, 25).map(i => `${i.done ? '✓' : '○'} ${i.title} [${i.source}, ${i.status}]`) }
        }).filter(c => c.total > 0 || c.category !== 'uncategorized')
      }
      out.items = filtered.slice(0, 60).map(({ text: _t, ...rest }) => rest)
      if (filtered.length > 60) out.items_truncated = filtered.length - 60
      return out
    }

    case 'list_tasks': {
      const f = await resolveFilters(ctx, args)
      if ('stop' in f) return f.stop
      const status = args.status ?? 'open'
      const due = (args.due_period || args.due_start || args.due_end) ? resolveRange({ period: args.due_period, start_date: args.due_start, end_date: args.due_end }) : null
      const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100)
      const res = await selectTasks(db, 'id, title, description, status, priority, due_date, updated_at, assignee:profiles!tasks_assigned_to_fkey(full_name), client:clients(company_name), project:projects(name)', q => {
        let x = q
        if (f.client) x = x.eq('client_id', f.client.id)
        if (f.project) x = x.eq('project_id', f.project.id)
        if (f.person) x = x.eq('assigned_to', f.person.id)
        if (['todo', 'in_progress', 'review', 'done'].includes(status)) x = x.eq('status', status)
        else if (status === 'open') x = x.neq('status', 'done')
        if (args.priority) x = x.eq('priority', args.priority)
        if (args.overdue_only) x = x.lt('due_date', today()).neq('status', 'done')
        if (due?.start) x = x.gte('due_date', due.start)
        if (due?.end) x = x.lte('due_date', due.end)
        return x.order('due_date', { ascending: true, nullsFirst: false }).limit(1000)
      })
      if (res.error) return { error: res.error.message }
      let rows = visibleTasks(res.data, ctx.userId, ctx.role)
      if (args.query) {
        const n = normalize(args.query)
        rows = rows.filter(t => normalize(`${t.title} ${t.description ?? ''}`).includes(n))
      }
      const by_status: Record<string, number> = {}, by_assignee: Record<string, number> = {}
      for (const t of rows) {
        by_status[t.status] = (by_status[t.status] ?? 0) + 1
        const a = one(t.assignee)?.full_name ?? 'Unassigned'
        by_assignee[a] = (by_assignee[a] ?? 0) + 1
      }
      return {
        filters: { client: f.clientMatch?.name, project: f.project?.name, assignee: f.person?.full_name, status, due: due?.label, query: args.query },
        total_matching: rows.length,
        overdue: rows.filter(t => t.status !== 'done' && t.due_date && t.due_date < today()).length,
        by_status, by_assignee,
        tasks: rows.slice(0, limit).map(t => ({
          title: t.title, status: t.status, priority: t.priority, due_date: t.due_date,
          assignee: one(t.assignee)?.full_name ?? 'Unassigned', client: one(t.client)?.company_name ?? null,
          project: one(t.project)?.name ?? null, link: `/tasks?q=${encodeURIComponent(String(t.title).slice(0, 40))}`,
        })),
        ...(f.notes.length ? { notes: f.notes } : {}),
      }
    }

    case 'list_projects': {
      let clientId: string | null = null
      if (args.client_name) {
        const r = await resolveClient(ctx, args.client_name)
        if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
        clientId = r.client.id
      }
      let q = db.from('projects').select('id, name, status, start_date, end_date, client:clients(company_name)')
      if (clientId) q = q.eq('client_id', clientId)
      if (args.status && args.status !== 'any') q = q.eq('status', args.status)
      const { data, error } = await q.order('created_at', { ascending: false }).limit(200)
      if (error) return { error: error.message }
      let projects = (data ?? []) as any[]
      if (args.query) { const n = normalize(args.query); projects = projects.filter(p => normalize(p.name).includes(n)) }
      projects = projects.slice(0, 40)
      const ids = projects.map(p => p.id)
      const taskRes = ids.length ? await selectTasks(db, 'project_id, status', x => x.in('project_id', ids).limit(5000)) : { data: [] as any[] }
      const tasks = visibleTasks(taskRes.data, ctx.userId, ctx.role)
      return {
        total: projects.length,
        projects: projects.map(p => {
          const ts = tasks.filter(t => t.project_id === p.id)
          const done = ts.filter(t => t.status === 'done').length
          return {
            name: p.name, status: p.status, client: one(p.client)?.company_name ?? 'Internal', start: p.start_date, end: p.end_date,
            progress_percent: ts.length ? Math.round((done / ts.length) * 100) : 0, open_tasks: ts.length - done, link: `/projects/${p.id}`,
          }
        }),
      }
    }

    case 'team_workload': {
      const range = resolveRange(args, 'this_month')
      const week = periodRange('this_week')
      const manager = isManager(ctx)
      const { data: staff } = manager
        ? await db.from('profiles').select('id, full_name, role, archived_at').not('role', 'in', '(client,contractor)').order('full_name')
        : await db.from('profiles').select('id, full_name, role, archived_at').eq('id', ctx.userId)
      const people = ((staff ?? []) as any[]).filter(p => !p.archived_at)
      const taskRes = await selectTasks(db, 'status, due_date, updated_at', q => (manager ? q : q.eq('assigned_to', ctx.userId)).limit(10000))
      const tasks = visibleTasks(taskRes.data, ctx.userId, ctx.role)
      let tq = db.from('time_entries').select('user_id, minutes').gte('entry_date', week.start!).not('ended_at', 'is', null)
      if (!manager) tq = tq.eq('user_id', ctx.userId)
      const { data: times } = await tq.limit(10000)
      const t = today()
      const rows = people.map(p => {
        const mine = tasks.filter(x => x.assigned_to === p.id)
        const open = mine.filter(x => x.status !== 'done')
        const mins = ((times ?? []) as any[]).filter(e => e.user_id === p.id).reduce((s, e) => s + num(e.minutes), 0)
        return {
          name: p.full_name, role: p.role,
          open_tasks: open.length,
          overdue: open.filter(x => x.due_date && x.due_date < t).length,
          due_this_week: open.filter(x => inRange(x.due_date, week)).length,
          in_review: open.filter(x => x.status === 'review').length,
          finished_in_period: mine.filter(x => x.status === 'done' && inRange(x.updated_at, range)).length,
          hours_this_week: round2(mins / 60),
        }
      }).sort((a, b) => b.open_tasks - a.open_tasks)
      return {
        scope: manager ? 'whole team' : 'only you (managers see the whole team)',
        period_for_finished: range.label,
        unassigned_open_tasks: manager ? tasks.filter(x => !x.assigned_to && x.status !== 'done').length : undefined,
        people: rows,
      }
    }

    case 'time_report': {
      const range = resolveRange(args, 'this_week')
      const notes: string[] = []
      let personId: string | null = null
      if (args.person_name) {
        const p = await resolvePerson(ctx, args.person_name)
        if (!p) return { found: false, message: `No teammate matching "${args.person_name}"` }
        personId = p.id
        if (p.id !== ctx.userId && !isManager(ctx)) return { error: 'permission_denied', message: 'Only managers can see other people\'s time.' }
      } else if (!isManager(ctx)) personId = ctx.userId
      let clientId: string | null = null
      if (args.client_name) {
        const r = await resolveClient(ctx, args.client_name)
        if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
        clientId = r.client.id
      }
      let projectId: string | null = null
      if (args.project_name) {
        const p = await resolveProject(ctx, args.project_name, clientId)
        if (p) projectId = p.id; else notes.push(`project "${args.project_name}" not found — ignored`)
      }
      let q = db.from('time_entries').select('minutes, billable, entry_date, user:profiles(full_name), client:clients(company_name), project:projects(name)').not('ended_at', 'is', null)
      if (range.start) q = q.gte('entry_date', range.start)
      if (range.end) q = q.lte('entry_date', range.end)
      if (personId) q = q.eq('user_id', personId)
      if (clientId) q = q.eq('client_id', clientId)
      if (projectId) q = q.eq('project_id', projectId)
      const { data, error } = await q.limit(10000)
      if (error) return { error: error.message }
      const groupBy = ['client', 'project'].includes(args.group_by) ? args.group_by : 'person'
      const groups: Record<string, number> = {}
      let total = 0, billable = 0
      for (const e of (data ?? []) as any[]) {
        const key = groupBy === 'client' ? one(e.client)?.company_name ?? 'No client' : groupBy === 'project' ? one(e.project)?.name ?? 'No project' : one(e.user)?.full_name ?? 'Unknown'
        groups[key] = (groups[key] ?? 0) + num(e.minutes)
        total += num(e.minutes)
        if (e.billable) billable += num(e.minutes)
      }
      return {
        period: range.label, from: range.start, to: range.end,
        total_hours: round2(total / 60), billable_hours: round2(billable / 60),
        by: groupBy,
        groups: Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([k, m]) => ({ [groupBy]: k, hours: round2(m / 60) })),
        ...(notes.length ? { notes } : {}),
      }
    }

    case 'list_meetings': {
      const range = resolveRange(args, 'next_7_days')
      const ts = rangeToTimestamps(range)
      let clientId: string | null = null
      if (args.client_name) {
        const r = await resolveClient(ctx, args.client_name)
        if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
        clientId = r.client.id
      }
      let q = db.from('meetings').select('id, title, start_time, end_time, status, meet_link, organizer_id, client:clients(company_name), attendees:meeting_attendees(name, user_id, response_status)')
      if (ts.from) q = q.gte('start_time', ts.from)
      if (ts.to) q = q.lte('start_time', ts.to)
      if (clientId) q = q.eq('client_id', clientId)
      if (!args.include_cancelled) q = q.neq('status', 'cancelled')
      const { data, error } = await q.order('start_time').limit(100)
      if (error) return { error: error.message }
      let rows = (data ?? []) as any[]
      if (args.mine_only) rows = rows.filter(m => m.organizer_id === ctx.userId || (m.attendees ?? []).some((a: any) => a.user_id === ctx.userId))
      return {
        period: range.label, total: rows.length,
        meetings: rows.map(m => ({
          title: m.title, start: fmtDubai(m.start_time), end: fmtDubai(m.end_time), status: m.status,
          client: one(m.client)?.company_name ?? null, meet_link: m.meet_link,
          attendees: (m.attendees ?? []).map((a: any) => `${a.name}${a.response_status !== 'pending' ? ` (${a.response_status})` : ''}`),
          link: '/meetings',
        })),
      }
    }

    // ── Money ─────────────────────────────────────────────────
    case 'get_financials': {
      if (!canFinance(ctx)) return NO_FINANCE
      const period: ReportPeriod = ALL_PERIODS.includes(args.period) ? args.period : 'this_month'
      const custom = args.start_date || args.end_date ? resolveRange(args) : null
      const { start, end } = custom ?? resolvePeriod(period)
      const payrollOk = can(ctx, 'payroll.read', 'payroll.write')

      // Automatic salary expenses (source 'salary') are payroll — never count pay twice.
      const expensesBetween = (cols: string) => {
        let q = db.from('expenses').select(cols)
        if (start) q = q.gte('date', start)
        if (end) q = q.lte('date', end)
        return q
      }
      const expenseQuery = expensesBetween('amount, source, source_key')
        // Before the ads/finance migration there's no `source` column.
        .then((r: any) => (r.error?.code === '42703' ? expensesBetween('amount') : r))
      let payrollQuery = db.from('salary_payments').select('salary_id, period, payment_date, amount, salary:salaries(currency)')
      if (start) payrollQuery = payrollQuery.gte('payment_date', start)
      if (end) payrollQuery = payrollQuery.lte('payment_date', end)

      const [receipts, { data: allInvoices }, { data: clients }, { data: expenses }, payroll] = await Promise.all([
        cashReceiptsFor(db, start, end),
        db.from('invoices').select('status, total, amount_paid'),
        db.from('clients').select('status'),
        expenseQuery,
        payrollOk ? payrollQuery : Promise.resolve({ data: [] as any[] }),
      ])
      const paid = receipts.reduce((s, r) => s + r.amount, 0)
      const outstanding = (allInvoices ?? []).filter((i: any) => OPEN_INVOICE.includes(i.status)).reduce((s, i: any) => s + num(i.total) - num(i.amount_paid), 0)
      const salaryExpenses = ((expenses ?? []) as any[]).filter((e) => e.source === 'salary')
      const booked = new Set(salaryExpenses.map((e) => e.source_key))
      const totalExp = ((expenses ?? []) as any[]).filter((e) => e.source !== 'salary').reduce((s, e) => s + num(e.amount), 0)
      // AED payroll = converted salary expenses (PKR etc.) + AED pay not yet booked as an expense.
      const payrollAED = salaryExpenses.reduce((s, e) => s + num(e.amount), 0)
        + ((payroll.data ?? []) as any[]).filter((p) => (one(p.salary)?.currency ?? 'AED') === 'AED'
          && !booked.has(`salary:${p.salary_id}:${p.period ?? String(p.payment_date).slice(0, 7)}`))
          .reduce((s, p) => s + num(p.amount), 0)
      const payrollByCurrency = ((payroll.data ?? []) as any[]).reduce<Record<string, number>>((acc, p) => {
        const cur = one(p.salary)?.currency ?? 'AED'
        acc[cur] = (acc[cur] ?? 0) + num(p.amount)
        return acc
      }, {})
      return {
        period: custom?.label ?? period, from: start, to: end,
        revenue_collected_net_of_vat: round2(paid),
        outstanding_all_time: round2(outstanding),
        expenses_in_period: round2(totalExp),
        ...(payrollOk
          ? { payroll_paid_in_period: payrollByCurrency, payroll_paid_aed_equivalent: round2(payrollAED), net_cash_result_aed: round2(paid - totalExp - payrollAED) }
          : { net_cash_result_aed_before_payroll: round2(paid - totalExp), payroll: 'hidden — no payroll access' }),
        active_clients: (clients ?? []).filter((c: any) => c.status === 'active').length,
        overdue_invoices: (allInvoices ?? []).filter((i: any) => i.status === 'overdue').length,
        currency: 'AED',
        link: '/finance',
      }
    }

    case 'finance_trend': {
      if (!canFinance(ctx)) return NO_FINANCE
      const months = lastMonths(Math.min(Math.max(Number(args.months) || 6, 2), 24))
      const start = months[0].start, end = months[months.length - 1].end
      const [receipts, { data: invoices }, { data: expenses }] = await Promise.all([
        cashReceiptsFor(db, start, end),
        db.from('invoices').select('subtotal, issue_date, status').gte('issue_date', start).lte('issue_date', end).neq('status', 'cancelled'),
        db.from('expenses').select('amount, date').gte('date', start).lte('date', end),
      ])
      const rows = months.map(m => {
        const revenue = receipts.filter(r => r.date?.slice(0, 7) === m.key).reduce((s, r) => s + r.amount, 0)
        const invoiced = ((invoices ?? []) as any[]).filter(i => i.issue_date?.slice(0, 7) === m.key && i.status !== 'draft').reduce((s, i) => s + num(i.subtotal), 0)
        const exp = ((expenses ?? []) as any[]).filter(e => e.date?.slice(0, 7) === m.key).reduce((s, e) => s + num(e.amount), 0)
        return { month: m.label, revenue_collected: round2(revenue), invoiced_ex_vat: round2(invoiced), expenses: round2(exp), net: round2(revenue - exp) }
      })
      const pct = (a: number, b: number) => (b ? round2(((a - b) / Math.abs(b)) * 100) : null)
      const last = rows[rows.length - 1], prev = rows[rows.length - 2]
      return {
        currency: 'AED', note: 'Current month is month-to-date. Revenue is cash collected net of VAT; payroll not included.',
        months: rows,
        current_vs_previous_month_percent: { revenue: pct(last.revenue_collected, prev.revenue_collected), expenses: pct(last.expenses, prev.expenses), net: pct(last.net, prev.net) },
        best_revenue_month: [...rows].sort((a, b) => b.revenue_collected - a.revenue_collected)[0]?.month,
      }
    }

    case 'expenses_breakdown': {
      if (!canFinance(ctx)) return NO_FINANCE
      const range = resolveRange(args, 'this_month')
      let clientId: string | null = null
      if (args.client_name) {
        const r = await resolveClient(ctx, args.client_name)
        if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
        clientId = r.client.id
      }
      let q = db.from('expenses').select('description, amount, category, date, client:clients(company_name)')
      if (range.start) q = q.gte('date', range.start)
      if (range.end) q = q.lte('date', range.end)
      if (clientId) q = q.eq('client_id', clientId)
      if (args.category) q = q.eq('category', args.category)
      const { data, error } = await q.limit(10000)
      if (error) return { error: error.message }
      const rows = (data ?? []) as any[]
      const groupBy = ['client', 'month'].includes(args.group_by) ? args.group_by : 'category'
      const groups: Record<string, { total: number; count: number }> = {}
      for (const e of rows) {
        const key = groupBy === 'client' ? one(e.client)?.company_name ?? 'Not billable to a client' : groupBy === 'month' ? String(e.date).slice(0, 7) : e.category
        groups[key] = groups[key] ?? { total: 0, count: 0 }
        groups[key].total += num(e.amount)
        groups[key].count++
      }
      const total = rows.reduce((s, e) => s + num(e.amount), 0)
      return {
        period: range.label, from: range.start, to: range.end, currency: 'AED',
        total: round2(total), count: rows.length, by: groupBy,
        groups: Object.entries(groups).sort((a, b) => b[1].total - a[1].total).map(([k, v]) => ({ [groupBy]: k, total: round2(v.total), count: v.count, share_percent: total ? round2((v.total / total) * 100) : 0 })),
        largest: [...rows].sort((a, b) => num(b.amount) - num(a.amount)).slice(0, 5).map(e => ({ description: e.description, amount: num(e.amount), date: e.date, category: e.category })),
        link: '/finance/expenses',
      }
    }

    case 'list_invoices': {
      if (!canFinance(ctx)) return NO_FINANCE
      const status = args.status ?? 'outstanding'
      let clientId: string | null = null
      if (args.client_name) {
        const r = await resolveClient(ctx, args.client_name)
        if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
        clientId = r.client.id
      }
      let q = db.from('invoices').select('invoice_number, status, total, amount_paid, issue_date, due_date, client:clients(company_name)')
      if (status === 'outstanding') q = q.in('status', OPEN_INVOICE)
      else if (status !== 'any') q = q.eq('status', status)
      if (clientId) q = q.eq('client_id', clientId)
      if (args.issued_period) {
        const r = resolveRange({ period: args.issued_period })
        if (r.start) q = q.gte('issue_date', r.start)
        if (r.end) q = q.lte('issue_date', r.end)
      }
      const { data, error } = await q.order('due_date', { ascending: true }).limit(500)
      if (error) return { error: error.message }
      const t = today()
      const rows = ((data ?? []) as any[]).map(i => {
        const balance = num(i.total) - num(i.amount_paid)
        return {
          invoice_number: i.invoice_number, client: one(i.client)?.company_name ?? 'Unknown', status: i.status,
          total: num(i.total), balance_due: round2(i.status === 'paid' ? 0 : balance), issue_date: i.issue_date, due_date: i.due_date,
          days_overdue: i.due_date && i.due_date < t && i.status !== 'paid' ? Math.round((Date.parse(t) - Date.parse(i.due_date)) / 86400_000) : 0,
        }
      })
      return {
        status, count: rows.length, currency: 'AED',
        total_value: round2(rows.reduce((s, r) => s + r.total, 0)),
        total_balance_due: round2(rows.reduce((s, r) => s + r.balance_due, 0)),
        invoices: rows.slice(0, 60),
        link: '/finance/invoices',
      }
    }

    case 'top_clients_by_revenue': {
      if (!canFinance(ctx)) return NO_FINANCE
      const period: ReportPeriod = ALL_PERIODS.includes(args.period) ? args.period : 'this_month'
      const { start, end } = resolvePeriod(period)
      const receipts = await cashReceiptsFor(db, start, end)
      const byClient = new Map<string, number>()
      for (const r of receipts) byClient.set(r.client, (byClient.get(r.client) ?? 0) + r.amount)
      const limit = Number(args.limit) || 5
      return {
        period, currency: 'AED', note: 'Cash collected, net of VAT',
        top_clients: Array.from(byClient.entries()).map(([client, total]) => ({ client, revenue: round2(total) })).sort((a, b) => b.revenue - a.revenue).slice(0, limit),
      }
    }

    case 'get_client_statement': {
      if (!canFinance(ctx)) return NO_FINANCE
      const r = await resolveClient(ctx, args.name)
      if (!r.client) return { found: false, message: r.message, did_you_mean: r.suggestions }
      const { data: invoices } = await db.from('invoices').select('invoice_number, status, total, amount_paid, issue_date, due_date, paid_date').eq('client_id', r.client.id).order('issue_date', { ascending: false })
      const list = (invoices ?? []) as any[]
      return {
        found: true, company_name: r.client.company_name, currency: 'AED',
        total_invoiced: round2(list.filter(i => i.status !== 'cancelled').reduce((s, i) => s + num(i.total), 0)),
        total_paid: round2(list.reduce((s, i) => s + (i.status === 'paid' ? num(i.total) : num(i.amount_paid)), 0)),
        outstanding_balance: round2(list.filter(i => OPEN_INVOICE.includes(i.status)).reduce((s, i) => s + num(i.total) - num(i.amount_paid), 0)),
        invoices: list,
        link: `/clients/${r.client.id}`,
      }
    }

    // ── CRM ───────────────────────────────────────────────────
    case 'leads_pipeline': {
      if (!can(ctx, 'leads.read', 'leads.write')) return { error: 'permission_denied', message: 'This user has no CRM access.' }
      const range = resolveRange(args, 'this_month')
      const { data, error } = await db.from('leads').select('company_name, status, source, estimated_value, currency, next_follow_up, created_at, updated_at, stage:pipeline_stages(name, position)').limit(5000)
      if (error) return { error: error.message }
      const leads = (data ?? []) as any[]
      const open = leads.filter(l => l.status === 'open')
      const byStage: Record<string, { count: number; value_aed: number; position: number }> = {}
      for (const l of open) {
        const s = one(l.stage)
        const k = s?.name ?? 'No stage'
        byStage[k] = byStage[k] ?? { count: 0, value_aed: 0, position: s?.position ?? 999 }
        byStage[k].count++
        if ((l.currency ?? 'AED') === 'AED') byStage[k].value_aed += num(l.estimated_value)
      }
      const bySource: Record<string, number> = {}
      for (const l of leads.filter(l => inRange(l.created_at, range))) bySource[l.source] = (bySource[l.source] ?? 0) + 1
      const won = leads.filter(l => l.status === 'won' && inRange(l.updated_at, range)).length
      const lost = leads.filter(l => l.status === 'lost' && inRange(l.updated_at, range)).length
      return {
        period: range.label,
        open_leads: open.length,
        open_pipeline_value_aed: round2(open.filter(l => (l.currency ?? 'AED') === 'AED').reduce((s, l) => s + num(l.estimated_value), 0)),
        by_stage: Object.entries(byStage).sort((a, b) => a[1].position - b[1].position).map(([stage, v]) => ({ stage, count: v.count, value_aed: round2(v.value_aed) })),
        new_leads_in_period: leads.filter(l => inRange(l.created_at, range)).length,
        new_leads_by_source: bySource,
        won_in_period: won, lost_in_period: lost,
        win_rate_percent_in_period: won + lost ? round2((won / (won + lost)) * 100) : null,
        follow_ups_due_or_overdue: open.filter(l => l.next_follow_up && l.next_follow_up <= today()).length,
        biggest_open: [...open].sort((a, b) => num(b.estimated_value) - num(a.estimated_value)).slice(0, 5).map(l => ({ company: l.company_name, value: num(l.estimated_value), currency: l.currency, stage: one(l.stage)?.name })),
        note: 'Won/lost dates use the lead\'s last update.',
        link: '/crm',
      }
    }

    case 'search_leads': {
      if (!can(ctx, 'leads.read', 'leads.write')) return { error: 'permission_denied', message: 'This user has no CRM access.' }
      let q = db.from('leads').select('id, company_name, contact_name, source, estimated_value, currency, status, next_follow_up, notes, stage:pipeline_stages(name), assignee:profiles!leads_assigned_to_fkey(full_name)')
      q = q.eq('status', ['open', 'won', 'lost'].includes(args.status) ? args.status : 'open')
      if (args.due_follow_ups_only) q = q.lte('next_follow_up', today())
      const { data } = await q.order('next_follow_up', { ascending: true, nullsFirst: false }).limit(500)
      let rows = (data ?? []) as any[]
      if (args.query) rows = rankMatches(args.query, rows, l => [l.company_name, l.contact_name], 0.55).map(r => r.item)
      if (args.stage_name) { const n = normalize(args.stage_name); rows = rows.filter(l => normalize(one(l.stage)?.name ?? '').includes(n)) }
      return {
        total: rows.length,
        leads: rows.slice(0, 40).map(l => ({
          company_name: l.company_name, contact_name: l.contact_name, source: l.source,
          estimated_value: l.estimated_value, currency: l.currency, status: l.status,
          stage: one(l.stage)?.name ?? null, next_follow_up: l.next_follow_up,
          assignee: one(l.assignee)?.full_name ?? 'Unassigned', link: '/crm',
        })),
      }
    }

    case 'ads_and_sales_insights': return salesInsights(ctx, args)
    case 'client_health': return clientHealthTool(ctx, args)

    // ── Content engine (read-only, RLS via ctx.db) ────────────
    case 'find_footage':
    case 'content_whats_working':
    case 'upcoming_seasons':
    case 'competitor_watch':
      return (CONTENT_ENGINE_TOOLS as readonly string[]).includes(name) ? runContentEngineTool(name, args, ctx) : { error: `Unknown tool: ${name}` }

    // ── Utilities ─────────────────────────────────────────────
    case 'calculate': {
      const list = Array.isArray(args.expressions) ? args.expressions : args.expression ? [{ expression: args.expression }] : []
      if (!list.length) return { error: 'No expression given' }
      return {
        results: list.slice(0, 20).map((e: any) => {
          try {
            const v = evaluate(String(e.expression))
            return { label: e.label ?? null, expression: e.expression, result: v, rounded_2dp: round2(v) }
          } catch (err: any) {
            return { label: e.label ?? null, expression: e.expression, error: err.message }
          }
        }),
      }
    }

    case 'convert_currency':
      return convertCurrency(Number(args.amount), String(args.from ?? ''), String(args.to ?? ''), args.rate ? Number(args.rate) : undefined)

    case 'app_guide': {
      const hits = searchGuide(String(args.question ?? ''), ctx.role, ctx.perms)
      return hits.length
        ? { matches: hits, note: 'Links are website paths on https://www.m3m.ae. Only pages this user can open are listed.' }
        : { matches: [], note: 'Nothing in the guide matched — answer from the sitemap in your instructions, or say you are not sure.' }
    }

    case 'search_knowledge': {
      if (!args.query?.trim()) return { error: 'query is required' }
      let queryEmbedding: number[]
      try {
        queryEmbedding = await generateEmbedding(args.query)
      } catch (e: any) {
        return { error: `Embedding failed: ${e.message}` }
      }
      // RPC runs SECURITY INVOKER as ctx.db's user, so RLS still scopes it.
      const { data, error } = await db.rpc('match_embeddings', { query_embedding: toVectorLiteral(queryEmbedding), match_count: 10 })
      if (error) return { error: error.message }
      let matches = (data ?? []) as any[]
      // Private tasks: drop task matches this user mustn't see.
      const taskIds = matches.filter(m => m.entity_type === 'task' && m.entity_id).map(m => m.entity_id)
      if (taskIds.length) {
        const res = await selectTasks(db, 'id', q => q.in('id', taskIds))
        const ok = new Set(visibleTasks(res.data, ctx.userId, ctx.role).map((t: any) => t.id))
        matches = matches.filter(m => m.entity_type !== 'task' || ok.has(m.entity_id))
      }
      return { matches: matches.slice(0, 8).map(m => ({ type: m.entity_type, content: m.content, relevance: Number(m.similarity).toFixed(2) })) }
    }

    // ── Actions ───────────────────────────────────────────────
    case 'create_task': return createTask(args, ctx)
    case 'create_client': return createClient(args, ctx)
    case 'create_expense': return createExpense(args, ctx)
    case 'create_lead': return createLead(args, ctx)
    case 'create_invoice': return createInvoice(args, ctx)
    case 'create_quotation': return createQuotation(args, ctx)
    case 'log_lead_activity': return logLeadActivity(args, ctx)

    default:
      return { error: `Unknown tool: ${name}` }
  }
}

function fmtDubai(ts: string | null | undefined) {
  if (!ts) return null
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dubai', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts))
}

/** What the model sees for an action that's waiting on the user's Confirm. */
function pending(summary: string, details: Record<string, any>, notes: string[] = []) {
  return {
    needs_confirmation: true,
    summary,
    details,
    ...(notes.length ? { notes } : {}),
    instruction: 'NOT saved yet. Tell the user in one short sentence what you prepared and that they can press Confirm (or Cancel) on the card below. Do not say it is done.',
  }
}

// ─── Write tools: prepare (no write) → confirm (write) ─────────

async function createTask(args: any, ctx: ToolContext) {
  // Same gate as POST /api/tasks: without tasks.manage, staff may only add their own to-do.
  const manages = can(ctx, 'tasks.manage')
  if (!manages && !['owner', 'admin', 'manager', 'member'].includes(ctx.role)) return { error: 'permission_denied', message: 'This user cannot create tasks.' }
  if (!String(args.title ?? '').trim()) return { error: 'A task title is required' }
  const visibility = ['private', 'managers', 'team'].includes(args.visibility) ? args.visibility : 'team'
  const notes: string[] = []
  if (!manages) {
    if (args.client_name || args.project_name || (args.assignee_name && !/^(me|myself|i)$/i.test(args.assignee_name))) {
      notes.push('saved as your own to-do — only managers can attach clients/projects or assign other people')
    }
    args = { ...args, client_name: undefined, project_name: undefined, assignee_name: 'me' }
  }
  if (visibility === 'private' && args.assignee_name && !/^(me|myself|i)$/i.test(args.assignee_name)) {
    return { error: 'A private ("only me") task can only be assigned to yourself.' }
  }
  let client: ClientRow | null = null, project: any = null, assignee: { id: string; full_name: string } | null = null
  if (args.client_name) {
    const r = await resolveClient(ctx, args.client_name)
    if (r.client) client = r.client; else notes.push(`client "${args.client_name}" not found — left blank`)
  }
  if (args.project_name) {
    project = await resolveProject(ctx, args.project_name, client?.id)
    if (!project) notes.push(`project "${args.project_name}" not found — left blank`)
  }
  if (args.assignee_name) {
    assignee = await resolvePerson(ctx, args.assignee_name)
    if (!assignee) notes.push(`teammate "${args.assignee_name}" not found — unassigned`)
  }
  const due = /^\d{4}-\d{2}-\d{2}$/.test(args.due_date ?? '') ? args.due_date : null
  const priority = ['low', 'medium', 'high', 'urgent'].includes(args.priority) ? args.priority : 'medium'

  if (!ctx.confirmed) {
    return pending(`Create task “${args.title}”`, {
      title: args.title, assignee: assignee?.full_name ?? 'Unassigned', due_date: due ?? 'none', priority,
      client: client?.company_name ?? '—', project: project?.name ?? '—',
      visible_to: visibility === 'private' ? 'Only me' : visibility === 'managers' ? 'Me + managers' : 'Normal task',
      ...(args.description ? { description: args.description } : {}),
    }, notes)
  }
  const { data: task, error } = await ctx.writeDb.from('tasks').insert({
    title: String(args.title).trim(),
    description: args.description || null,
    due_date: due, priority, status: 'todo',
    client_id: client?.id ?? project?.client_id ?? null, project_id: project?.id ?? null, assigned_to: assignee?.id ?? null,
    created_by: ctx.userId, ...(visibility !== 'team' ? { visibility } : {}),
  }).select('id, title, assigned_to').single()
  if (error) return { error: error.message }
  if (ctx.user) await logActivity(ctx.user, 'create', 'task', task.id, task.title)
  if (task.assigned_to && task.assigned_to !== ctx.userId) {
    await notifyUsers(ctx.writeDb, {
      userIds: [task.assigned_to], title: 'New task assigned to you', body: task.title, href: '/tasks',
      category: 'task_assignment', entityType: 'task', entityId: task.id, actions: ['complete', 'reply'],
    }).catch(() => {})
  }
  return { created: true, message: `Task **${task.title}** created${assignee ? ` and assigned to ${assignee.full_name}` : ''}.`, link: `/tasks?q=${encodeURIComponent(String(task.title).slice(0, 40))}` }
}

async function createClient(args: any, ctx: ToolContext) {
  // Same gate as POST /api/clients (MANAGERS).
  if (!isManager(ctx)) return { error: 'permission_denied', message: 'Only managers and above can create clients.' }
  if (!String(args.company_name ?? '').trim()) return { error: 'A company name is required' }
  const existing = await resolveClient(ctx, args.company_name)
  const dupeNote = existing.client && existing.score >= 0.9 ? [`a client called "${existing.client.company_name}" already exists — check it isn't a duplicate`] : []
  if (!ctx.confirmed) {
    return pending(`Add client “${args.company_name}”`, { company_name: args.company_name, email: args.email || '—', industry: args.industry || '—', status: 'lead' }, dupeNote)
  }
  const { data, error } = await ctx.writeDb.from('clients').insert({
    company_name: String(args.company_name).trim(), email: args.email || null, industry: args.industry || null, status: 'lead',
  }).select('id, company_name').single()
  if (error) return { error: error.message }
  if (ctx.user) await logActivity(ctx.user, 'create', 'client', data.id, data.company_name)
  return { created: true, message: `Client **${data.company_name}** added.`, link: `/clients/${data.id}` }
}

async function createExpense(args: any, ctx: ToolContext) {
  // Same gate as POST /api/expenses.
  if (!can(ctx, 'finance.write')) return { error: 'permission_denied', message: 'Logging expenses needs finance write access. The user can submit an expense claim at /approvals instead.' }
  const amount = Number(args.amount)
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'A positive amount is required' }
  if (!String(args.description ?? '').trim()) return { error: 'A description is required' }
  const notes: string[] = []
  let client: ClientRow | null = null
  if (args.client_name) {
    const r = await resolveClient(ctx, args.client_name)
    if (r.client) client = r.client; else notes.push(`client "${args.client_name}" not found — not linked`)
  }
  const CATS = ['software', 'ads', 'freelancer', 'office', 'travel', 'other']
  const category = CATS.includes(args.category) ? args.category : 'other'
  const date = /^\d{4}-\d{2}-\d{2}$/.test(args.date ?? '') ? args.date : today()
  // Optional receipt details (from a scanned receipt). The photo must be one
  // of our own uploads — never an arbitrary link.
  const vendor = String(args.vendor ?? '').trim().slice(0, 120) || null
  const vat = Number(args.vat_amount)
  const vatAmount = Number.isFinite(vat) && vat > 0 && vat < amount ? round2(vat) : null
  const receiptUrl = typeof args.receipt_url === 'string' && ownStorageRef(args.receipt_url)?.bucket === 'receipts' ? args.receipt_url : null
  const origCurrency = /^[A-Z]{3}$/.test(String(args.original_currency ?? '').toUpperCase()) ? String(args.original_currency).toUpperCase() : null
  const origAmount = Number(args.original_amount)
  const original = origCurrency && origCurrency !== 'AED' && Number.isFinite(origAmount) && origAmount > 0 ? { amount: round2(origAmount), currency: origCurrency } : null
  const fxRate = Number(args.fx_rate)
  if (!ctx.confirmed) {
    return pending(`Log expense AED ${round2(amount).toFixed(2)}`, {
      description: args.description, amount_aed: round2(amount), category, date, client: client?.company_name ?? '—',
      ...(vendor ? { vendor } : {}),
      ...(vatAmount != null ? { vat_aed: vatAmount } : {}),
      ...(original ? { original: `${original.currency} ${original.amount.toFixed(2)}` } : {}),
      ...(receiptUrl ? { receipt: 'attached' } : {}),
    }, notes)
  }
  const row: Record<string, any> = {
    description: String(args.description).trim(), amount: round2(amount), category, date, client_id: client?.id ?? null, created_by: ctx.userId,
    ...(receiptUrl ? { receipt_url: receiptUrl } : {}),
    ...(vendor ? { vendor } : {}),
    ...(vatAmount != null ? { vat_amount: vatAmount } : {}),
    ...(original ? {
      original_amount: original.amount, original_currency: original.currency,
      ...(Number.isFinite(fxRate) && fxRate > 0 ? { fx_rate: fxRate } : {}),
    } : {}),
  }
  let { data, error } = await ctx.writeDb.from('expenses').insert(row).select('id, description, amount').single()
  // Before the speed-polish migration: no vendor / vat_amount columns.
  if (error && (error.code === 'PGRST204' || error.code === '42703') && (vendor || vatAmount != null)) {
    const { vendor: _v, vat_amount: _vat, ...rest } = row
    const receipt_notes = [vendor ? `Vendor: ${vendor}` : null, vatAmount != null ? `VAT: AED ${vatAmount.toFixed(2)}` : null].filter(Boolean).join('\n')
    ;({ data, error } = await ctx.writeDb.from('expenses').insert({ ...rest, receipt_notes }).select('id, description, amount').single())
  }
  if (error || !data) return { error: error?.message ?? 'Could not save the expense' }
  if (ctx.user) await logActivity(ctx.user, 'create', 'expense', data.id, data.description)
  return { created: true, message: `Expense **AED ${round2(num(data.amount)).toFixed(2)}** logged — ${data.description}.`, link: '/finance/expenses' }
}

async function createLead(args: any, ctx: ToolContext) {
  if (!can(ctx, 'leads.write')) return { error: 'permission_denied', message: 'Adding leads needs CRM write access.' }
  if (!String(args.company_name ?? '').trim()) return { error: 'A company name is required' }
  const notes: string[] = []
  let stage: { id: string; name: string } | null = null
  const { data: stages } = await ctx.db.from('pipeline_stages').select('id, name, position').order('position')
  if (args.stage_name) {
    const hit = rankMatches(args.stage_name, (stages ?? []) as any[], s => [s.name], 0.5)[0]
    if (hit) stage = hit.item; else notes.push(`stage "${args.stage_name}" not found — first stage used`)
  }
  stage = stage ?? ((stages ?? [])[0] as any) ?? null
  let assignee: { id: string; full_name: string } | null = null
  if (args.assignee_name) {
    assignee = await resolvePerson(ctx, args.assignee_name)
    if (!assignee) notes.push(`teammate "${args.assignee_name}" not found — unassigned`)
  }
  const SOURCES = ['referral', 'instagram', 'website', 'cold_outreach', 'event', 'existing_network', 'other']
  const source = SOURCES.includes(args.source) ? args.source : 'other'
  const followUp = /^\d{4}-\d{2}-\d{2}$/.test(args.next_follow_up ?? '') ? args.next_follow_up : null
  if (!ctx.confirmed) {
    return pending(`Add lead “${args.company_name}”`, {
      company_name: args.company_name, contact: args.contact_name || '—', source, stage: stage?.name ?? '—',
      estimated_value_aed: args.estimated_value ?? '—', next_follow_up: followUp ?? '—', assignee: assignee?.full_name ?? 'Unassigned',
      ...(args.notes ? { notes: args.notes } : {}),
    }, notes)
  }
  const { data: lead, error } = await ctx.writeDb.from('leads').insert({
    company_name: String(args.company_name).trim(), contact_name: args.contact_name || null, email: args.email || null, phone: args.phone || null,
    source, estimated_value: args.estimated_value != null ? Number(args.estimated_value) : null, next_follow_up: followUp,
    notes: args.notes || null, stage_id: stage?.id ?? null, assigned_to: assignee?.id ?? null, created_by: ctx.userId,
  }).select('id, company_name').single()
  if (error) return { error: error.message }
  if (ctx.user) await logActivity(ctx.user, 'create', 'lead', lead.id, lead.company_name)
  return { created: true, message: `Lead **${lead.company_name}** added to the pipeline.`, link: '/crm' }
}

async function logLeadActivity(args: any, ctx: ToolContext) {
  if (!can(ctx, 'leads.write')) return { error: 'permission_denied', message: 'Logging lead activity needs CRM write access.' }
  const { data: leads } = await ctx.db.from('leads').select('id, company_name, contact_name').limit(5000)
  const hit = rankMatches(String(args.lead_name ?? ''), (leads ?? []) as any[], l => [l.company_name, l.contact_name], 0.55)[0]
  if (!hit) return { error: `No lead matching "${args.lead_name}"` }
  const type = ['note', 'call', 'meeting', 'email', 'whatsapp'].includes(args.type) ? args.type : 'note'
  if (!String(args.note ?? '').trim()) return { error: 'A note is required' }
  if (!ctx.confirmed) return pending(`Log ${type} on ${hit.item.company_name}`, { lead: hit.item.company_name, type, note: args.note })
  const { error } = await ctx.writeDb.from('lead_activities').insert({ lead_id: hit.item.id, type, note: args.note, created_by: ctx.userId })
  if (error) return { error: error.message }
  return { created: true, message: `Logged a ${type} on **${hit.item.company_name}**.`, link: '/crm' }
}

export type { DateRange }

// ─── Invoices & quotations from a sentence (or a voice note) ─────────

type DocLine = { description: string; quantity: number; unit_price: number }
const cleanLines = (items: any): DocLine[] =>
  (Array.isArray(items) ? items : [])
    .map((it: any) => ({ description: String(it?.description ?? '').trim().slice(0, 2000), quantity: Number(it?.quantity) > 0 ? Number(it.quantity) : 1, unit_price: Number(it?.unit_price) }))
    .filter((it) => it.description && Number.isFinite(it.unit_price) && it.unit_price >= 0)
const dubaiPlus = (days: number) => new Date(Date.now() + 4 * 3600_000 + days * 86400_000).toISOString().slice(0, 10)

/** The client's usual VAT setting: whatever their last invoice used (5% default). */
async function usualTaxRate(ctx: ToolContext, clientId: string) {
  const { data } = await ctx.db.from('invoices').select('tax_rate').eq('client_id', clientId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  return data ? Number(data.tax_rate) : 5
}

async function createInvoice(args: any, ctx: ToolContext) {
  if (!can(ctx, 'finance.write')) return { error: 'permission_denied', message: 'Creating invoices needs finance write access.' }
  const r = await resolveClient(ctx, args.client_name)
  if (!r.client) return { error: 'client_not_found', message: r.message, did_you_mean: r.suggestions }
  const client = r.client
  const notes: string[] = []
  if (r.matched_on !== client.company_name) notes.push(`matched "${args.client_name}" to ${client.company_name} (contact ${r.matched_on})`)
  if (r.alternatives.length) notes.push(`other possible clients: ${r.alternatives.join(', ')}`)

  let lines = cleanLines(args.items)
  let quote: { id: string; quote_number: string; subject: string | null } | null = null
  if (args.quotation_ref) {
    const { data: quotes } = await ctx.db.from('quotations').select('id, quote_number, subject, status, total').eq('client_id', client.id).order('created_at', { ascending: false }).limit(50)
    const hit = rankMatches(String(args.quotation_ref), (quotes ?? []) as any[], (q) => [q.quote_number, q.subject], 0.45)[0]
    if (hit) {
      quote = hit.item
      if (!lines.length) {
        const { data: qi } = await ctx.db.from('quotation_items').select('description, quantity, unit_price').eq('quotation_id', hit.item.id).order('sort_order')
        lines = cleanLines(qi)
      }
      notes.push(`based on quotation ${hit.item.quote_number}${hit.item.subject ? ` (${hit.item.subject})` : ''}`)
    } else notes.push(`no quotation matching "${args.quotation_ref}" for ${client.company_name}`)
  }
  const amount = Number(args.amount)
  if (!lines.length && Number.isFinite(amount) && amount > 0) lines = [{ description: String(args.reference || args.notes || 'Marketing services').trim(), quantity: 1, unit_price: amount }]
  if (!lines.length) return { error: 'An amount or line items are needed — ask the user how much.' }

  const taxRate = typeof args.vat === 'boolean' ? (args.vat ? 5 : 0) : await usualTaxRate(ctx, client.id)
  const subject = String(args.reference || quote?.subject || '').trim() || null
  const due = dubaiPlus(Number(args.due_in_days) > 0 ? Number(args.due_in_days) : 14)
  const { subtotal, taxAmount, total } = computeTotalsLite(lines, taxRate)

  if (!ctx.confirmed) {
    return pending(`Draft invoice · ${client.company_name} · AED ${total.toFixed(2)}`, {
      client: client.company_name, subject: subject ?? '—',
      lines: lines.map((l) => `${l.quantity} × ${l.description} @ AED ${l.unit_price.toFixed(2)}`).join('\n'),
      subtotal_aed: subtotal, vat: taxRate ? `${taxRate}% (AED ${taxAmount.toFixed(2)})` : 'none', total_aed: total, due_date: due,
    }, notes)
  }
  const { data: num } = await ctx.writeDb.rpc('next_doc_number', { p_kind: 'invoice', p_prefix: 'MM-INV-' })
  const { data: inv, error } = await ctx.writeDb.from('invoices').insert({
    ...(num ? { invoice_number: num } : {}),
    client_id: client.id, status: 'draft', issue_date: today(), due_date: due, subject,
    tax_rate: taxRate, subtotal, tax_amount: taxAmount, total, notes: args.notes || null,
  }).select('id, invoice_number').single()
  if (error || !inv) return { error: error?.message ?? 'Could not create the invoice' }
  await ctx.writeDb.from('invoice_items').insert(lines.map((l, i) => ({ invoice_id: inv.id, description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: round2(l.quantity * l.unit_price), sort_order: i })))
  if (quote) await ctx.writeDb.from('quotations').update({ converted_invoice_id: inv.id }).eq('id', quote.id).is('converted_invoice_id', null)
  if (ctx.user) await logActivity(ctx.user, 'create', 'invoice', inv.id, inv.invoice_number)
  return { created: true, message: `Draft invoice **${inv.invoice_number}** for ${client.company_name} — AED ${total.toFixed(2)}. Review and send it from the invoice page.`, link: `/invoices/${inv.id}` }
}

async function createQuotation(args: any, ctx: ToolContext) {
  if (!can(ctx, 'finance.write')) return { error: 'permission_denied', message: 'Creating quotations needs finance write access.' }
  const r = await resolveClient(ctx, args.client_name)
  if (!r.client) return { error: 'client_not_found', message: `${r.message} If this is a new prospect, offer to add them as a client first (create_client).`, did_you_mean: r.suggestions }
  const client = r.client
  const notes: string[] = []
  if (r.matched_on !== client.company_name) notes.push(`matched "${args.client_name}" to ${client.company_name} (contact ${r.matched_on})`)
  const lines = cleanLines(args.items)
  if (!lines.length) return { error: 'Line items with prices are needed — ask the user, or look up their usual package prices.' }
  const taxRate = typeof args.vat === 'boolean' ? (args.vat ? 5 : 0) : await usualTaxRate(ctx, client.id)
  const { subtotal, taxAmount, total } = computeTotalsLite(lines, taxRate)
  const expiry = dubaiPlus(Number(args.valid_days) > 0 ? Number(args.valid_days) : 14)
  const subject = String(args.subject ?? '').trim() || 'Proposal'
  if (!ctx.confirmed) {
    return pending(`Draft quotation · ${client.company_name} · AED ${total.toFixed(2)}`, {
      client: client.company_name, subject,
      lines: lines.map((l) => `${l.quantity} × ${l.description} @ AED ${l.unit_price.toFixed(2)}`).join('\n'),
      ...(args.scope ? { scope: String(args.scope).slice(0, 600) } : {}),
      subtotal_aed: subtotal, vat: taxRate ? `${taxRate}%` : 'none', total_aed: total, valid_until: expiry,
    }, notes)
  }
  const { data: q, error } = await ctx.writeDb.from('quotations').insert({
    client_id: client.id, quote_number: '', status: 'draft', issue_date: today(), expiry_date: expiry, subject,
    tax_rate: taxRate, subtotal, tax_amount: taxAmount, total, notes: args.scope || null, created_by: ctx.userId,
  }).select('id, quote_number').single()
  if (error || !q) return { error: error?.message ?? 'Could not create the quotation' }
  await ctx.writeDb.from('quotation_items').insert(lines.map((l, i) => ({ quotation_id: q.id, description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: round2(l.quantity * l.unit_price), sort_order: i })))
  if (ctx.user) await logActivity(ctx.user, 'create', 'quotation', q.id, q.quote_number)
  return { created: true, message: `Draft quotation **${q.quote_number || 'created'}** for ${client.company_name} — AED ${total.toFixed(2)}. Review and send it from the quotation page.`, link: `/quotations/${q.id}` }
}

function computeTotalsLite(lines: DocLine[], taxRate: number) {
  const subtotal = round2(lines.reduce((s, l) => s + l.quantity * l.unit_price, 0))
  const taxAmount = round2(subtotal * (taxRate / 100))
  return { subtotal, taxAmount, total: round2(subtotal + taxAmount) }
}
