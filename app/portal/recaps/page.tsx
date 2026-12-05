import Link from 'next/link'
import { PortalRecapList } from '@/components/portal/PortalRecapReels'

export const dynamic = 'force-dynamic'

/** The client's monthly recap reels (shared by the team). */
export default function PortalRecapsPage() {
  return (
    <div>
      <Link href="/portal" className="text-xs text-taupe-500 hover:text-ink">← Home</Link>
      <h1 className="mt-1 text-3xl font-semibold text-ink" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>Monthly recaps</h1>
      <p className="mb-6 mt-1 text-sm text-taupe-600">Your month with us, in 30 seconds.</p>
      <PortalRecapList />
    </div>
  )
}
