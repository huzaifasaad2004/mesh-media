'use client'

import { useEffect, useState } from 'react'
import { Check, UserPlus } from 'lucide-react'
import { cn, getInitials } from '@/lib/utils'

type Row = {
  id: string; name: string; avatar_url: string | null; role: string | null
  status: 'active' | 'done' | 'skipped'; started_at: string; completed_at: string | null
  steps: { key: string; title: string; done: boolean }[]; done: number; total: number
}

/** Managers: each new hire's onboarding progress (active, or finished in
 *  the last 30 days). Renders nothing when there's nobody new. */
export default function NewStarters() {
  const [rows, setRows] = useState<Row[] | null>(null)
  useEffect(() => {
    fetch('/api/team-onboarding').then(async (r) => (r.ok ? setRows((await r.json()).people ?? []) : setRows([]))).catch(() => setRows([]))
  }, [])
  if (!rows?.length) return null

  return (
    <div className="card mb-6 overflow-hidden">
      <p className="px-5 pt-4 section-title flex items-center gap-2"><UserPlus className="w-3.5 h-3.5" /> New starters</p>
      <ul className="divide-y divide-paper-200">
        {rows.map((r) => (
          <li key={r.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex items-center gap-3 sm:w-56 min-w-0">
              {r.avatar_url ? <img src={r.avatar_url} alt="" className="w-9 h-9 rounded-full object-cover" />
                : <div className="w-9 h-9 rounded-full bg-paper-200 text-umber-700 text-xs font-semibold flex items-center justify-center">{getInitials(r.name)}</div>}
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink truncate">{r.name}</p>
                <p className="text-xs text-taupe-500">
                  {r.status === 'done' ? 'All set' : `Joined ${new Date(r.started_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Dubai' })}`}
                </p>
              </div>
            </div>
            <div className="flex-1 flex flex-wrap gap-1.5">
              {r.steps.map((s) => (
                <span key={s.key} title={s.title}
                  className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] border',
                    s.done ? 'border-transparent bg-[#E7EFE3] text-[#3F5B3A]' : 'border-sand-300 text-taupe-600')}>
                  {s.done && <Check className="w-3 h-3" />}{s.title.replace(/^(Add your|Turn on|Install the|Read the|Meet the|Take the quick) /i, '')}
                </span>
              ))}
            </div>
            <p className="stat-number !text-xl text-ink sm:w-14 sm:text-right">{r.done}/{r.total}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
