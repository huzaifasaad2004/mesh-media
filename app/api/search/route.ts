import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole, type Authed } from '@/lib/apiAuth'
import { getEffectivePermissions } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { formatCurrency } from '@/lib/utils'

/**
 * ⌘K search. One call to the database's `search_everything` (typo-tolerant,
 * runs as the caller so row-level security applies, and re-checks private
 * tasks / finance / leads / team / chat membership). The phone app calls the
 * same function. Before the migration is applied it falls back to simple
 * per-table matching with the same permission rules.
 *
 * Response (array, best group first):
 *   { type, label, href, group, sub?, status? }
 */

type Kind =
  | 'client' | 'project' | 'task' | 'invoice' | 'quotation' | 'lead' | 'person'
  | 'message' | 'file' | 'document' | 'contract' | 'article' | 'meeting'

type Hit = {
  kind: Kind; id: string; title: string | null; subtitle: string | null; status: string | null
  amount: number | null; owed: number | null; at: string | null; parent_id: string | null; score: number
}

type SearchResult = { type: string; label: string; href: string; group: string; sub?: string; status?: string }

const KINDS: Record<Kind, { type: string; group: string }> = {
  client: { type: 'Client', group: 'Clients' },
  task: { type: 'Task', group: 'Tasks' },
  invoice: { type: 'Invoice', group: 'Invoices' },
  quotation: { type: 'Quotation', group: 'Quotations' },
  lead: { type: 'Lead', group: 'Leads' },
  message: { type: 'Message', group: 'Messages' },
  person: { type: 'Person', group: 'People' },
  project: { type: 'Project', group: 'Projects' },
  file: { type: 'File', group: 'Files' },
  document: { type: 'Document', group: 'Documents' },
  contract: { type: 'Contract', group: 'Contracts' },
  article: { type: 'Article', group: 'Knowledge' },
  meeting: { type: 'Meeting', group: 'Meetings' },
}

const dubaiDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'Asia/Dubai' })

function hrefFor(h: Hit): string {
  switch (h.kind) {
    case 'client': return `/clients/${h.id}`
    case 'project': return `/projects/${h.id}`
    // The tasks board has no per-task URL; it filters by ?q= and matches words.
    case 'task': return `/tasks?q=${encodeURIComponent(h.title ?? '')}`
    case 'invoice': return `/invoice/${h.id}`
    case 'quotation': return `/quotation/${h.id}`
    case 'lead': return '/crm'
    case 'person': return '/team'
    case 'message': return h.parent_id ? `/chat?channel=${h.parent_id}` : '/chat'
    case 'file': return '/files'
    case 'document': return `/documents/${h.id}`
    case 'contract': return '/contracts'
    case 'article': return '/knowledge'
    case 'meeting': return '/meetings'
  }
}

function subFor(h: Hit): string | undefined {
  const parts: string[] = []
  if (h.subtitle) parts.push(h.subtitle)
  if (h.kind === 'invoice' && h.owed != null && h.owed > 0) parts.push(`${formatCurrency(h.owed)} owed`)
  else if ((h.kind === 'invoice' || h.kind === 'quotation' || h.kind === 'lead') && h.amount != null) parts.push(formatCurrency(h.amount))
  if (h.kind === 'task' && h.at) parts.push(`due ${dubaiDate(h.at)}`)
  if ((h.kind === 'meeting' || h.kind === 'message') && h.at) parts.push(dubaiDate(h.at))
  return parts.length ? parts.join(' · ') : undefined
}

/** Group hits by kind (best group first, best hit first) and shape them for the palette. */
function shape(hits: Hit[], q: string): SearchResult[] {
  const byKind = new Map<Kind, Hit[]>()
  for (const h of hits) {
    if (!KINDS[h.kind]) continue
    byKind.set(h.kind, [...(byKind.get(h.kind) ?? []), h])
  }
  const groups = Array.from(byKind.entries())
    .map(([kind, list]) => ({ kind, list: list.sort((a, b) => b.score - a.score) }))
    .sort((a, b) => b.list[0].score - a.list[0].score)

  const out: SearchResult[] = []
  for (const { kind, list } of groups) {
    const { type, group } = KINDS[kind]
    for (const h of list) {
      out.push({ type, group, label: h.title || type, href: hrefFor(h), sub: subFor(h), status: h.status ?? undefined })
    }
    // The tasks page matches each word separately ("nine reel") — offer it too.
    if (kind === 'task') out.push({ type: 'Tasks', group, label: `See all tasks matching "${q}"`, href: `/tasks?q=${encodeURIComponent(q)}` })
  }
  return out
}

export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res

  const q = (req.nextUrl.searchParams.get('q') ?? '').trim().replace(/\s+/g, ' ').slice(0, 100)
  if (q.length < 2) return NextResponse.json([])

  const { data, error } = await auth.db.rpc('search_everything', { p_query: q, p_limit: 6 })
  if (!error) return NextResponse.json(shape((data ?? []) as Hit[], q))

  // Migration not applied yet → simple matching with the same rules.
  const missing = error.code === 'PGRST202' || error.code === '42883' || /search_everything/.test(error.message ?? '')
  if (!missing) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(shape(await fallback(auth, q), q))
}

/* ───────── fallback (before 20261206150000_speed_polish.sql) ───────── */

