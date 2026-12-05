import { NextRequest, NextResponse } from 'next/server'
import { requireTasksManage, serviceRole } from '@/lib/apiAuth'
import { previewOf, resolvePlan } from '@/lib/taskTemplateServer'

/**
 * What a template would create — titles, due dates, who gets what — without
 * creating anything. Body: { template_id, client_id?, project_id?, month?,
 * start?, end?, quantities?, people?, role_people?, visibility? }
 */
export async function POST(req: NextRequest) {
  const auth = await requireTasksManage()
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  try {
    const resolved = await resolvePlan(serviceRole(), body)
    return NextResponse.json(previewOf(resolved))
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Couldn’t preview this template' }, { status: 400 })
  }
}
