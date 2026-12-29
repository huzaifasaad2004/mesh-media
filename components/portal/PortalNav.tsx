'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BarChart3, CalendarDays, CreditCard, Gift, Home, PackageCheck, CalendarPlus } from 'lucide-react'

/** The client portal's sections. "Results" only shows when the agency
 *  hasn't hidden ad results for this client. */
export default function PortalNav({ showResults, width = 'max-w-5xl' }: { showResults: boolean; width?: string }) {
  const pathname = usePathname() ?? '/portal'
  const items: { href: string; label: string; icon: typeof Home; exact?: boolean }[] = [
    { href: '/portal', label: 'Overview', icon: Home, exact: true },
    { href: '/portal/content', label: 'Content', icon: CalendarDays },
    { href: '/portal/package', label: 'Package', icon: PackageCheck },
    { href: '/portal/billing', label: 'Billing', icon: CreditCard },
    { href: '/portal/book', label: 'Book', icon: CalendarPlus },
    ...(showResults ? [{ href: '/portal/results', label: 'Results', icon: BarChart3 }] : []),
    { href: '/portal/referrals', label: 'Refer', icon: Gift },
  ]
  return (
    <nav className="border-b border-paper-200 bg-paper-0 sticky top-0 z-20" aria-label="Portal sections">
      <div className={`${width} mx-auto px-2 sm:px-4 flex gap-1 overflow-x-auto`} style={{ scrollbarWidth: 'none' }}>
        {items.map(({ href, label, icon: Icon, exact }) => {
          const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`)
          return (
            <Link key={href} href={href} aria-current={active ? 'page' : undefined}
              className={`relative flex items-center gap-1.5 px-3 py-3 text-sm whitespace-nowrap transition-colors ${active ? 'text-ink font-medium' : 'text-taupe-500 hover:text-ink'}`}>
              <Icon className="w-4 h-4" style={active ? { color: 'var(--primary)' } : undefined} />
              {label}
              {active && <span className="absolute left-3 right-3 -bottom-px h-0.5 rounded-full" style={{ background: 'var(--primary)' }} />}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
