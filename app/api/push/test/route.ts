import { NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { isExpoToken, sendBrowserPush } from '@/lib/push'

/** "Send a test notification" in the phone app's notification settings:
 *  pushes to every device the caller has registered and reports how many. */
export async function POST() {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const { data } = await serviceRole().from('browser_push_subscriptions').select('endpoint').eq('user_id', auth.user.id)
  const phones = (data ?? []).filter((s) => isExpoToken(s.endpoint)).length
  await sendBrowserPush([auth.user.id], {
    title: 'Notifications are working', body: 'This is how Mesh Media alerts will look on this phone.', href: '/dashboard', tag: 'test',
  })
  return NextResponse.json({ ok: true, phones, devices: data?.length ?? 0 })
}
