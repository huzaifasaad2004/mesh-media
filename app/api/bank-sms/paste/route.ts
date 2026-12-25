import { NextRequest, NextResponse } from 'next/server'
import { requireFinanceWrite, serviceRole } from '@/lib/apiAuth'
import { ingestBankText } from '@/lib/bankSmsIngest'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** POST /api/bank-sms/paste — { text } pasted in the app (signed-in user).
 *  Same handling as the Shortcuts link, without needing a key. */
export async function POST(req: NextRequest) {
  const auth = await requireFinanceWrite()
  if ('res' in auth) return auth.res
  const b = await req.json().catch(() => ({}))
  const r = await ingestBankText(serviceRole(), auth.user.id, String(b?.text ?? ''))
  return NextResponse.json(r.body, { status: r.status, headers: { 'Cache-Control': 'no-store' } })
}
