import { NextResponse } from 'next/server'
import { requireRoles, serviceRole } from '@/lib/apiAuth'
import { generateWeeklySummary } from '@/lib/cockpit/weekly'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ADMINS = ['owner', 'admin'] as const

/** Latest weekly voice summaries (owner/admin — they include money). */
export async function GET() {
  const auth = await requireRoles([...ADMINS])
  if ('res' in auth) return auth.res
  const { data, error } = await serviceRole().from('weekly_summaries')
    .select('id, week_start, week_end, script, facts, model, created_at').order('week_start', { ascending: false }).limit(8)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ latest: data?.[0] ?? null, recent: data ?? [] })
}

/** Write last week's summary again now (e.g. after fixing a number). */
export async function POST() {
  const auth = await requireRoles([...ADMINS])
  if ('res' in auth) return auth.res
  const db = serviceRole()
  // Free-tier Gemini: don't let repeated taps burn the quota.
  const { data: last } = await db.from('weekly_summaries').select('created_at').order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (last && Date.now() - Date.parse(last.created_at) < 60_000) {
    return NextResponse.json({ error: 'Just made one — try again in a minute.' }, { status: 429 })
  }
  try {
    const { summary } = await generateWeeklySummary(db, { force: true, by: auth.user.id, generatedBy: 'manual' })
    return NextResponse.json({ summary })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not write the summary' }, { status: 500 })
  }
}
