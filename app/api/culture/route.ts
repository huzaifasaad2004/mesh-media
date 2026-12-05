import { NextRequest, NextResponse } from 'next/server'
import { MANAGERS, requireStaff, serviceRole } from '@/lib/apiAuth'
import { isAdmin } from '@/lib/roles'
import { dubaiStart, dubaiToday, isMonth, shiftMonth } from '@/lib/cockpit/dates'
import { getCultureSettings, optedOutIds, VALUE_TAGS } from '@/lib/culture/settings'
import { CULTURE_STAFF_ROLES, POINTS, buildBoards, computeCultureStats } from '@/lib/culture/stats'
import { BADGES } from '@/lib/culture/badges'
import { listShoutouts } from '@/lib/culture/shoutouts'

export const dynamic = 'force-dynamic'

/**
 * Culture: my streak and numbers, badges, the monthly leaderboard (top 3 +
 * my own position only) and shout-outs.
 *   ?view=home  — the compact home-screen card (my numbers + latest shout-outs)
 *   ?month=YYYY-MM (default this month)
 */
export async function GET(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const raw = req.nextUrl.searchParams.get('month')
  const thisMonth = dubaiToday().slice(0, 7)
  const month = isMonth(raw) && raw <= thisMonth ? raw : thisMonth
  const home = req.nextUrl.searchParams.get('view') === 'home'
  const me = auth.user.id

  try {
    const settings = await getCultureSettings(db)
    const manager = MANAGERS.includes(auth.role)
    const can = {
      admin: isAdmin(auth.role),
      manage: manager,
      give: settings.enabled && (manager || settings.peer_shoutouts),
    }
    const { data: pref } = await db.from('culture_prefs').select('leaderboard_opt_out').eq('user_id', me).maybeSingle()
    const base = {
      enabled: settings.enabled,
      settings: { ...settings, tv_show_revenue: can.admin ? settings.tv_show_revenue : undefined },
      can, month, this_month: thisMonth, me: me,
      opted_out: pref?.leaderboard_opt_out === true,
    }
    if (!settings.enabled) return NextResponse.json({ ...base, stats: null, boards: null, badges: [], shoutouts: [], people: [] })

    const { data: team } = await db.from('profiles').select('id, full_name, email, avatar_url')
      .in('role', CULTURE_STAFF_ROLES).is('archived_at', null).order('full_name')
    const people = (team ?? []).filter((p: any) => p.id !== me)
      .map((p: any) => ({ id: p.id, name: p.full_name || p.email || 'Team member', avatar_url: p.avatar_url ?? null }))

    const { data: earned } = await db.from('culture_badges').select('badge_key, awarded_at, detail').eq('user_id', me)
    const earnedMap = new Map((earned ?? []).map((b: any) => [b.badge_key, b]))
    const badges = BADGES.map((b) => ({
      ...b, earned: earnedMap.has(b.key), awarded_at: (earnedMap.get(b.key) as any)?.awarded_at ?? null, detail: (earnedMap.get(b.key) as any)?.detail ?? null,
    }))

    if (home) {
      const [{ people: mine }, shoutouts] = await Promise.all([
        computeCultureStats(db, thisMonth, { userIds: [me] }),
        listShoutouts(db, { since: new Date(Date.now() - 30 * 86400_000).toISOString(), limit: 3, viewer: { id: me, role: auth.role } }),
      ])
      const weekAgo = Date.now() - 7 * 86400_000
      return NextResponse.json({
        ...base, stats: mine[0] ?? null, shoutouts, people, value_tags: VALUE_TAGS,
        new_badges: badges.filter((b) => b.earned && b.awarded_at && Date.parse(b.awarded_at) > weekAgo),
      })
    }

    const [{ people: everyone, today }, shoutouts, optedOut] = await Promise.all([
      computeCultureStats(db, month),
      listShoutouts(db, { since: dubaiStart(`${month}-01`), limit: 60, viewer: { id: me, role: auth.role } })
        .then((list) => list.filter((s) => s.created_at < dubaiStart(`${shiftMonth(month, 1)}-01`))),
      optedOutIds(db),
    ])
    const boards = settings.leaderboard_enabled ? buildBoards(everyone, me, optedOut) : null
    return NextResponse.json({
      ...base, today, stats: everyone.find((p) => p.user_id === me) ?? null,
      boards, badges, shoutouts, people, value_tags: VALUE_TAGS, points: POINTS,
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t load culture' }, { status: 500 })
  }
}
