import { NextResponse } from 'next/server'
import { requirePayrollRead, serviceRole } from '@/lib/apiAuth'

export const dynamic = 'force-dynamic'

/** DELETE → remove a saved scenario. */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requirePayrollRead()
  if ('res' in auth) return auth.res
  const { error } = await serviceRole(auth.user.id).from('hire_scenarios').delete().eq('id', params.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
