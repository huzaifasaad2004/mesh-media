'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, Save, Trash2, Wallet, UserPlus } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { simulateHire, shiftYm, type HireBaseline, type HireInputs, type HireResult } from '@/lib/hireSimMath'

type Scenario = { id: string; name: string; inputs: HireInputs; summary: { verdict?: string; summary?: string; burn_after?: number }; updated_at: string }

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
const aed = (n: number) => `AED ${Math.round(n).toLocaleString('en-AE')}`
const aed2 = (n: number) => `AED ${n.toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const mShort = (ym: string) => new Date(`${ym}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })
const mLong = (ym: string) => new Date(`${ym}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const VERDICT: Record<HireResult['verdict'], { label: string; cls: string }> = {
  comfortable: { label: 'Affordable', cls: 'bg-emerald-50 text-emerald-700' },
  tight: { label: 'Tight', cls: 'bg-amber-50 text-amber-700' },
  risky: { label: 'Risky', cls: 'bg-red-50 text-red-700' },
  unknown: { label: '—', cls: 'bg-paper-100 text-taupe-600' },
}
const field = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500'

/** "Can I afford a hire?" — owner/admin/payroll. */
export default function HireSimulatorPage() {
  const toast = useToast()
  const [baseline, setBaseline] = useState<HireBaseline | null>(null)
  const [currencies, setCurrencies] = useState<string[]>(['AED', 'PKR'])
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [error, setError] = useState<string | null>(null)
  const [inputs, setInputs] = useState<HireInputs>({ role: '', salary: 0, currency: 'AED', start_month: '', one_off_cost: 0, extra_revenue: 0, extra_revenue_delay: 2, include_pipeline: false, revenue_basis: 'average' })
  const [saving, setSaving] = useState(false)
  const [cashOpen, setCashOpen] = useState(false)
  const [cash, setCash] = useState({ amount: '', currency: 'AED', note: '' })

  const load = useCallback(async () => {
    const res = await fetch('/api/hire-sim', { cache: 'no-store' })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { setError(res.status === 403 ? 'This page is for the owner, admins and people with payroll access.' : d.error ?? 'Could not load the numbers'); return }
    setBaseline(d.baseline); setScenarios(d.scenarios ?? []); setCurrencies(d.currencies ?? ['AED', 'PKR'])
    setInputs((p) => (p.start_month ? p : { ...p, start_month: shiftYm(d.baseline.start_month, 1) }))
  }, [])
  useEffect(() => { load() }, [load])

  const result = useMemo(() => (baseline && inputs.start_month ? simulateHire(baseline, inputs) : null), [baseline, inputs])
  const set = <K extends keyof HireInputs>(k: K, v: HireInputs[K]) => setInputs((p) => ({ ...p, [k]: v }))
  const months = baseline ? Array.from({ length: 12 }, (_, i) => shiftYm(baseline.start_month, i)) : []
  const fxMissing = baseline && !baseline.fx[inputs.currency]

  const save = async () => {
    const name = prompt('Name this scenario', inputs.role ? `${inputs.role} from ${mLong(inputs.start_month)}` : 'New hire')
    if (!name) return
    setSaving(true)
    const res = await fetch('/api/hire-sim/scenarios', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, inputs }) })
    const d = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { toast.error(d.error ?? 'Could not save'); return }
    setScenarios((p) => [d.scenario, ...p]); toast.success('Scenario saved')
  }
  const remove = async (id: string) => {
    if (!confirm('Delete this scenario?')) return
    const res = await fetch(`/api/hire-sim/scenarios/${id}`, { method: 'DELETE' })
    if (res.ok) setScenarios((p) => p.filter((s) => s.id !== id)); else toast.error('Could not delete')
  }
  const saveCash = async () => {
    const res = await fetch('/api/hire-sim/cash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: Number(cash.amount), currency: cash.currency, note: cash.note }) })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(res.status === 403 ? 'Recording cash needs finance edit access' : d.error ?? 'Could not save'); return }
    toast.success('Cash balance recorded'); setCashOpen(false); setCash({ amount: '', currency: 'AED', note: '' }); load()
  }

  if (error) return <div className="max-w-5xl"><div className="page-header"><div><h1>Can I afford a hire?</h1></div></div><div className="card p-6 text-sm text-taupe-600">{error}</div></div>

  return (
    <div className="max-w-6xl">
      <div className="page-header">
        <div>
          <h1>Can I afford a hire?</h1>
          <p className="text-taupe-600 text-sm mt-0.5">Based on the last 6 months of money in and out, today&apos;s payroll and your cash</p>
        </div>
        <button className="btn-secondary btn-sm" onClick={() => setCashOpen((v) => !v)}><Wallet className="w-3.5 h-3.5" /> {baseline?.cash ? 'Update cash' : 'Add cash balance'}</button>
      </div>

      {cashOpen && (
        <div className="card p-4 mb-4 grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
          <label className="text-sm text-gray-700 sm:col-span-1">Bank balance today
            <input className={field + ' mt-1 tabular-nums'} type="number" value={cash.amount} onChange={(e) => setCash({ ...cash, amount: e.target.value })} />
          </label>
          <label className="text-sm text-gray-700">Currency
            <select className={field + ' mt-1'} value={cash.currency} onChange={(e) => setCash({ ...cash, currency: e.target.value })}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
          </label>
          <label className="text-sm text-gray-700">Note (optional)
            <input className={field + ' mt-1'} value={cash.note} onChange={(e) => setCash({ ...cash, note: e.target.value })} placeholder="e.g. ENBD + ADCB" />
          </label>
          <button className="btn-primary" disabled={!cash.amount} onClick={saveCash}>Save</button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Inputs */}
        <div className="card p-5 space-y-3 h-fit">
          <h3 className="flex items-center gap-2"><UserPlus className="w-4 h-4 text-gray-400" /> The hire</h3>
          <label className="block text-sm text-gray-700">Role
            <input className={field + ' mt-1'} value={inputs.role} onChange={(e) => set('role', e.target.value)} placeholder="e.g. Video editor" />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-2 text-sm text-gray-700">Monthly salary
              <input className={field + ' mt-1 tabular-nums'} type="number" min={0} value={inputs.salary || ''} onChange={(e) => set('salary', Number(e.target.value))} />
            </label>
            <label className="text-sm text-gray-700">Currency
              <select className={field + ' mt-1'} value={inputs.currency} onChange={(e) => set('currency', e.target.value)}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
            </label>
          </div>
          {result && inputs.currency !== 'AED' && result.salary_aed > 0 && <p className="text-xs text-gray-500 -mt-1">≈ {aed2(result.salary_aed)} a month at today&apos;s rate</p>}
          {fxMissing && <p className="text-xs text-red-600">No exchange rate for {inputs.currency} yet.</p>}
          <label className="block text-sm text-gray-700">Start month
            <select className={field + ' mt-1'} value={inputs.start_month} onChange={(e) => set('start_month', e.target.value)}>{months.map((m) => <option key={m} value={m}>{mLong(m)}</option>)}</select>
          </label>
          <label className="block text-sm text-gray-700">One-off cost in the first month (AED)
            <input className={field + ' mt-1 tabular-nums'} type="number" min={0} value={inputs.one_off_cost || ''} onChange={(e) => set('one_off_cost', Number(e.target.value))} placeholder="Visa, laptop, recruiter…" />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-2 text-sm text-gray-700">Extra revenue they bring (AED/month)
              <input className={field + ' mt-1 tabular-nums'} type="number" min={0} value={inputs.extra_revenue || ''} onChange={(e) => set('extra_revenue', Number(e.target.value))} />
            </label>
            <label className="text-sm text-gray-700">After (months)
              <input className={field + ' mt-1 tabular-nums'} type="number" min={0} max={11} value={inputs.extra_revenue_delay ?? 0} onChange={(e) => set('extra_revenue_delay', Number(e.target.value))} />
            </label>
          </div>
          <label className="block text-sm text-gray-700">Revenue to count on
            <select className={field + ' mt-1'} value={inputs.revenue_basis} onChange={(e) => set('revenue_basis', e.target.value as HireInputs['revenue_basis'])}>
              <option value="average">Average of the last 6 months</option>
              <option value="retainers">Only retainers billed automatically (cautious)</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={!!inputs.include_pipeline} onChange={(e) => set('include_pipeline', e.target.checked)} />
            Include weighted pipeline{baseline ? ` (${aed(baseline.pipeline.weighted)})` : ''}
          </label>
          <button className="btn-primary w-full justify-center" disabled={saving || !result?.salary_aed} onClick={save}>
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save scenario
          </button>
        </div>

        {/* Result */}
        <div className="lg:col-span-2 space-y-4">
          {!baseline ? (
            <div className="space-y-3">{[0, 1].map((i) => <div key={i} className="card h-40 animate-pulse" />)}</div>
          ) : (
            <>
              <div className="rounded-2xl p-5 text-[#FBF3E8]" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[11px] uppercase tracking-[0.2em] opacity-70">Verdict</p>
                  {result && <span className={`badge ${VERDICT[result.verdict].cls}`}>{VERDICT[result.verdict].label}</span>}
                </div>
                <p className="text-xl sm:text-2xl mt-2 leading-snug" style={DISPLAY}>{result?.summary ?? 'Enter a salary to see the effect.'}</p>
              </div>

              {result && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {[
                    ['Monthly in', aed(result.monthly_in), null],
                    ['Monthly result today', result.burn_before <= 0 ? `+${aed(-result.burn_before)}` : `−${aed(result.burn_before)}`, result.burn_before > 0],
                    ['After the hire', result.burn_after <= 0 ? `+${aed(-result.burn_after)}` : `−${aed(result.burn_after)}`, result.burn_after > 0],
                    ['Runway after', result.runway_after === null ? (baseline.cash ? 'Cash grows' : 'Add cash') : `${result.runway_after} months`, result.runway_after !== null && result.runway_after < 6],
                  ].map(([l, v, bad]) => (
                    <div key={l as string} className="card p-4">
                      <p className="text-[11px] text-taupe-500 uppercase tracking-wide">{l}</p>
                      <p className={`text-2xl tabular-nums mt-1 text-right ${bad ? 'text-red-700' : 'text-umber-800'}`} style={DISPLAY}>{v}</p>
                    </div>
                  ))}
                </div>
              )}

              {result && <CashChart result={result} hasCash={!!baseline.cash} />}

              {result && (
                <div className="card p-5 text-sm text-gray-600 space-y-1.5">
                  <p><span className="text-gray-800 font-medium">Break-even:</span> {result.break_even_extra_revenue > 0 ? `${aed(result.break_even_extra_revenue)} more revenue a month pays for this hire.` : 'Your current surplus already covers this hire.'}</p>
                  <p className="text-xs text-gray-500">Last 6 months ({mShort(baseline.months[0])}–{mShort(baseline.months[5])}): revenue {aed(baseline.revenue_avg)}/mo ex-VAT · expenses {aed(baseline.expenses_avg)}/mo · freelancers {aed(baseline.freelancers_avg)}/mo · payroll today {aed(baseline.payroll_monthly)}/mo ({baseline.headcount} people) · retainers billed automatically {aed(baseline.retainers_mrr)}/mo · open pipeline {aed(baseline.pipeline.open)} ({baseline.pipeline.count} leads, {aed(baseline.pipeline.weighted)} weighted).</p>
                  <p className="text-xs text-gray-500">{baseline.cash ? `Cash ${aed(baseline.cash.amount)} as of ${baseline.cash.as_of}${baseline.cash.note ? ` (${baseline.cash.note})` : ''}.` : 'No cash balance recorded — the chart shows the running change in cash instead.'}</p>
                </div>
              )}

              {scenarios.length > 0 && (
                <div className="card overflow-hidden">
                  <h3 className="px-5 pt-4 pb-2">Saved scenarios</h3>
                  <ul className="divide-y divide-gray-100">
                    {scenarios.map((s) => (
                      <li key={s.id} className="px-5 py-3 flex items-center gap-3">
                        <button className="flex-1 min-w-0 text-left" onClick={() => setInputs({ ...s.inputs })}>
                          <p className="text-sm text-gray-800 truncate">{s.name}</p>
                          <p className="text-xs text-gray-500 truncate">{s.summary?.summary ?? ''}</p>
                        </button>
                        {s.summary?.verdict && <span className={`badge text-[10px] ${VERDICT[s.summary.verdict as HireResult['verdict']]?.cls ?? ''}`}>{VERDICT[s.summary.verdict as HireResult['verdict']]?.label}</span>}
                        <button className="text-gray-400 hover:text-red-500" onClick={() => remove(s.id)} aria-label="Delete scenario"><Trash2 className="w-4 h-4" /></button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function CashChart({ result, hasCash }: { result: HireResult; hasCash: boolean }) {
  // Without a cash balance, plot the running change in cash from zero.
  const before: number[] = []
  const after: number[] = []
  let b = 0
  let a = 0
  for (const m of result.months) {
    if (hasCash) { before.push(m.cash_before ?? 0); after.push(m.cash_after ?? 0) }
    else { b += m.in_before - m.out_before; a += m.in_after - m.out_after; before.push(b); after.push(a) }
  }
  const all = [...before, ...after, 0]
  const max = Math.max(...all)
  const min = Math.min(...all)
  const span = max - min || 1
  const W = 600
  const H = 200
  const P = { l: 8, r: 8, t: 12, b: 24 }
  const x = (i: number) => P.l + (i / 11) * (W - P.l - P.r)
  const y = (v: number) => P.t + (1 - (v - min) / span) * (H - P.t - P.b)
  const line = (vals: number[]) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const short = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(n) >= 1000 ? `${Math.round(Math.abs(n) / 1000)}k` : Math.round(Math.abs(n))}`
  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-2">
        <h3>{hasCash ? 'Cash over the next 12 months' : 'Change in cash over 12 months'}</h3>
        <div className="flex items-center gap-3 text-xs text-gray-500">
          <span className="flex items-center gap-1"><span className="w-4 h-0.5 bg-[#A79A8C] inline-block" /> Without</span>
          <span className="flex items-center gap-1"><span className="w-4 h-0.5 bg-[#6E1318] inline-block" /> With hire</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="12-month cash projection">
        {min < 0 && <line x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} stroke="currentColor" className="text-gray-300" strokeDasharray="3 3" />}
        <path d={line(before)} fill="none" stroke="#A79A8C" strokeWidth="2" strokeDasharray="5 4" />
        <path d={line(after)} fill="none" stroke="#6E1318" strokeWidth="2.5" />
        {after.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="2.5" fill="#6E1318"><title>{`${mShort(result.months[i].month)}: ${aed(v)} (without: ${aed(before[i])})`}</title></circle>)}
        {result.months.map((m, i) => (i % 2 === 0 ? <text key={m.month} x={x(i)} y={H - 6} textAnchor="middle" fontSize="11" fill="#8A7C70">{mShort(m.month)}</text> : null))}
        <text x={W - P.r} y={y(after[11]) - 6} textAnchor="end" fontSize="11" fill="#6E1318">{short(after[11])}</text>
      </svg>
    </div>
  )
}
