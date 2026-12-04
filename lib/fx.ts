import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Exchange rates into AED for automatic expenses (ad spend in USD, salaries in
 * PKR, …). Free source, no key: https://open.er-api.com (updates daily).
 * Each day's rate is cached in `fx_rates`, so we call it at most once per
 * currency per day — and if it's ever down, the last stored rate is used.
 */

export type FxRate = { rate: number; source: string; date: string }

const FX_SOURCE = 'open.er-api.com'
// The dirham is pegged to the US dollar — a safe last resort if the API is down
// and nothing is cached yet.
const PEGGED: Record<string, number> = { USD: 3.6725 }

const today = () => new Date().toISOString().slice(0, 10)

export async function rateToAED(db: SupabaseClient, currency: string | null | undefined): Promise<FxRate> {
  const base = (currency || 'AED').toUpperCase().trim()
  if (base === 'AED') return { rate: 1, source: 'same currency', date: today() }

  const day = today()
  const { data: cached } = await db.from('fx_rates').select('rate, source, rate_date')
    .eq('base', base).eq('quote', 'AED').eq('rate_date', day).maybeSingle()
  if (cached) return { rate: Number(cached.rate), source: cached.source, date: cached.rate_date }

  try {
    const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`, { cache: 'no-store' })
    const json: any = await res.json()
    const rate = Number(json?.rates?.AED)
    if (!res.ok || json?.result !== 'success' || !(rate > 0)) throw new Error(`No AED rate for ${base}`)
    await db.from('fx_rates').upsert(
      { base, quote: 'AED', rate, rate_date: day, source: FX_SOURCE, fetched_at: new Date().toISOString() },
      { onConflict: 'base,quote,rate_date' },
    )
    return { rate, source: FX_SOURCE, date: day }
  } catch (e) {
    const { data: last } = await db.from('fx_rates').select('rate, source, rate_date')
      .eq('base', base).eq('quote', 'AED').order('rate_date', { ascending: false }).limit(1).maybeSingle()
    if (last) return { rate: Number(last.rate), source: `${last.source} (last known)`, date: last.rate_date }
    if (PEGGED[base]) return { rate: PEGGED[base], source: 'USD/AED peg', date: day }
    throw e instanceof Error ? e : new Error(`Could not convert ${base} to AED`)
  }
}

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

/** "PKR 150,000.00" */
export const money = (amount: number, currency: string) =>
  `${currency} ${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** "Jan 2027" from "2027-01". */
export const monthLabel = (ym: string) =>
  new Date(`${ym}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
