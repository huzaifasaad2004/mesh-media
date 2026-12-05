import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { notifyUsers, staffIds } from '@/lib/notify'
import { generateWeeklySummary } from '@/lib/cockpit/weekly'

export const runtime = 'nodejs'
export const maxDuration = 120

/**
 * Sunday 8:00 Dubai (04:00 UTC): Gemini writes last week's ~60-second voice
 * summary from real numbers, it's stored, and the owner/admins get
 * "Your weekly summary is ready". Runs once per week (a retry reuses it and
 * never pushes twice).  Owner/admins only — it includes money — so a manual
 * run from a non-admin just answers 403.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  if (auth.user) {
    const { data: me } = await db.from('profiles').select('role').eq('id', auth.user.id).single()
    if (!['owner', 'admin'].includes(me?.role ?? '')) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }
  try {
    const { summary, created } = await generateWeeklySummary(db, { generatedBy: auth.user ? 'manual' : 'cron', by: auth.user?.id ?? null })
    let notified = 0
    if (summary && !summary.notified_at) {
      const admins = await staffIds(db, ['owner', 'admin'])
      const { data: active } = admins.length
        ? await db.from('profiles').select('id').in('id', admins).is('archived_at', null)
        : { data: [] as { id: string }[] }
      const to = (active ?? []).map((p: any) => p.id)
      if (to.length) {
        await notifyUsers(db, {
          userIds: to, title: 'Your weekly summary is ready',
          body: 'A one-minute listen: wins, money, leads, delivery and what to watch this week.',
          href: '/briefing?tab=weekly', category: 'critical_alert', email: false,
        })
        notified = to.length
      }
      await db.from('weekly_summaries').update({ notified_at: new Date().toISOString() }).eq('id', summary.id)
    }
    return NextResponse.json({ success: true, created, notified })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
