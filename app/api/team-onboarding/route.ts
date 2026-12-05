import { NextResponse } from 'next/server'
import { requireRoles, serviceRole, MANAGERS } from '@/lib/apiAuth'
import { stepStates, type OnboardingRow } from '@/lib/teamOnboarding'

/** GET — managers+: every new starter still onboarding, plus anyone who
 *  finished in the last 30 days, with their progress per step. */
export async function GET() {
  const auth = await requireRoles(MANAGERS, 'team.manage')
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const since = new Date(Date.now() - 30 * 86400_000).toISOString()
  const { data, error } = await db.from('team_onboarding').select('*')
    .or(`status.eq.active,completed_at.gte.${since}`).neq('status', 'skipped').order('started_at', { ascending: false }).limit(50)
  if (error) return NextResponse.json({ error: /team_onboarding/.test(error.message) ? 'Onboarding isn’t switched on yet (database update pending).' : error.message }, { status: 400 })
  const rows = (data ?? []) as OnboardingRow[]
  const [states, { data: people }] = await Promise.all([
    stepStates(db, rows),
    rows.length ? db.from('profiles').select('id, full_name, email, avatar_url, role, archived_at').in('id', rows.map((r) => r.user_id)) : Promise.resolve({ data: [] as any[] }),
  ])
  const byId = new Map((people ?? []).map((p: any) => [p.id, p]))
  return NextResponse.json({
    people: rows
      .filter((r) => !byId.get(r.user_id)?.archived_at)
      .map((r) => {
        const p: any = byId.get(r.user_id)
        const steps = states.get(r.user_id) ?? []
        return {
          id: r.user_id, name: p?.full_name || p?.email || 'New starter', avatar_url: p?.avatar_url ?? null, role: p?.role ?? null,
          status: steps.length && steps.every((s) => s.done) ? 'done' : r.status, started_at: r.started_at, completed_at: r.completed_at,
          done: steps.filter((s) => s.done).length, total: steps.length, steps,
        }
      }),
  })
}
