import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { sendBrowserPush } from '@/lib/push'
import { managerViewers, viewerFor } from '@/lib/cockpit/access'
import { briefingPushText, ensureAdsFresh, gatherBriefing, shapeBriefing } from '@/lib/cockpit/briefing'
import { dubaiToday } from '@/lib/cockpit/dates'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * 9:00 Dubai (05:00 UTC, weekdays): a push with the morning briefing to the
 * owner, admins and managers — each person's version only contains what
 * they're allowed to see (managers without finance access get no money).
 * Phone + browser push only (no bell entry, no email): it's a daily glance.
 *
 * Vercel Cron → everyone, once per day (a retried run never pushes twice).
 * A signed-in manager calling it → sends the briefing to themselves only
 * (a "send me a test").  Response: counts only.
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const day = dubaiToday()

  try {
    if (auth.user) {
      const { data: me } = await db.from('profiles').select('role').eq('id', auth.user.id).single()
      const viewer = await viewerFor(db, auth.user.id, me?.role ?? 'manager')
      const text = briefingPushText(shapeBriefing(await gatherBriefing(db), viewer))
      await sendBrowserPush([viewer.id], { ...text, href: '/briefing', tag: 'briefing' })
      return NextResponse.json({ success: true, test: true, sent: 1 })
    }

    const { data: claimed } = await db.from('cockpit_runs')
      .upsert({ job: 'morning-briefing', run_key: day }, { onConflict: 'job,run_key', ignoreDuplicates: true })
      .select('job')
    if (!claimed?.length) return NextResponse.json({ success: true, skipped: 'already sent today' })

    await ensureAdsFresh(db)
    const raw = await gatherBriefing(db)
    const viewers = await managerViewers(db)
    let sent = 0
    for (const v of viewers) {
      const text = briefingPushText(shapeBriefing(raw, v))
      await sendBrowserPush([v.id], { ...text, href: '/briefing', tag: 'briefing' }).then(() => { sent++ }).catch(() => {})
    }
    await db.from('cockpit_runs').update({ result: { sent } }).eq('job', 'morning-briefing').eq('run_key', day)
    return NextResponse.json({ success: true, sent })
  } catch (e) {
    // Let a retry try again.
    if (!auth.user) await db.from('cockpit_runs').delete().eq('job', 'morning-briefing').eq('run_key', day)
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
