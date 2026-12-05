import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Aether read tool `client_health` — the daily client health scores (0–100)
 * with the reasons behind them (lib/clientHealth.ts). Reads ONLY through the
 * caller's RLS client (ctx.db); the table's policy already limits it to
 * managers and finance.read, and we check the same thing up front so the
 * answer is a clear permission_denied instead of an empty list.
 */

type Ctx = { db: SupabaseClient; role: string; perms: Set<string> }

export const clientHealthDeclaration = {
  name: 'client_health',
  description: 'Client health scores (0–100, updated every morning) and WHY: overdue or declined approvals, slow approvals, late invoices, delivery behind the package plan, worse campaign results, low portal/comment activity, unhappy tone. Use for "which clients are at risk", "how healthy is client X", "why did X drop", "who should I call this week". Returns score, level (healthy/watch/at_risk/critical), change over 7 days and the top reasons.',
  parameters: {
    type: 'object',
    properties: {
      client_name: { type: 'string', description: 'Optional — one client (fuzzy). Omit for all clients, worst first.' },
      below: { type: 'number', description: 'Optional — only clients scoring below this (e.g. 60).' },
      limit: { type: 'number', description: 'Max clients, default 15' },
    },
  },
}

const MANAGERS = ['owner', 'admin', 'manager']
const LABEL: Record<string, string> = { healthy: 'Healthy', watch: 'Watch', at_risk: 'At risk', critical: 'Critical' }

export async function clientHealthTool(ctx: Ctx, args: any) {
  if (!MANAGERS.includes(ctx.role) && !ctx.perms.has('finance.read')) {
    return { error: 'permission_denied', message: 'Client health is for managers and finance.' }
  }
  const since = new Date(Date.now() + 4 * 3600_000 - 9 * 86400_000).toISOString().slice(0, 10)
  let clientIds: string[] | null = null
  if (typeof args?.client_name === 'string' && args.client_name.trim()) {
    const q = args.client_name.trim().replace(/[%_,()]/g, ' ')
    const { data } = await ctx.db.from('clients').select('id').or(`company_name.ilike.%${q}%,contact_person.ilike.%${q}%`).limit(5)
    clientIds = (data ?? []).map((c: any) => c.id)
    if (!clientIds.length) return { error: 'not_found', message: `No client matching "${args.client_name}".` }
  }
  let query = ctx.db.from('client_health_scores').select('client_id, score_date, score, level, reasons, sentiment_note, client:clients(company_name)')
    .gte('score_date', since).order('score_date', { ascending: false }).limit(3000)
  if (clientIds) query = query.in('client_id', clientIds)
  const { data, error } = await query
  if (error) return { error: 'unavailable', message: 'Health scores are not set up yet (migration not applied).' }

  const latest = new Map<string, any>()
  const weekAgo = new Map<string, any>()
  const cutoff = new Date(Date.now() + 4 * 3600_000 - 7 * 86400_000).toISOString().slice(0, 10)
  for (const r of data ?? []) {
    if (!latest.has(r.client_id)) latest.set(r.client_id, r)
    if (r.score_date <= cutoff && !weekAgo.has(r.client_id)) weekAgo.set(r.client_id, r)
  }
  const below = Number(args?.below)
  const limit = Math.min(50, Math.max(1, Number(args?.limit) || 15))
  const rows = Array.from(latest.values())
    .filter((r) => !Number.isFinite(below) || r.score < below)
    .sort((a, b) => a.score - b.score)
    .slice(0, clientIds ? 5 : limit)
    .map((r) => {
      const c = Array.isArray(r.client) ? r.client[0] : r.client
      const prev = weekAgo.get(r.client_id)
      return {
        client: c?.company_name ?? 'Client', score: r.score, level: LABEL[r.level] ?? r.level, as_of: r.score_date,
        change_7d: prev ? r.score - prev.score : null,
        reasons: ((r.reasons ?? []) as any[]).filter((x) => x.impact < 0).slice(0, clientIds ? 8 : 3).map((x) => `${x.text} (${x.impact})`),
        tone: r.sentiment_note ?? null,
        link: `/clients/${r.client_id}#health`,
      }
    })
  if (!rows.length) return { clients: [], note: 'No scores yet — the daily health check runs each morning.' }
  return { clients: rows, scale: '80+ healthy · 60–79 watch · 35–59 at risk · under 35 critical' }
}
