'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Loader2, Save } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'

type Settings = {
  target_margin: number; referral_reward_type: 'flat' | 'percent'; referral_reward_value: number; referral_reward_cap: number | null
  health_alert_threshold: number; onboarding_auto: boolean; kickoff_minutes: number
}

const input = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 tabular-nums'

/** Settings → Growth: pricing margin, referral reward, health alerts, onboarding. */
export default function GrowthSettingsPage() {
  const toast = useToast()
  const [s, setS] = useState<Settings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fetch('/api/growth/settings').then(async (r) => {
      const d = await r.json().catch(() => ({}))
      if (!r.ok) setError(d.error ?? 'Could not load settings'); else setS(d.settings)
    })
  }, [])

  const save = async () => {
    if (!s) return
    setSaving(true)
    const res = await fetch('/api/growth/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) })
    const d = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(d.error ?? 'Could not save'); return }
    setS(d.settings); toast.success('Saved')
  }
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((p) => (p ? { ...p, [k]: v } : p))

  return (
    <div className="max-w-3xl">
      <div className="page-header">
        <div className="flex items-center gap-3">
          <Link href="/settings" className="text-taupe-500 hover:text-umber-700" aria-label="Back to settings"><ArrowLeft className="w-4 h-4" /></Link>
          <div>
            <h1>Growth</h1>
            <p className="text-taupe-600 text-sm mt-0.5">Pricing margin, referral rewards, client health alerts and onboarding</p>
          </div>
        </div>
        <button className="btn-primary" onClick={save} disabled={!s || saving}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
        </button>
      </div>
      {error && <div className="card p-4 text-sm text-red-600">{error}</div>}
      {!s && !error && <div className="space-y-4">{[0, 1, 2].map((i) => <div key={i} className="card h-28 animate-pulse" />)}</div>}
      {s && (
        <div className="space-y-4">
          <section className="card p-5">
            <h3 className="section-title">Smart pricing</h3>
            <label className="block text-sm text-gray-700 mt-3">Target margin (%)
              <input className={input + ' mt-1 max-w-[140px]'} type="number" min={0} max={90} value={s.target_margin} onChange={(e) => set('target_margin', Number(e.target.value))} />
            </label>
            <p className="text-xs text-gray-500 mt-1">Aether suggests prices that leave this margin over what similar work actually cost.</p>
          </section>

          <section className="card p-5">
            <h3 className="section-title">Referral reward</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
              <label className="text-sm text-gray-700">Type
                <select className={input + ' mt-1'} value={s.referral_reward_type} onChange={(e) => set('referral_reward_type', e.target.value as Settings['referral_reward_type'])}>
                  <option value="flat">Fixed amount (AED)</option>
                  <option value="percent">% of their first invoice</option>
                </select>
              </label>
              <label className="text-sm text-gray-700">{s.referral_reward_type === 'flat' ? 'Amount (AED)' : 'Percent'}
                <input className={input + ' mt-1'} type="number" min={0} value={s.referral_reward_value} onChange={(e) => set('referral_reward_value', Number(e.target.value))} />
              </label>
              {s.referral_reward_type === 'percent' && (
                <label className="text-sm text-gray-700">Cap (AED, optional)
                  <input className={input + ' mt-1'} type="number" min={0} value={s.referral_reward_cap ?? ''} onChange={(e) => set('referral_reward_cap', e.target.value === '' ? null : Number(e.target.value))} />
                </label>
              )}
            </div>
            <p className="text-xs text-gray-500 mt-2">Earned when a referred lead becomes a client and pays their first invoice. It&apos;s taken off the referrer&apos;s next invoice automatically.</p>
          </section>

          <section className="card p-5">
            <h3 className="section-title">Client health alerts</h3>
            <label className="block text-sm text-gray-700 mt-3">Alert me when a client drops below
              <input className={input + ' mt-1 max-w-[140px]'} type="number" min={0} max={100} value={s.health_alert_threshold} onChange={(e) => set('health_alert_threshold', Number(e.target.value))} />
            </label>
            <p className="text-xs text-gray-500 mt-1">Checked every morning. You get one alert when a client crosses the line, and another only if it falls 10 more points.</p>
          </section>

          <section className="card p-5">
            <h3 className="section-title">Onboarding when a quote is accepted</h3>
            <label className="flex items-center gap-2 text-sm text-gray-700 mt-3">
              <input type="checkbox" checked={s.onboarding_auto} onChange={(e) => set('onboarding_auto', e.target.checked)} />
              Start onboarding automatically (client, package, this month&apos;s tasks, portal invite, kickoff slots)
            </label>
            <label className="block text-sm text-gray-700 mt-3">Kickoff meeting length (minutes)
              <input className={input + ' mt-1 max-w-[140px]'} type="number" min={15} max={180} step={15} value={s.kickoff_minutes} onChange={(e) => set('kickoff_minutes', Number(e.target.value))} />
            </label>
          </section>
        </div>
      )}
    </div>
  )
}
