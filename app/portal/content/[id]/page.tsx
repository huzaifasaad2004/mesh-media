import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import PostReview from '@/components/content/PostReview'

export const dynamic = 'force-dynamic'

// The post itself is read with the client's own session (RLS), so a client
// can only ever open their own posts — and only once they've been sent to them.
export default function PortalPostPage({ params }: { params: { id: string } }) {
  return (
    <div className="space-y-4">
      <Link href="/portal/content" className="inline-flex items-center gap-1 text-sm text-taupe-600 hover:text-ink">
        <ChevronLeft className="w-4 h-4" /> Content calendar
      </Link>
      <PostReview itemId={params.id} mode="client" />
    </div>
  )
}
