import type { SupabaseClient } from '@supabase/supabase-js'
import { notifyUsers } from '@/lib/notify'

// Reminders the owner never has to set up (run daily with bill reminders):
//  • Payday: salaries coming up, worked out from the day each person is
//    usually paid.
//  • Repeat card charges: a merchant that charges the card month after
//    month but isn't in Bills & renewals yet — flagged once, then a heads-up
//    a few days before the next charge is likely.
// Owner only, in-app + phone. Each reminder is sent once (smart_reminders_sent).

const DAY = 86400_000
const dubaiToday = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10)
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY)
const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const money = (n: number, cur = 'AED') => `${cur} ${n.toLocaleString('en-US', { maximumFractionDigits: n % 1 ? 2 : 0 })}`
const norm = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(llc|fz|fze|ltd|inc|com|www|ae|uae|dubai|abu dhabi|ad|dxb|auh|pay|payment|purchase)\b/g, ' ').replace(/\s+/g, ' ').trim()

type Sent = { key: string; title: string; body: string }

async function claim(db: SupabaseClient, key: string) {
  const { data } = await db.from('smart_reminders_sent').upsert({ key }, { onConflict: 'key', ignoreDuplicates: true }).select('key')
  return !!data?.length
}

/** Salaries due in the next few days that haven't been paid for this month. */
async function payday(db: SupabaseClient, today: string): Promise<Sent[]> {
  const { data: salaries } = await db.from('salaries')
    .select('id, profile_id, amount, currency, pay_period, profile:profiles(full_name, archived_at)')
    .is('effective_to', null).eq('pay_period', 'monthly')
  const list = ((salaries ?? []) as any[]).filter((s) => !s.profile?.archived_at)
  if (!list.length) return []
  const { data: pays } = await db.from('salary_payments').select('salary_id, payment_date, period').in('salary_id', list.map((s) => s.id)).order('payment_date', { ascending: false }).limit(500)
  const month = today.slice(0, 7)
  const due: Record<string, { date: string; people: string[]; totals: Record<string, number> }> = {}
  for (const s of list) {
    const mine = ((pays ?? []) as any[]).filter((p) => p.salary_id === s.id)
    if (mine.some((p) => (p.period || String(p.payment_date).slice(0, 7)) === month)) continue // already paid this month
    // Usual pay day = the most recent payment's day of month (else the 28th).
    const usual = mine[0] ? Number(String(mine[0].payment_date).slice(8, 10)) : 28
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
    const date = `${month}-${String(Math.min(usual, lastDay)).padStart(2, '0')}`
    const left = daysBetween(today, date)
    if (left > 3 || left < -5) continue
    due[date] ??= { date, people: [], totals: {} }
    due[date].people.push(String(s.profile?.full_name ?? 'Someone').split(' ')[0])
    due[date].totals[s.currency || 'AED'] = (due[date].totals[s.currency || 'AED'] ?? 0) + Number(s.amount)
  }
  const out: Sent[] = []
  for (const d of Object.values(due)) {
    const left = daysBetween(today, d.date)
    const step = left < 0 ? 'late' : left === 0 ? 'today' : 'soon'
    const total = Object.entries(d.totals).map(([c, n]) => money(n, c)).join(' + ')
    out.push({
      key: `payday:${d.date}:${step}`,
      title: left < 0 ? `Salaries are ${-left} day${left === -1 ? '' : 's'} late` : left === 0 ? 'Salaries are due today' : `Salaries due ${fmtDay(d.date)}`,
      body: `${d.people.length} ${d.people.length === 1 ? 'person' : 'people'} · ${total} — ${d.people.slice(0, 5).join(', ')}${d.people.length > 5 ? '…' : ''}`,
    })
  }
  return out
}

