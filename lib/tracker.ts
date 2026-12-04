import type { SupabaseClient } from '@supabase/supabase-js'

/** Mesh Tracker settings sent to the desktop app on every heartbeat. */
export const TRACKER_SETTINGS = { interval_minutes: 10, idle_minutes: 10, screenshots: true }
export const TRACKER_BUCKET = 'tracker-screenshots'
export const TRACKER_RETENTION_DAYS = 30
export const TRACKER_VIEWERS = ['owner', 'admin', 'manager']

/** Start/end (UTC ISO) of a calendar day in Dubai (UTC+4, no DST). */
export function dubaiDayRange(day?: string | null) {
  const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)
  const start = new Date(`${d}T00:00:00+04:00`)
  return { day: d, start: start.toISOString(), end: new Date(start.getTime() + 86400_000).toISOString() }
}

/** Short-lived links to screenshots (bucket is private). */
export async function signShots(db: SupabaseClient, paths: string[], seconds = 3600) {
  const unique = Array.from(new Set(paths.filter(Boolean)))
  if (!unique.length) return {} as Record<string, string>
  const { data } = await db.storage.from(TRACKER_BUCKET).createSignedUrls(unique, seconds)
  return Object.fromEntries((data ?? []).filter((x) => x.signedUrl && x.path).map((x) => [x.path!, x.signedUrl]))
}

export const activityPct = (active: number, tracked: number) => (tracked > 0 ? Math.round((Math.min(active, tracked) / tracked) * 100) : null)
