import { NextRequest, NextResponse } from 'next/server'
import { requireContentApprove, serviceRole } from '@/lib/apiAuth'
import { undoContentForward } from '@/lib/contentReview'

// Pull a post back from the client (within 48h, before they answer).
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireContentApprove()
  if ('res' in auth) return auth.res
  const result = await undoContentForward(serviceRole(auth.user.id), { id: params.id, user: auth.user })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status === 409 ? 400 : result.status })
  return NextResponse.json(result.item)
}
