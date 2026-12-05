import type { SupabaseClient } from '@supabase/supabase-js'
import { isExpoToken } from '@/lib/push'

/** New-starter checklist (table team_onboarding). Some steps tick themselves
 *  off from real data (photo + phone saved, a device registered for push,
 *  the app / tracker signed in); the rest are ticked when the person does
 *  them. People already on the team when this shipped are marked 'skipped'
 *  by the migration — only new sign-ins get a checklist. */

export const ONBOARDING_STEPS = [
  { key: 'profile', title: 'Add your photo and phone', helper: 'So the team knows who you are and can reach you.', auto: true },
  { key: 'notifications', title: 'Turn on notifications', helper: 'Tasks, approvals and chat as they happen.', auto: true },
  { key: 'apps', title: 'Install the apps', helper: 'The Mesh Media phone app, and Mesh Tracker on your computer.', auto: true },
  { key: 'handbook', title: 'Read the handbook', helper: 'How we work — the knowledge base.', auto: false },
  { key: 'team', title: 'Meet the team', helper: 'Faces, roles and how to reach everyone.', auto: false },
  { key: 'tour', title: 'Take the quick tour', helper: 'Five slides on getting around.', auto: false },
] as const
export type OnboardingStepKey = (typeof ONBOARDING_STEPS)[number]['key']
export const STEP_KEYS = ONBOARDING_STEPS.map((s) => s.key) as OnboardingStepKey[]

export type OnboardingRow = { user_id: string; status: 'active' | 'done' | 'skipped'; steps: Record<string, string>; started_at: string; completed_at: string | null }
export type StepState = { key: OnboardingStepKey; title: string; helper: string; done: boolean; auto: boolean }

/** Which steps are done for these people (auto-detected + ticked). */
export async function stepStates(db: SupabaseClient, rows: OnboardingRow[]) {
  const ids = rows.map((r) => r.user_id)
  if (!ids.length) return new Map<string, StepState[]>()
  const [{ data: profiles }, { data: subs }, { data: trackers }] = await Promise.all([
    db.from('profiles').select('id, avatar_url, phone').in('id', ids),
    db.from('browser_push_subscriptions').select('user_id, endpoint').in('user_id', ids),
    db.from('tracker_status').select('user_id').in('user_id', ids),
  ])
  const prof = new Map((profiles ?? []).map((p: any) => [p.id, p]))
  const pushBy = new Map<string, { any: boolean; phone: boolean }>()
  for (const s of subs ?? []) {
    const cur = pushBy.get(s.user_id) ?? { any: false, phone: false }
    cur.any = true
    if (isExpoToken(s.endpoint)) cur.phone = true
    pushBy.set(s.user_id, cur)
  }
  const tracker = new Set((trackers ?? []).map((t: any) => t.user_id))
  const out = new Map<string, StepState[]>()
  for (const r of rows) {
    const p: any = prof.get(r.user_id)
    const push = pushBy.get(r.user_id)
    const auto: Record<string, boolean> = {
      profile: !!p?.avatar_url && !!p?.phone,
      notifications: !!push?.any,
      apps: !!push?.phone || tracker.has(r.user_id),
    }
    out.set(r.user_id, ONBOARDING_STEPS.map((s) => ({
      key: s.key, title: s.title, helper: s.helper, auto: s.auto,
      done: !!r.steps?.[s.key] || !!auto[s.key],
    })))
  }
  return out
}

/** The person's row — created on their first visit if they don't have one. */
export async function ensureOnboarding(db: SupabaseClient, userId: string): Promise<OnboardingRow | null> {
  const { data } = await db.from('team_onboarding').select('*').eq('user_id', userId).maybeSingle()
  if (data) return data as OnboardingRow
  const { data: created, error } = await db.from('team_onboarding')
    .upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true }).select('*').maybeSingle()
  if (error) return null // table not migrated yet → no checklist
  if (created) return created as OnboardingRow
  const { data: again } = await db.from('team_onboarding').select('*').eq('user_id', userId).maybeSingle()
  return (again as OnboardingRow) ?? null
}

/** Mark the checklist done once every step is. */
export async function settle(db: SupabaseClient, row: OnboardingRow, steps: StepState[]) {
  if (row.status === 'active' && steps.every((s) => s.done)) {
    const completed_at = new Date().toISOString()
    await db.from('team_onboarding').update({ status: 'done', completed_at, updated_at: completed_at }).eq('user_id', row.user_id).eq('status', 'active')
    return { ...row, status: 'done' as const, completed_at }
  }
  return row
}