async function fallback({ db, user, role }: Authed, q: string): Promise<Hit[]> {
  // Wildcards in the query are matched literally.
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const lower = q.toLowerCase()
  const score = (v?: string | null) => {
    const s = (v ?? '').toLowerCase()
    return s === lower ? 1 : s.startsWith(lower) ? 0.9 : 0.8
  }
  const admin = isAdmin(role)
  // serviceRole() only to read the caller's own permission set (after requireStaff).
  const perms = admin ? null : await getEffectivePermissions(serviceRole(), user.id, role)
  const has = (p: string) => admin || !!perms?.has(p)
  const none = Promise.resolve({ data: [] as any[] })

  const [clients, projects, tasks, invoices, quotations, leads, people, memberships, files, documents, contracts, articles, meetings] = await Promise.all([
    db.from('clients').select('id, company_name, industry, status').ilike('company_name', like).limit(6),
    db.from('projects').select('id, name, status, client:clients(company_name)').ilike('name', like).limit(6),
    // RLS hides other people's private / managers-only tasks.
    db.from('tasks').select('id, title, status, due_date, client:clients(company_name)').ilike('title', like).limit(6),
    has('finance.read') ? db.from('invoices').select('id, invoice_number, subject, status, total, amount_paid, due_date, client:clients(company_name)').ilike('invoice_number', like).limit(6) : none,
    has('finance.read') ? db.from('quotations').select('id, quote_number, subject, status, total, client:clients(company_name)').ilike('quote_number', like).limit(6) : none,
    has('leads.read') || has('leads.write') ? db.from('leads').select('id, company_name, contact_name, status, estimated_value').ilike('company_name', like).limit(6) : none,
    has('team.manage') ? db.from('profiles').select('id, full_name, email, role, archived_at').in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).ilike('full_name', like).limit(6) : none,
    db.from('chat_channel_members').select('channel_id').eq('user_id', user.id),
    db.from('files').select('id, name, category, root_file_id, client:clients(company_name)').ilike('name', like).limit(12),
    db.from('signable_documents').select('id, title, status').ilike('title', like).limit(6),
    db.from('contracts').select('id, title, status, value, client:clients(company_name)').ilike('title', like).limit(6),
    has('kb.read') || has('kb.write') ? db.from('kb_articles').select('id, title, category, status').ilike('title', like).limit(6) : none,
    db.from('meetings').select('id, title, status, start_time, client:clients(company_name)').ilike('title', like).limit(6),
  ])

  // Messages: only conversations the caller is a member of.
  const channelIds = ((memberships.data ?? []) as any[]).map((m) => m.channel_id)
  const messages = channelIds.length
    ? await db.from('chat_messages').select('id, channel_id, body, created_at, channel:chat_channels(name)')
        .in('channel_id', channelIds).is('deleted_at', null).ilike('body', like)
        .order('created_at', { ascending: false }).limit(6)
    : { data: [] as any[] }

  const hit = (kind: Kind, id: string, title: string | null, extra: Partial<Hit> = {}): Hit => ({
    kind, id, title, subtitle: null, status: null, amount: null, owed: null, at: null, parent_id: null, score: score(title), ...extra,
  })
  const rows = (r: { data: any[] | null }) => (r.data ?? []) as any[]
  const seenFiles = new Set<string>()

  return [
    ...rows(clients).map((c) => hit('client', c.id, c.company_name, { subtitle: c.industry, status: c.status })),
    ...rows(projects).map((p) => hit('project', p.id, p.name, { subtitle: p.client?.company_name ?? null, status: p.status })),
    ...rows(tasks).map((t) => hit('task', t.id, t.title, { subtitle: t.client?.company_name ?? null, status: t.status, at: t.due_date ? `${t.due_date}T12:00:00+04:00` : null })),
    ...rows(invoices).map((i) => hit('invoice', i.id, i.invoice_number, {
      subtitle: [i.client?.company_name, i.subject].filter(Boolean).join(' · ') || null, status: i.status,
      amount: Number(i.total) || 0, owed: Math.max(0, (Number(i.total) || 0) - (Number(i.amount_paid) || 0)),
    })),
    ...rows(quotations).map((x) => hit('quotation', x.id, x.quote_number, {
      subtitle: [x.client?.company_name, x.subject].filter(Boolean).join(' · ') || null, status: x.status, amount: Number(x.total) || 0,
    })),
    ...rows(leads).map((l) => hit('lead', l.id, l.company_name, { subtitle: l.contact_name, status: l.status, amount: l.estimated_value })),
    ...rows(people).map((p) => hit('person', p.id, p.full_name || p.email, { subtitle: [p.role, p.email].filter(Boolean).join(' · '), status: p.archived_at ? 'archived' : null })),
    ...rows(messages).map((m) => hit('message', m.id, m.channel?.name || 'Conversation', {
      subtitle: String(m.body ?? '').slice(0, 140), at: m.created_at, parent_id: m.channel_id, score: 0.8,
    })),
    ...rows(files).filter((f) => {
      const root = f.root_file_id ?? f.id
      if (seenFiles.has(root)) return false
      seenFiles.add(root)
      return true
    }).slice(0, 6).map((f) => hit('file', f.id, f.name, { subtitle: [f.category, f.client?.company_name].filter(Boolean).join(' · ') || null, parent_id: f.root_file_id ?? f.id })),
    ...rows(documents).map((d) => hit('document', d.id, d.title, { status: d.status })),
    ...rows(contracts).map((k) => hit('contract', k.id, k.title, { subtitle: k.client?.company_name ?? null, status: k.status, amount: k.value })),
    ...rows(articles).map((a) => hit('article', a.id, a.title, { subtitle: a.category, status: a.status })),
    ...rows(meetings).map((m) => hit('meeting', m.id, m.title, { subtitle: m.client?.company_name ?? null, status: m.status, at: m.start_time })),
  ]
}
