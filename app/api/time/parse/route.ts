import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/apiAuth'
import { rankMatches } from '@/lib/ai/fuzzy'
import { selectTasks, visibleTasks } from '@/lib/ai/taskAccess'
import { parseTimeLog } from '@/lib/timeParse'

/**
 * Siri / Shortcuts / typed time logs: "log 2 hours on the Moise reel".
 * READ-ONLY — returns what it understood (minutes, day, the best matching
 * task / project / client and a few alternatives) for the phone to show as a
 * confirmation card. Saving is the normal POST /api/time (or the timer
 * route) once the person taps Log it.
 *
 * Body: { text, mode?: 'log' | 'timer' }. Matching runs as the caller (RLS +
 * private-task rules), with Aether's typo/accent-tolerant matcher.
 */

type Candidate = {
  type: 'task' | 'project' | 'client'
  id: string
  label: string
  sublabel: string | null
  task_id: string | null
  project_id: string | null
  client_id: string | null
  score: number
}

const one = (v: any) => (Array.isArray(v) ? v[0] : v)

export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, role, db } = auth
  const b = await req.json().catch(() => ({}))
  const text = typeof b.text === 'string' ? b.text.slice(0, 300) : ''
  const mode = b.mode === 'timer' ? 'timer' : 'log'
  if (!text.trim()) return NextResponse.json({ error: 'Say what you worked on and for how long' }, { status: 400 })

  const parsed = parseTimeLog(text, mode)
  const candidates: Candidate[] = []

  if (parsed.query.length >= 2) {
    const recent = new Date(Date.now() - 21 * 86400_000).toISOString()
    const [tasksRes, { data: projects }, { data: clients }, { data: contacts }] = await Promise.all([
      selectTasks(db, 'id, title, status, updated_at, project_id, client_id, project:projects(name, client_id), client:clients(company_name)', (q: any) =>
        q.or(`status.neq.done,updated_at.gte.${recent}`).order('updated_at', { ascending: false }).limit(800)),
      db.from('projects').select('id, name, status, client_id, client:clients(company_name)').in('status', ['active', 'paused']).limit(500),
      db.from('clients').select('id, company_name, contact_person, status').limit(1000),
      db.from('contacts').select('client_id, full_name').limit(3000),
    ])

    const tasks = visibleTasks(tasksRes.data as any[], user.id, role)
    const rankedTasks = rankMatches(parsed.query, tasks, (t: any) => {
      const project = one(t.project)?.name ?? null
      const client = one(t.client)?.company_name ?? null
      return [t.title, [t.title, project, client].filter(Boolean).join(' '), [client, t.title].filter(Boolean).join(' ')]
    }, 0.55)
    for (const r of rankedTasks.slice(0, 8)) {
      const t: any = r.item
      const project = one(t.project)
      const client = one(t.client)
      // Mine and in progress first when scores tie.
      const bonus = (t.assigned_to === user.id ? 0.04 : 0) + (t.status === 'in_progress' ? 0.02 : 0) + (t.status === 'done' ? -0.03 : 0)
      candidates.push({
        type: 'task', id: t.id, label: t.title,
        sublabel: [project?.name, client?.company_name].filter(Boolean).join(' · ') || null,
        task_id: t.id, project_id: t.project_id ?? null, client_id: t.client_id ?? project?.client_id ?? null,
        score: Math.min(1, r.score + bonus),
      })
    }

    const rankedProjects = rankMatches(parsed.query, (projects ?? []) as any[], (p) => [p.name, [p.name, one(p.client)?.company_name].filter(Boolean).join(' ')], 0.6)
    for (const r of rankedProjects.slice(0, 4)) {
      const p: any = r.item
      candidates.push({
        type: 'project', id: p.id, label: p.name, sublabel: one(p.client)?.company_name ?? null,
        task_id: null, project_id: p.id, client_id: p.client_id ?? null, score: r.score - 0.03,
      })
    }

    const contactsBy = new Map<string, string[]>()
    for (const c of (contacts ?? []) as any[]) {
      if (c.client_id && c.full_name) contactsBy.set(c.client_id, [...(contactsBy.get(c.client_id) ?? []), c.full_name])
    }
    const rankedClients = rankMatches(parsed.query, (clients ?? []) as any[], (c) => [c.company_name, c.contact_person, ...(contactsBy.get(c.id) ?? [])], 0.6)
    for (const r of rankedClients.slice(0, 4)) {
      const c: any = r.item
      candidates.push({
        type: 'client', id: c.id, label: c.company_name, sublabel: r.matched_on !== c.company_name ? `Contact: ${r.matched_on}` : null,
        task_id: null, project_id: null, client_id: c.id, score: r.score - 0.06,
      })
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  const [best, ...rest] = candidates
  const confident = !!best && best.score >= 0.7 && (!rest[0] || best.score - rest[0].score >= 0.04 || rest[0].type !== best.type)

  return NextResponse.json({
    mode,
    text,
    minutes: parsed.minutes,
    entry_date: parsed.entry_date,
    query: parsed.query,
    billable: parsed.billable ?? true,
    match: best ? { ...best, score: Number(best.score.toFixed(2)) } : null,
    confident,
    alternatives: rest.slice(0, 5).map((c) => ({ ...c, score: Number(c.score.toFixed(2)) })),
    // No match → the words become the entry's description.
    description: best && confident ? null : parsed.query || null,
    needs: [...(mode === 'log' && !parsed.minutes ? ['minutes'] : []), ...(!best ? ['target'] : [])],
  })
}
