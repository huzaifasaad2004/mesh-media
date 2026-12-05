import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { ensureOnboarding, settle, stepStates, STEP_KEYS, type OnboardingStepKey } from '@/lib/teamOnboarding'

const links = () => ({
  tracker_mac: process.env.NEXT_PUBLIC_TRACKER_MAC_URL || null,
  tracker_win: process.env.NEXT_PUBLIC_TRACKER_WIN_URL || null,
  app_ios: process.env.NEXT_PUBLIC_APP_IOS_URL || null,
  app_android: process.env.NEXT_PUBLIC_APP_ANDROID_URL || null,
})

async function state(userId: string) {
  const db = serviceRole()
  const row = await ensureOnboarding(db, userId)
  if (!row) return { status: 'unavailable' as const, steps: [], done: 0, total: 0, links: links(), team: [] }
  const steps = (await stepStates(db, [row])).get(userId) ?? []
  const settled = await settle(db, row, steps)
  // "Meet the team": everyone active, newest last.
  const { data: team } = settled.status === 'active'
    ? await db.from('profiles').select('id, full_name, email, avatar_url, role')
        .in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null).order('created_at').limit(40)
    : { data: [] as any[] }
  return {
    status: settled.status, started_at: settled.started_at, completed_at: settled.completed_at,
    steps, done: steps.filter((s) => s.done).length, total: steps.length, links: links(),
    team: (team ?? []).filter((p: any) => p.id !== userId).map((p: any) => ({ id: p.id, name: p.full_name || p.email, avatar_url: p.avatar_url, role: p.role })),
  }
}

/** GET — your own checklist (created on your first visit). `status` is
 *  'active' while there's something left to do; 'done'/'skipped' → hide it. */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  return NextResponse.json(await state(auth.user.id))
}

/** POST { step, done? } — tick (or untick) one of your own steps. */
export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { step, done } = await req.json().catch(() => ({}))
  if (!STEP_KEYS.includes(step as OnboardingStepKey)) return NextResponse.json({ error: 'Unknown step' }, { status: 400 })
  const db = serviceRole()
  const row = await ensureOnboarding(db, auth.user.id)
  if (!row) return NextResponse.json({ error: 'Onboarding isn’t switched on yet' }, { status: 503 })
  const steps = { ...(row.steps ?? {}) }
  if (done === false) delete steps[step]
  else steps[step] = new Date().toISOString()
  const { error } = await db.from('team_onboarding').update({ steps, updated_at: new Date().toISOString() }).eq('user_id', auth.user.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(await state(auth.user.id))
}
