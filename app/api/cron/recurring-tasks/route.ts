import { NextRequest, NextResponse } from 'next/server'
import { requireCronOrManager } from '@/lib/cron'
import { serviceRole } from '@/lib/apiAuth'
import { dubaiToday } from '@/lib/taskDates'
import { generateSeries, SERIES_COLUMNS, type SeriesRow } from '@/lib/taskSeries'

export const maxDuration = 300

/**
 * Daily (00:30 Dubai): creates the upcoming occurrences of every active
 * repeating task / repeating template, ahead of time (each series' lead
 * days). Idempotent — tasks carry a unique recurrence key, so a re-run or a
 * manual "run now" never duplicates anything. Also tidies small bookkeeping
 * tables (offline-replay receipts > 30 days, expired My Day snoozes).
 */
export async function GET(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const today = dubaiToday()

  const { data, error } = await db.from('task_series').select(SERIES_COLUMNS).eq('active', true).limit(2000)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  let created = 0
  const failures: { id: string; error: string }[] = []
  for (const series of (data ?? []) as SeriesRow[]) {
    // A series that ended stops for good.
    if (series.ends_on && series.ends_on < today) {
      await db.from('task_series').update({ active: false }).eq('id', series.id)
      continue
    }
    try {
      created += (await generateSeries(db, series, today)).created.length
    } catch (e) {
      failures.push({ id: series.id, error: e instanceof Error ? e.message : String(e) })
    }
  }

  await Promise.all([
    db.from('request_idempotency').delete().lt('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString()),
    db.from('task_snoozes').delete().lte('until', today),
  ]).catch(() => null)

  return NextResponse.json({ success: true, series: data?.length ?? 0, created, failures })
}
