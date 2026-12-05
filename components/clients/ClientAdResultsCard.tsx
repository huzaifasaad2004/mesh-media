'use client'

import { useCallback, useEffect, useState } from 'react'
import { BarChart3, Eye, EyeOff, Loader2 } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import AdResultsView from '@/components/portal/AdResultsView'

/**
 * "Results" tab of this client's portal: a preview of exactly what they see,
 * and (managers) a switch to hide it. The monthly report emails stay paused
 * either way — this page replaces them.
 */
export default function ClientAdResultsCard({ clientId }: { clientId: string }) {
  const toast = useToast()
  const [shown, setShown] = useState<boolean | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/clients/${clientId}/portal-features`, { cache: 'no-store' })
    const body = await res.json().catch(() => ({}))
    if (res.ok) { setShown(body.show_ad_results !== false); setCanEdit(!!body.can_edit) }
  }, [clientId])
  useEffect(() => { load() }, [load])

  async function toggle() {
    if (shown === null) return
    setSaving(true)
    const res = await fetch(`/api/clients/${clientId}/portal-features`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ show_ad_results: !shown }),
    })
    const body = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(body.error ?? 'Couldn’t update'); return }
    setShown(!shown)
    toast.success(!shown ? 'Ad results are visible in their portal' : 'Ad results hidden from their portal')
  }

  return (
    <div className="card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-paper-200">
        <h3 className="flex items-center gap-2"><BarChart3 className="w-4 h-4 text-brand-600" /> Ad results in portal</h3>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-ghost btn-sm" onClick={() => setPreview((p) => !p)}>{preview ? 'Hide preview' : 'Preview'}</button>
          {canEdit && shown !== null && (
            <button type="button" className="btn-secondary btn-sm" onClick={toggle} disabled={saving}>
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : shown ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {shown ? 'Hide from client' : 'Show to client'}
            </button>
          )}
        </div>
      </div>
      <div className="px-5 py-3 text-sm text-taupe-600">
        {shown === null ? 'Loading…' : shown
          ? 'Visible: the client sees this month’s spend, leads, cost per lead and best ad, straight from the synced ad accounts.'
          : 'Hidden: the client’s portal and app don’t show ad results.'}
      </div>
      {preview && <div className="px-5 pb-5"><AdResultsView endpoint={`/api/clients/${clientId}/ad-results`} /></div>}
    </div>
  )
}
