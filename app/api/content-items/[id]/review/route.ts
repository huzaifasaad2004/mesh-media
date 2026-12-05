import { NextRequest, NextResponse } from 'next/server'
import { requireContentApprove, serviceRole } from '@/lib/apiAuth'
import { reviewContentItem } from '@/lib/contentReview'

// Body: { decision: 'forward' | 'reject', comment?: string }
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireContentApprove()
  if ('res' in auth) return auth.res

  const { decision, comment } = await req.json()
  const result = await reviewContentItem(serviceRole(auth.user.id), {
    id: params.id, decision, comment, user: auth.user,
    baseUrl: process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status === 409 ? 400 : result.status })
  return NextResponse.json(result.item)
}
