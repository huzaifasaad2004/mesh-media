self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  // Answerable notifications (approvals, leave, content sign-off) carry the
  // in-app notification id + up to two buttons (lib/push.ts).
  const actions = Array.isArray(data.actions) && data.notificationId ? data.actions.slice(0, 2) : []
  event.waitUntil(self.registration.showNotification(data.title || 'Mesh Chat', {
    body: data.body || 'You have a new message',
    icon: '/icon-192.png',
    badge: '/favicon-32.png',
    tag: data.tag || 'mesh-chat',
    data: { href: data.href || '/chat', notificationId: data.notificationId || null },
    // Approvals keep their buttons on screen; new ad leads stay until someone acts.
    ...(actions.length ? { actions, requireInteraction: true } : { requireInteraction: !!data.urgent }),
    renotify: !!data.urgent,
  }))
})

/** Approve / Reject straight from the notification: the same role-checked
 *  endpoint as the bell menu, sent with this browser's own session cookie
 *  (same origin only). The result shows as a quiet follow-up notification. */
async function answer(notificationId, action, href) {
  let title = action === 'approve' ? 'Approved ✓' : 'Rejected'
  let body = ''
  try {
    const res = await fetch(`/api/notifications/${encodeURIComponent(notificationId)}/action`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
      title = res.status === 401 ? 'Sign in to answer this' : 'Couldn’t do that'
      body = json.error || 'Open Mesh Media to try again.'
    } else {
      body = json.message || ''
    }
  } catch {
    title = 'Couldn’t do that'
    body = 'No connection — open Mesh Media to try again.'
  }
  await self.registration.showNotification(title, {
    body, icon: '/icon-192.png', badge: '/favicon-32.png', tag: `answer-${notificationId}`, data: { href },
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  if ((event.action === 'approve' || event.action === 'reject') && data.notificationId) {
    event.waitUntil(answer(data.notificationId, event.action, data.href || '/approvals'))
    return
  }
  const href = new URL(data.href || '/chat', self.location.origin).href
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const existing = windows.find((client) => client.url.startsWith(self.location.origin))
    if (existing) return existing.focus().then(() => existing.navigate(href))
    return clients.openWindow(href)
  }))
})
