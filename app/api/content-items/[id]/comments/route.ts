import { NextRequest, NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { notifyUsers } from '@/lib/notify'
import { portalUserIds } from '@/lib/portalAuth'
import { CLIENT_STAGES, contentCommentAccess, formatTimestamp } from '@/lib/contentComments'

const COLS = 'id, content_item_id, parent_id, author_id, author_name, author_kind, body, media_index, x_pct, y_pct, video_seconds, resolved_at, created_at'

// GET → every comment on the item, oldest first (threads are built client-side).
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const access = await contentCommentAccess(serviceRole(), auth.db, auth.user.id, auth.role, params.id)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  const { data, error } = await serviceRole().from('content_item_comments').select(COLS)
    .eq('content_item_id', params.id).order('created_at', { ascending: true }).limit(500)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data ?? [], { headers: { 'Cache-Control': 'no-store' } })
}

const pct = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))

// POST { body, parent_id?, media_index?, x_pct?, y_pct?, video_seconds? }
// A pin is x/y (0–100 % of the image) on slide media_index, or a video
// timestamp. Replies (parent_id) never carry a pin of their own.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const admin = serviceRole()
  const access = await contentCommentAccess(admin, auth.db, auth.user.id, auth.role, params.id)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })
  const item = access.item
  // The thread is shared with the client, so it only opens once the post has
  // reached them — a staff note during internal review would leak later.
  if (!CLIENT_STAGES.includes(item.status)) {
    return NextResponse.json({ error: 'Comments open once the post is sent to the client' }, { status: 400 })
  }

  const input = await req.json().catch(() => ({}))
  const body = typeof input?.body === 'string' ? input.body.trim() : ''
  if (!body) return NextResponse.json({ error: 'Write a comment first' }, { status: 400 })
  if (body.length > 4000) return NextResponse.json({ error: 'That comment is too long (4,000 characters max)' }, { status: 400 })

  let parentId: string | null = null
  if (input?.parent_id) {
    const { data: parent } = await admin.from('content_item_comments').select('id, parent_id, content_item_id').eq('id', String(input.parent_id)).maybeSingle()
    if (!parent || parent.content_item_id !== params.id) return NextResponse.json({ error: 'That comment no longer exists' }, { status: 400 })
    parentId = parent.parent_id ?? parent.id // one level of replies
  }

  let x = parentId ? null : pct(input?.x_pct)
  let y = parentId ? null : pct(input?.y_pct)
  const video = parentId ? null : pct(input?.video_seconds)
  const mediaIndex = Math.max(0, Math.min(49, Math.floor(Number(input?.media_index ?? 0)) || 0))
  if ((x === null) !== (y === null)) x = y = null
  if (x !== null && y !== null && (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100)) {
    return NextResponse.json({ error: 'That pin is outside the image' }, { status: 400 })
  }
  if (video !== null && (!Number.isFinite(video) || video < 0 || video > 86400)) {
    return NextResponse.json({ error: 'That video time isn’t valid' }, { status: 400 })
  }

  const { data: me } = await admin.from('profiles').select('full_name, email').eq('id', auth.user.id).maybeSingle()
  const authorName = (me?.full_name || me?.email || (access.kind === 'client' ? item.client?.company_name : 'Mesh Media') || 'Someone').slice(0, 120)

  const { data: comment, error } = await admin.from('content_item_comments').insert({
    content_item_id: params.id,
    parent_id: parentId,
    author_id: auth.user.id,
    author_name: authorName,
    author_kind: access.kind,
    body,
    media_index: mediaIndex,
    x_pct: x === null ? null : Math.round(x * 1000) / 1000,
    y_pct: y === null ? null : Math.round(y * 1000) / 1000,
    video_seconds: video === null ? null : Math.round(video * 100) / 100,
  }).select(COLS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  // Tell the other side. Clients → the item's creator + reviewing manager(s)
  // (app + in-app, no email: pins tend to come in bursts). Staff → the
  // client's portal logins (with email — it's a deliberate reply) and the
  // rest of the team on the item.
  const where = video !== null ? ` at ${formatTimestamp(video)}` : x !== null ? ' (pinned on the image)' : ''
  const snippet = body.length > 140 ? `${body.slice(0, 137)}…` : body
  const team = [item.created_by, item.manager_id, item.assigned_manager_id].filter((id: string | null) => id && id !== auth.user.id)
  try {
    if (access.kind === 'client') {
      await notifyUsers(admin, {
        userIds: team,
        title: `${item.client?.company_name ?? 'The client'} commented on “${item.title}”`,
        body: `${snippet}${where}`,
        href: `/content?item=${params.id}`,
        category: 'content_review',
        email: false,
      })
    } else {
      const clientUsers = (await portalUserIds(item.client_id)).filter((id) => id !== auth.user.id)
      if (clientUsers.length) {
        await notifyUsers(admin, {
          userIds: clientUsers,
          title: `Mesh Media replied on “${item.title}”`,
          body: `${authorName.split(' ')[0]}: ${snippet}`,
          href: `/portal/content/${params.id}`,
          category: 'content_review',
        })
      }
      if (team.length) {
        await notifyUsers(admin, {
          userIds: team,
          title: `${authorName.split(' ')[0]} commented on “${item.title}”`,
          body: `${snippet}${where}`,
          href: `/content?item=${params.id}`,
          category: 'content_review',
          email: false,
        })
      }
    }
  } catch { /* the comment is saved — a failed notification must not lose it */ }

  return NextResponse.json(comment)
}
