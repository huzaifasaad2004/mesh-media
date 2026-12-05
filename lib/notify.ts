import { Resend } from 'resend'
import type { SupabaseClient } from '@supabase/supabase-js'
import { COMPANY } from '@/lib/company'
import { sendBrowserPush } from '@/lib/push'

/** Keep in sync with the notification_preferences CHECK constraint
 *  (extended through phase51_chat_notifications.sql). */
export type NotifyCategory = 'task_assignment' | 'approval_request' | 'content_review' | 'critical_alert' | 'task_feedback' | 'meeting' | 'chat'
  // Shout-outs and badges (lib/culture/*): always sent with email: false,
  // so it never needs a notification_preferences row.
  | 'culture'
export type NotificationAction = 'approve' | 'reject' | 'complete' | 'reply'

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#039;')

/**
 * Creates the existing in-app notification rows, then — unless the
 * recipient has opted out for this category — also emails them via
 * Resend. `db` must be a service-role client (recipients other than
 * the caller aren't readable under RLS). Returns the inserted rows
 * ({ id, user_id }) — the phone push carries each id so its buttons work.
 */
export type PushCategory = 'approval' | 'task' | 'reply' | 'content' | 'lead'

/** Which phone-notification buttons fit these actions (see lib/push.ts). */
function pushCategory(actions: NotificationAction[] = []): PushCategory | undefined {
  if (actions.includes('approve') || actions.includes('reject')) return 'approval'
  if (actions.includes('complete')) return 'task'
  if (actions.includes('reply')) return 'reply'
  return undefined
}

export async function notifyUsers(db: SupabaseClient, opts: {
  userIds: (string | null | undefined)[]
  title: string
  body?: string | null
  href?: string | null
  category: NotifyCategory
  /** 'leave' / 'content' answer via POST /api/notifications/[id]/action too
   *  (see 20261206120000_people_ops.sql for the allowed values). */
  entityType?: 'approval' | 'task' | 'leave' | 'content'
  entityId?: string
  actions?: NotificationAction[]
  /** Override the phone button set picked from `actions` — e.g. 'content'
   *  shows "Send to client / Send back" instead of "Approve / Decline". */
  pushCategory?: PushCategory
  /** false = in-app + phone only (no email) — for frequent FYI alerts. */
  email?: boolean
  /** false = caller sends its own phone push (e.g. chat, with nicer titles). */
  push?: boolean
  /** Rings through: iOS time-sensitive, Android "New leads" high-priority
   *  channel with its own sound (see lib/push.ts). For new ad leads. */
  urgent?: boolean
  /** Phone app extras for pushCategory 'lead' (Call / WhatsApp / Snooze):
   *  the data those buttons need (leadId, phone, wa link). */
  pushData?: Record<string, unknown>
}): Promise<{ id: string; user_id: string }[]> {
  const ids = Array.from(new Set(opts.userIds.filter((id): id is string => !!id)))
  if (ids.length === 0) return []

  const { data: inserted } = await db.from('notifications').insert(ids.map(id => ({
    user_id: id, title: opts.title, body: opts.body ?? null, href: opts.href ?? null,
    entity_type: opts.entityType ?? null, entity_id: opts.entityId ?? null,
    available_actions: opts.actions ?? [],
  }))).select('id, user_id')
  const rows = (inserted ?? []) as { id: string; user_id: string }[]

  // Phone (Mesh Media app) and browser push for every in-app notification.
  // With actions, the phone push carries the notification id + a category so
  // its buttons (Approve / Decline / Mark done) can answer it directly.
  const category = opts.pushCategory ?? (opts.actions?.length ? pushCategory(opts.actions) : undefined)
  if (opts.push !== false) await sendBrowserPush(ids, {
    title: opts.title, body: opts.body ?? '', href: opts.href ?? '/dashboard', tag: opts.category,
    ...(opts.urgent ? { urgent: true } : {}),
    ...(opts.pushData ? { data: opts.pushData } : {}),
    ...(category && rows.length ? {
      categoryId: category,
      notificationIds: Object.fromEntries(rows.map((r) => [r.user_id, r.id])),
    } : {}),
  }).catch(() => {})

  if (opts.email === false || !process.env.RESEND_API_KEY) return rows

  const [{ data: profiles }, { data: prefs }] = await Promise.all([
    db.from('profiles').select('id, email').in('id', ids),
    db.from('notification_preferences').select('user_id, email_enabled').in('user_id', ids).eq('category', opts.category),
  ])
  const optedOut = new Set((prefs ?? []).filter((p: any) => !p.email_enabled).map((p: any) => p.user_id))
  const recipients = (profiles ?? []).filter((p: any) => p.email && !optedOut.has(p.id))
  if (recipients.length === 0) return rows

  const resend = new Resend(process.env.RESEND_API_KEY)
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae'
  await Promise.all(recipients.map((r: any) => resend.emails.send({
    from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'hello@m3m.ae'}>`,
    to: r.email,
    subject: opts.title,
    html: `<!DOCTYPE html><html><body style="font-family:Inter,Arial,sans-serif;background:#f5f5f5;margin:0;">
<div style="max-width:520px;margin:32px auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08);">
  <div style="background:#6E1318;padding:24px 32px;"><h1 style="color:#fff;margin:0;font-size:18px;">${COMPANY.name}</h1></div>
  <div style="padding:24px 32px;font-size:14px;line-height:1.6;color:#1a1a1a;">
    <p style="font-weight:600;margin:0 0 8px;">${escapeHtml(opts.title)}</p>
    ${opts.body ? `<p style="color:#555;margin:0 0 16px;">${escapeHtml(opts.body)}</p>` : ''}
    ${opts.href ? `<p><a href="${baseUrl}${opts.href}" style="display:inline-block;background:#6E1318;color:#fff;text-decoration:none;padding:11px 22px;border-radius:8px;font-weight:600;">Open in Agency OS →</a></p>` : ''}
  </div>
  <div style="background:#f9f9f9;border-top:1px solid #eee;padding:14px 32px;font-size:11px;color:#999;text-align:center;">${COMPANY.name} · manage email alerts in the bell menu → Notification settings</div>
</div>
</body></html>`,
  }).catch(() => {})))
  return rows
}

/** Ids of people in these roles, minus whoever did the thing. */
export async function staffIds(db: SupabaseClient, roles: string[] = ['owner', 'admin'], exclude?: string | null) {
  const { data } = await db.from('profiles').select('id').in('role', roles)
  return (data ?? []).map((p: any) => p.id as string).filter((id) => id !== exclude)
}