/** Merchants charging the card every month that aren't tracked as a bill. */
async function repeatCharges(db: SupabaseClient, today: string): Promise<Sent[]> {
  const since = addDays(today, -120)
  const [{ data: sms }, { data: exp }, { data: bills }] = await Promise.all([
    db.from('bank_sms_items').select('merchant, amount, currency, occurred_on, status').gte('occurred_on', since).neq('status', 'dismissed'),
    db.from('expenses').select('vendor, description, amount, date, category').gte('date', since).neq('category', 'salaries'),
    db.from('bills').select('name, vendor, status'),
  ])
  const tracked = ((bills ?? []) as any[]).filter((b) => b.status !== 'ended').flatMap((b) => [norm(b.name), norm(b.vendor)]).filter((x) => x.length >= 3)
  const charges = [
    ...((sms ?? []) as any[]).map((r) => ({ who: r.merchant as string, key: norm(r.merchant), amount: Number(r.amount), cur: r.currency || 'AED', day: r.occurred_on as string })),
    ...((exp ?? []) as any[]).map((r) => ({ who: (r.vendor || r.description) as string, key: norm(r.vendor || r.description), amount: Number(r.amount), cur: 'AED', day: r.date as string })),
  ].filter((c) => c.key.length >= 3 && c.amount > 0)

  const groups = new Map<string, typeof charges>()
  for (const c of charges) groups.set(c.key, [...(groups.get(c.key) ?? []), c])
  const out: Sent[] = []
  for (const [key, list] of Array.from(groups.entries())) {
    if (tracked.some((t) => t.includes(key) || key.includes(t))) continue
    // One charge per month (bank text + logged expense of the same purchase count once).
    const byMonth = new Map<string, (typeof list)[number]>()
    for (const c of list.sort((a: { day: string }, b: { day: string }) => a.day.localeCompare(b.day))) byMonth.set(c.day.slice(0, 7), c)
    const monthly = Array.from(byMonth.values())
    if (monthly.length < 2) continue
    const amounts = monthly.map((c) => c.amount)
    const avg = amounts.reduce((s, n) => s + n, 0) / amounts.length
    if (amounts.some((a) => Math.abs(a - avg) / avg > 0.15)) continue // not a steady charge
    const gaps = monthly.slice(1).map((c, i) => daysBetween(monthly[i].day, c.day))
    if (gaps.some((g) => g < 24 || g > 38)) continue
    const last = monthly[monthly.length - 1]
    const next = addDays(last.day, Math.round(gaps.reduce((s, g) => s + g, 0) / gaps.length))
    const left = daysBetween(today, next)
    const name = last.who.trim().slice(0, 60)
    out.push({
      key: `repeat:${key}`,
      title: `${name} charges you every month`,
      body: `About ${money(Math.round(avg * 100) / 100, last.cur)} each month (last ${fmtDay(last.day)}). Still using it? Add it to Bills & renewals so you get a reminder before each charge — or cancel it.`,
    })
    if (left >= 0 && left <= 3) {
      out.push({
        key: `repeat-next:${key}:${next}`,
        title: `${name} will likely charge ${money(Math.round(avg * 100) / 100, last.cur)} ${left === 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`}`,
        body: `It has charged your card every month. If you don’t need it any more, cancel before ${fmtDay(next)}.`,
      })
    }
  }
  return out
}

export async function sendSmartReminders(db: SupabaseClient, opts: { dryRun?: boolean } = {}) {
  const today = dubaiToday()
  const [a, b] = await Promise.all([payday(db, today).catch(() => []), repeatCharges(db, today).catch(() => [])])
  const all = [...a, ...b]
  if (opts.dryRun) return all.map((r) => ({ key: r.key, title: r.title, body: r.body }))
  const { data: owners } = await db.from('profiles').select('id').eq('role', 'owner')
  const to = (owners ?? []).map((o) => o.id as string)
  const sent: string[] = []
  for (const r of all) {
    if (!(await claim(db, r.key))) continue
    await notifyUsers(db, { userIds: to, title: r.title, body: r.body, href: r.key.startsWith('payday') ? '/finance/salaries' : '/finance/bills', category: 'critical_alert', email: false }).catch(() => {})
    sent.push(r.title)
  }
  return sent
}
