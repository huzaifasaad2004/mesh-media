import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { isAdmin, isStaff, type Role } from '@/lib/roles'
import { hasPermission } from '@/lib/permissions'
import { userForBankKey } from '@/lib/bankSms'
import { ingestBankText } from '@/lib/bankSmsIngest'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** Shortcuts can send the text as JSON, a form or plain text — take any. */
async function readText(req: NextRequest): Promise<string> {
  const type = req.headers.get('content-type') ?? ''
  try {
    if (type.includes('application/json')) {
      const b = await req.json()
      return String(b?.text ?? b?.message ?? b?.content ?? b?.body ?? '')
    }
    if (type.includes('form')) {
      const f = await req.formData()
      return String(f.get('text') ?? f.get('message') ?? f.get('content') ?? '')
    }
    return await req.text()
  } catch {
    return ''
  }
}

/**
 * POST /api/bank-sms/ingest — the iPhone's Shortcuts automation hands in a bank
 * text. No staff session: the personal key (header `Authorization: Bearer …`,
 * `x-mesh-key`, or `?key=`) is checked against its stored hash, and the person
 * must still be allowed to add expenses. Only card purchases / debits are kept
 * (codes, credits and declines are dropped unread-and-unsaved); each one
 * becomes a pending item plus a phone notification with buttons.
 * Middleware lists this path as public for exactly this reason.
 */
export async function POST(req: NextRequest) {
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  const key = bearer || req.headers.get('x-mesh-key') || req.nextUrl.searchParams.get('key')
  const db = serviceRole()
  const userId = await userForBankKey(db, key)
  if (!userId) return json({ error: 'This bank-texts key isn’t active — make a new one in the Mesh Media app' }, 401)

  const { data: profile } = await db.from('profiles').select('role, archived_at').eq('id', userId).maybeSingle()
  const role = (profile?.role ?? 'client') as Role
  const allowed = !profile?.archived_at && (isAdmin(role) || (isStaff(role) && await hasPermission(db, userId, role, 'finance.write')))
  if (!allowed) return json({ error: 'Not allowed to add expenses' }, 403)

  const r = await ingestBankText(db, userId, await readText(req))
  return json(r.body, r.status)
}
