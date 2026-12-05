import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { notifyUsers } from '@/lib/notify'
import { canSeeTask } from '@/lib/taskVisibility'
import { personCanSeeTask, taskAudience } from '@/lib/taskAudience'
import { idempotent } from '@/lib/idempotency'

const COMMENT_SELECT = '*, author:profiles(full_name, avatar_url)'
const clip = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// RLS-scoped: managers+/viewer see all comments, a member only sees
// comments on tasks assigned to them (same scoping as the tasks table), and
// private/managers-only tasks follow their visibility. Opening the comments
// marks them read for the caller (clears the unread badge).
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { data, error } = await auth.db
    .from('task_comments')
    .select(COMMENT_SELECT)
    .eq('task_id', params.id)
    .order('created_at', { ascending: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  // Best effort — RLS only lets you mark tasks you can see.
  await auth.db.from('task_comment_reads')
    .upsert({ user_id: auth.user.id, task_id: params.id, last_read_at: new Date().toISOString() }, { onConflict: 'user_id,task_id' })
    .then(() => null, () => null)
  return NextResponse.json(data)
}

// Body: { comment, parent_id?, mention_user_ids? }
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  // Staff only — clients/contractors used to be able to comment on any task id.
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  if (auth.role === 'viewer') return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  // Safe to replay: comments written offline on the phone carry an Idempotency-Key.
  return idempotent(req, auth.user.id, `tasks:comment:${params.id}`, async () => {
    const body = await req.json().catch(() => ({}))
    const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
    if (!comment) return NextResponse.json({ error: 'Comment cannot be empty' }, { status: 400 })
    if (comment.length > 5000) return NextResponse.json({ error: 'Keep comments under 5,000 characters' }, { status: 400 })

    const db = serviceRole()
    const { data: task } = await db.from('tasks').select('id, title, assigned_to, created_by, visibility').eq('id', params.id).single()
    if (!task || !canSeeTask(task, auth.user.id, auth.role)) return NextResponse.json({ error: 'Task not found' }, { status: 404 })

    // A member may only comment on a task actually assigned to them (or their
    // own to-do) — managers+ can comment on anything they can see, mirroring RLS.
    if (auth.role === 'member' && task.assigned_to !== auth.user.id && task.created_by !== auth.user.id) {
      return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
    }

    // Replies hang off the top comment of a thread (one level deep).
    let parentId: string | null = null
    let threadPeople: string[] = []
    if (typeof body.parent_id === 'string' && body.parent_id) {
      const { data: parent } = await db.from('task_comments').select('id, task_id, parent_id, author_id').eq('id', body.parent_id).maybeSingle()
      if (!parent || parent.task_id !== task.id) return NextResponse.json({ error: 'The comment you replied to was deleted' }, { status: 400 })
      parentId = parent.parent_id ?? parent.id
      const { data: thread } = await db.from('task_comments').select('author_id').or(`id.eq.${parentId},parent_id.eq.${parentId}`)
      threadPeople = Array.from(new Set((thread ?? []).map((c: { author_id: string | null }) => c.author_id).filter((id: string | null): id is string => !!id)))
    }

    // Only people who can already see this task can be mentioned — a private
    // task has nobody to mention, and nobody is pulled into a task they
    // can't open (that would leak its title and this comment).
    const audience = await taskAudience(db, task)
    const audienceIds = new Set(audience.map((p) => p.id))
    const requested: string[] = Array.isArray(body.mention_user_ids) ? body.mention_user_ids.filter((id: unknown): id is string => typeof id === 'string') : []
    const mentions = Array.from(new Set(requested)).filter((id) => audienceIds.has(id) && id !== auth.user.id).slice(0, 20)

    const { data, error } = await db.from('task_comments').insert({
      task_id: params.id, author_id: auth.user.id, comment, parent_id: parentId, mentions,
    }).select(COMMENT_SELECT).single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    // Writing a comment means you've read everything up to it.
    await db.from('task_comment_reads')
      .upsert({ user_id: auth.user.id, task_id: task.id, last_read_at: new Date().toISOString() }, { onConflict: 'user_id,task_id' })
      .then(() => null, () => null)

    const author = data.author?.full_name ?? 'Someone'
    const href = `/tasks?task=${task.id}`
    const canSee = (id: string) => {
      const person = audience.find((p) => p.id === id)
      return !!person && personCanSeeTask(task, person)
    }

    // 1. Mentioned people.
    if (mentions.length) {
      await notifyUsers(db, {
        userIds: mentions,
        title: `${author} mentioned you`,
        body: `On “${task.title}”: ${clip(comment)}`,
        href, category: 'task_feedback', entityType: 'task', entityId: task.id, actions: ['reply'],
      })
    }
    const already = new Set([auth.user.id, ...mentions])

    // 2. Everyone else in the thread you replied to.
    const repliedTo = threadPeople.filter((id) => !already.has(id) && canSee(id))
    if (repliedTo.length) {
      await notifyUsers(db, {
        userIds: repliedTo,
        title: `${author} replied in a thread`,
        body: `On “${task.title}”: ${clip(comment)}`,
        href, category: 'task_feedback', entityType: 'task', entityId: task.id, actions: ['reply'], email: false,
      })
      repliedTo.forEach((id) => already.add(id))
    }

    // 3. Whoever else is party to this task — the assignee and whoever created it.
    const recipients = Array.from(new Set([task.assigned_to, task.created_by].filter((id: string | null): id is string => !!id)))
      .filter((id) => !already.has(id) && canSee(id))
    if (recipients.length) {
      await notifyUsers(db, {
        userIds: recipients,
        title: 'New feedback on a task',
        body: `${author} on "${task.title}": ${clip(comment)}`,
        href, category: 'task_feedback', entityType: 'task', entityId: task.id, actions: ['reply'],
      })
    }

    return NextResponse.json(data)
  })
}
