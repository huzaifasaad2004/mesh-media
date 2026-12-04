import { Inbox, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * Empty list: a small brand illustration (the icon on layered maroon tints),
 * a one-line explanation and — where it makes sense — the next step
 * ("No invoices yet — Create invoice").
 */
export default function EmptyState({
  icon: Icon = Inbox, title, helper, action, colSpan,
}: {
  icon?: LucideIcon
  title: string
  helper?: string
  action?: ReactNode
  colSpan?: number
}) {
  const content = (
    <div className="px-5 py-14 text-center flex flex-col items-center">
      <div className="relative w-20 h-20 mb-4" aria-hidden="true">
        <div className="absolute inset-0 rounded-full bg-brand-50" />
        <div className="absolute inset-3 rounded-full bg-paper-100 border border-sand-300" />
        <span className="absolute top-1 right-2 w-2 h-2 rounded-full bg-brand-100" />
        <span className="absolute bottom-2 left-1 w-1.5 h-1.5 rounded-full bg-brand-100" />
        <div className="absolute inset-0 flex items-center justify-center">
          <Icon className="w-7 h-7 text-brand-600" strokeWidth={1.6} />
        </div>
      </div>
      <h3 className="font-display text-2xl text-ink">{title}</h3>
      {helper && <p className="text-sm text-taupe-600 mt-1 max-w-sm">{helper}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )

  if (colSpan) {
    return (
      <tr>
        <td colSpan={colSpan}>{content}</td>
      </tr>
    )
  }

  return content
}
