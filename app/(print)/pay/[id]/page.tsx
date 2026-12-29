import { notFound } from 'next/navigation'
import { serviceRole } from '@/lib/apiAuth'
import { docLink, tokenMatches } from '@/lib/docAccess'
import { COMPANY } from '@/lib/company'
import { ziinaCharge, ziinaConfigured } from '@/lib/ziina'
import PayPanel from './PayPanel'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Pay MeshMedia', robots: { index: false } }

const money = (n: number) => `AED ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** Our own checkout page: Mesh branding, what's being paid, one Apple Pay /
 *  card button. The card step itself is Ziina's (hosted, or embedded right
 *  here once Ziina approves m3m.ae — NEXT_PUBLIC_ZIINA_EMBEDDED=1). */
export default async function PayPage({ params, searchParams }: { params: { id: string }; searchParams: { token?: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) notFound()
  const { data: inv } = await serviceRole()
    .from('invoices')
    .select('id, invoice_number, subject, total, amount_paid, status, due_date, public_token, client:clients(company_name, contact_person), items:invoice_items(description, amount, sort_order)')
    .eq('id', params.id)
    .maybeSingle()
  if (!inv || !searchParams.token || !tokenMatches(searchParams.token, inv.public_token) || inv.status === 'draft') notFound()

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae'
  const view = docLink(baseUrl, 'invoice', inv.id, inv.public_token)
  const balance = Math.max(0, Math.round((Number(inv.total) - Number(inv.amount_paid ?? 0)) * 100) / 100)
  const paid = inv.status === 'paid' || balance <= 0
  const card = !paid && ziinaConfigured() ? ziinaCharge(balance) : null
  const client = (Array.isArray(inv.client) ? inv.client[0] : inv.client) as { company_name?: string; contact_person?: string } | null
  const items = ((inv.items ?? []) as { description: string; amount: number; sort_order: number | null }[]).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))

  return (
    <div style={{ minHeight: '100vh', background: '#F6F1EA', padding: '28px 14px 40px', fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif", color: '#231B17' }}>
      <div style={{ maxWidth: 460, margin: '0 auto' }}>
        <div style={{ borderRadius: 24, overflow: 'hidden', boxShadow: '0 18px 50px rgba(61,10,14,.18)', background: '#fff' }}>
          <div style={{ padding: '24px 24px 28px', color: '#fff', background: 'radial-gradient(circle at 100% 0%, #8E2A30 0%, rgba(142,42,48,0) 55%), linear-gradient(160deg, #6E1318 0%, #3D0A0E 100%)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/mm_logo_a.png" alt="MeshMedia" width={112} style={{ height: 'auto', display: 'block' }} />
              <span style={{ fontSize: 12, opacity: 0.75, display: 'flex', alignItems: 'center', gap: 6 }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                Secure payment
              </span>
            </div>
            <div style={{ marginTop: 26, fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', opacity: 0.7 }}>
              Invoice {inv.invoice_number}{client?.company_name ? ` · ${client.company_name}` : ''}
            </div>
            <div style={{ marginTop: 6, fontSize: 38, lineHeight: 1.1, fontWeight: 600, fontFamily: "'Cormorant', Georgia, serif" }}>{paid ? 'Paid in full' : money(balance)}</div>
            {inv.subject ? <div style={{ marginTop: 6, fontSize: 14, opacity: 0.8 }}>{inv.subject}</div> : null}
          </div>

          <div style={{ padding: 24 }}>
            {paid ? (
              <div style={{ textAlign: 'center', padding: '8px 0 4px' }}>
                <div style={{ width: 56, height: 56, borderRadius: 28, background: '#E6F4EC', color: '#1C6E45', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 28 }}>✓</div>
                <p style={{ margin: '14px 0 0', fontSize: 16, fontWeight: 600 }}>Thank you — nothing left to pay.</p>
                <a href={view} style={{ display: 'inline-block', marginTop: 14, color: '#6E1318', fontWeight: 600, textDecoration: 'none' }}>View the invoice →</a>
              </div>
            ) : (
              <>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                  <tbody>
                    {items.slice(0, 6).map((it, i) => (
                      <tr key={i}>
                        <td style={{ padding: '8px 0', color: '#7A6F66', borderBottom: '1px solid #F3ECE3' }}>{it.description}</td>
                        <td style={{ padding: '8px 0', textAlign: 'right', fontWeight: 600, borderBottom: '1px solid #F3ECE3', whiteSpace: 'nowrap' }}>{money(Number(it.amount))}</td>
                      </tr>
                    ))}
                    {Number(inv.amount_paid ?? 0) > 0 ? (
                      <tr><td style={{ padding: '8px 0', color: '#7A6F66' }}>Already paid</td><td style={{ padding: '8px 0', textAlign: 'right', fontWeight: 600 }}>− {money(Number(inv.amount_paid))}</td></tr>
                    ) : null}
                    {card ? (
                      <tr><td style={{ padding: '8px 0', color: '#7A6F66' }}>Card processing</td><td style={{ padding: '8px 0', textAlign: 'right', fontWeight: 600 }}>{money(card.fee)}</td></tr>
                    ) : null}
                    <tr>
                      <td style={{ padding: '12px 0 0', fontWeight: 700 }}>{card ? 'You pay' : 'Balance'}</td>
                      <td style={{ padding: '12px 0 0', textAlign: 'right', fontWeight: 800, fontSize: 18, color: '#6E1318' }}>{money(card ? card.charge : balance)}</td>
                    </tr>
                  </tbody>
                </table>

                {card ? (
                  <PayPanel invoiceId={inv.id} token={searchParams.token} label={`Pay ${money(card.charge)}`} embedded={process.env.NEXT_PUBLIC_ZIINA_EMBEDDED === '1'} />
                ) : (
                  <p style={{ marginTop: 18, fontSize: 14, color: '#7A6F66' }}>Card payments aren’t switched on right now — please pay by bank transfer below.</p>
                )}

                <div style={{ marginTop: 22, background: '#FAF6F0', border: '1px solid #EEE3D6', borderRadius: 14, padding: '14px 16px', fontSize: 13 }}>
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>Prefer bank transfer? No fee.</div>
                  {[['Account name', COMPANY.account_name], ['IBAN', COMPANY.iban], ['Bank', COMPANY.bank_name], ['Amount', money(balance)], ['Reference', inv.invoice_number]].map(([k, v]) => (
                    <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '3px 0' }}>
                      <span style={{ color: '#7A6F66' }}>{k}</span>
                      <span style={{ fontWeight: 600, textAlign: 'right', wordBreak: 'break-all' }}>{v}</span>
                    </div>
                  ))}
                </div>
                <a href={view} style={{ display: 'block', textAlign: 'center', marginTop: 16, color: '#6E1318', fontWeight: 600, fontSize: 14, textDecoration: 'none' }}>View the full invoice →</a>
              </>
            )}
          </div>
        </div>
        <p style={{ textAlign: 'center', fontSize: 12, color: '#7A6F66', marginTop: 18, lineHeight: 1.6 }}>
          {COMPANY.name}<br />{COMPANY.email} · WhatsApp +{COMPANY.whatsapp}
        </p>
      </div>
    </div>
  )
}
