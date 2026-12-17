import webpush from 'web-push'
import { serviceRole } from '@/lib/apiAuth'

type PushPayload = {
  title: string; body: string; href: string; tag?: string
  /** Phone app only: in-app notification id per recipient (user id → id), so
   *  action buttons can answer it (POST /api/notifications/[id]/action). */
  notificationIds?: Record<string, string>
  /** iOS/Android category with buttons — 'approval' (Approve/Decline),
   *  'content' (Send to client/Send back), 'task' (Mark done/Reply), 'reply'
   *  (Reply), 'lead' (Call/WhatsApp/Snooze), 'bank' (Add as expense/Not
   *  company — carries data.bankItemId instead). Only sent together with that
   *  recipient's notificationId (or a bankItemId). Browsers that support notification buttons
   *  get Approve/Reject for 'approval' and 'content' (public/push-sw.js). */
  categoryId?: 'approval' | 'task' | 'reply' | 'content' | 'lead' | 'bank'
  /** Rings through: iOS time-sensitive (breaks through Focus), Android
   *  high-priority on the "New leads" channel with its own sound. Only app
   *  builds that registered with the 'lead-alerts' feature get the channel /
   *  sound / buttons; older builds get a normal high-priority alert. */
  urgent?: boolean
  /** Extra data for the phone app (e.g. leadId, phone, wa link for buttons). */
  data?: Record<string, unknown>
}

/** Buttons for browser notifications (Chrome/Edge/Android; Safari ignores them). */
function browserActions(categoryId: PushPayload['categoryId']) {
  if (categoryId === 'approval') return [{ action: 'approve', title: 'Approve' }, { action: 'reject', title: 'Reject' }]
  if (categoryId === 'content') return [{ action: 'approve', title: 'Send to client' }, { action: 'reject', title: 'Send back' }]
  return undefined
}

/** App builds that created the "New leads" channel + 'lead' buttons say so
 *  when they register (see app/api/push/device). */
const supportsLeadAlerts = (r: { user_agent?: string | null }) => !!r.user_agent?.includes('lead-alerts')

function configured() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT || 'mailto:hello@m3m.ae'
  if (!publicKey || !privateKey) return false
  webpush.setVapidDetails(subject, publicKey, privateKey)
  return true
}

/** Phones running the Mesh Media app register an Expo push token in the same
 *  table as browsers (endpoint = the token, p256dh = 'expo'). */
export const isExpoToken = (endpoint: string) => /^Expo(nent)?PushToken\[.+\]$/.test(endpoint)

async function sendExpoPush(rows: { id: string; endpoint: string; user_id?: string; user_agent?: string | null }[], payload: PushPayload) {
  if (!rows.length) return
  const db = serviceRole()
  // Expo accepts up to 100 messages per request; free, no key needed.
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100)
    try {
      const res = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batch.map((r) => {
          const notificationId = r.user_id ? payload.notificationIds?.[r.user_id] : undefined
          const leadAlerts = supportsLeadAlerts(r)
          // The 'lead' buttons (Call / WhatsApp / Snooze) only exist on newer builds.
          const category = payload.categoryId === 'lead' ? (leadAlerts ? 'lead' : undefined) : payload.categoryId
          return {
            to: r.endpoint, title: payload.title, body: payload.body,
            sound: payload.urgent && leadAlerts ? 'new_lead.wav' : 'default',
            data: { href: payload.href, ...(payload.data ?? {}), ...(notificationId ? { notificationId } : {}) },
            ...(payload.tag ? { threadId: payload.tag } : {}),
            // Older app builds ignore an unknown category and show a plain alert.
            ...((notificationId || payload.data?.bankItemId) && category ? { categoryId: category } : {}),
            ...(payload.urgent ? {
              priority: 'high', interruptionLevel: 'time-sensitive',
              // A channel that doesn't exist on the phone hides the alert — only
              // name it for builds that created it.
              ...(leadAlerts ? { channelId: 'new-leads' } : {}),
            } : {}),
          }
        })),
      })
      const json: any = await res.json().catch(() => null)
      const tickets: any[] = Array.isArray(json?.data) ? json.data : []
      const dead = batch.filter((_, j) => tickets[j]?.details?.error === 'DeviceNotRegistered').map((r) => r.id)
      if (dead.length) await db.from('browser_push_subscriptions').delete().in('id', dead)
    } catch (error: any) {
      console.error('Expo push failed', error?.message ?? error)
    }
  }
}

export async function sendBrowserPush(userIds: string[], payload: PushPayload) {
  if (!userIds.length) return
  const db = serviceRole()
  const { data: all } = await db.from('browser_push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth, user_agent').in('user_id', userIds)
  const phones = (all ?? []).filter((s) => isExpoToken(s.endpoint))
  const browsers = (all ?? []).filter((s) => !isExpoToken(s.endpoint))

  await sendExpoPush(phones, payload)
  if (!browsers.length || !configured()) return
  await Promise.all(browsers.map(async (subscription) => {
    // With an answerable notification for this person, the browser shows
    // Approve / Reject; the service worker calls the same role-checked
    // action endpoint as the bell menu.
    const notificationId = payload.notificationIds?.[subscription.user_id]
    const actions = notificationId ? browserActions(payload.categoryId) : undefined
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      }, JSON.stringify({
        title: payload.title, body: payload.body, href: payload.href, tag: payload.tag,
        ...(actions ? { notificationId, actions } : {}),
        ...(payload.urgent ? { urgent: true } : {}),
      }), { TTL: 3600, ...(payload.urgent ? { urgency: 'high' as const } : {}) })
    } catch (error: any) {
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        await db.from('browser_push_subscriptions').delete().eq('id', subscription.id)
      } else {
        console.error('Browser push failed', error?.statusCode ?? error?.message ?? error)
      }
    }
  }))
}
