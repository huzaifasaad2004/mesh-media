import http2 from 'node:http2'
import crypto from 'node:crypto'
import { serviceRole } from '@/lib/apiAuth'

/**
 * Live Activities on a locked iPhone (iOS 17.2+ "push-to-start").
 *
 * Normal phone alerts go through Expo's push service (lib/push.ts). Expo
 * can't start a Live Activity, so for the new-lead countdown we talk to
 * Apple's push service (APNs) directly — free, but it needs an APNs key from
 * the Apple Developer account in Vercel env:
 *   APNS_KEY_ID      – the key's 10-character id
 *   APNS_TEAM_ID     – the Apple team id
 *   APNS_AUTH_KEY    – the .p8 file's contents (newlines may be written as \n)
 *   APNS_BUNDLE_ID   – optional, defaults to ae.m3m.app
 *   APNS_ENV         – optional, 'sandbox' for development builds
 * Without them everything here quietly does nothing (the countdown still
 * appears when the app is open — see the app's src/features/live).
 *
 * The activity type and layout come from expo-widgets in the app:
 * attributes type "LiveActivityAttributes", content-state { name, props }
 * where props is the JSON the layout receives.
 */

type Config = { keyId: string; teamId: string; key: string; bundleId: string; host: string }

function config(): Config | null {
  const keyId = process.env.APNS_KEY_ID
  const teamId = process.env.APNS_TEAM_ID
  const raw = process.env.APNS_AUTH_KEY
  if (!keyId || !teamId || !raw) return null
  return {
    keyId, teamId,
    key: raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw,
    bundleId: process.env.APNS_BUNDLE_ID || 'ae.m3m.app',
    host: process.env.APNS_ENV === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com',
  }
}

export const apnsConfigured = () => !!config()

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

// APNs wants the same token reused for 20–60 minutes.
let cached: { jwt: string; at: number; keyId: string } | null = null
function providerToken(c: Config) {
  if (cached && cached.keyId === c.keyId && Date.now() - cached.at < 40 * 60_000) return cached.jwt
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: c.keyId }))
  const claims = b64url(JSON.stringify({ iss: c.teamId, iat: Math.floor(Date.now() / 1000) }))
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: c.key, dsaEncoding: 'ieee-p1363' })
  const jwt = `${header}.${claims}.${b64url(signature)}`
  cached = { jwt, at: Date.now(), keyId: c.keyId }
  return jwt
}

type Result = { token: string; status: number; reason?: string }

/** Sends one Live Activity payload to many devices over one HTTP/2 connection. */
async function sendLiveActivity(tokens: string[], payload: object): Promise<Result[]> {
  const c = config()
  if (!c || !tokens.length) return []
  const jwt = providerToken(c)
  const client = http2.connect(c.host)
  client.on('error', () => {})
  const body = JSON.stringify(payload)
  try {
    return await Promise.all(tokens.map((token) => new Promise<Result>((resolve) => {
      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': `${c.bundleId}.push-type.liveactivity`,
        'apns-push-type': 'liveactivity',
        'apns-priority': '10',
        'content-type': 'application/json',
      })
      let status = 0
      let text = ''
      const timer = setTimeout(() => { req.close(); resolve({ token, status: 0, reason: 'timeout' }) }, 8000)
      req.on('response', (h) => { status = Number(h[':status'] ?? 0) })
      req.setEncoding('utf8')
      req.on('data', (d) => { text += d })
      req.on('end', () => {
        clearTimeout(timer)
        let reason: string | undefined
        try { reason = text ? JSON.parse(text)?.reason : undefined } catch { /* empty body on success */ }
        resolve({ token, status, reason })
      })
      req.on('error', () => { clearTimeout(timer); resolve({ token, status: 0, reason: 'network' }) })
      req.end(body)
    })))
  } finally {
    client.close()
  }
}

export type LeadCountdownProps = {
  leadId: string
  name: string
  detail: string | null
  /** ms since epoch: when the clock started / when it runs out. */
  startedAt: number
  deadline: number
}

/**
 * Puts a "call this lead" countdown on the lock screen / Dynamic Island of
 * each person's iPhone (when they have the new app build and APNs is set
 * up). Never throws. Tokens Apple says are dead are removed.
 */
export async function startLeadLiveActivities(userIds: string[], lead: LeadCountdownProps) {
  try {
    if (!apnsConfigured() || !userIds.length) return
    const db = serviceRole()
    const { data } = await db.from('live_activity_tokens').select('id, token').in('user_id', userIds).eq('kind', 'push_to_start')
    const rows = (data ?? []) as { id: string; token: string }[]
    if (!rows.length) return
    const now = Math.floor(Date.now() / 1000)
    const results = await sendLiveActivity(rows.map((r) => r.token), {
      aps: {
        timestamp: now,
        event: 'start',
        'content-state': { name: 'LeadCountdown', props: JSON.stringify(lead) },
        'attributes-type': 'LiveActivityAttributes',
        attributes: { url: `meshmedia:///crm/${lead.leadId}` },
        alert: { title: `New lead: ${lead.name}`, body: 'Call within 15 minutes' },
        'stale-date': Math.floor(lead.deadline / 1000),
      },
    })
    const dead = results.filter((r) => r.status === 410 || r.reason === 'BadDeviceToken' || r.reason === 'Unregistered').map((r) => r.token)
    if (dead.length) await db.from('live_activity_tokens').delete().in('token', dead)
  } catch (e: any) {
    console.error('Live Activity push failed', e?.message ?? e)
  }
}
