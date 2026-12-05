import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { requireCronOrManager } from '@/lib/cron'
import { runCompetitorWatch } from '@/lib/contentEngine/competitors'

export const runtime = 'nodejs'
export const maxDuration = 300

/** Weekly (vercel.json, Monday 04:00 UTC = 08:00 Dubai): every client's
 *  competitors → live Meta Ad Library ads → Gemini digest → one in-app +
 *  phone notification to owners / admins / managers. */
async function run(req: NextRequest) {
  const auth = await requireCronOrManager(req)
  if ('res' in auth) return auth.res
  const result = await runCompetitorWatch(serviceRole())
  return NextResponse.json({ ok: true, ...result })
}

export const GET = run
export const POST = run
