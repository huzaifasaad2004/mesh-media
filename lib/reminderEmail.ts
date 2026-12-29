import { COMPANY } from '@/lib/company'
import { escapeHtml } from '@/lib/utils'
import { ziinaCharge, ziinaConfigured } from '@/lib/ziina'

export type ReminderTone = 'polite' | 'firm' | 'final'

const money = (n: number) => `AED ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const COPY: Record<ReminderTone, { badge: string; lead: (inv: string, due: string) => string; close: string }> = {
  polite: {
    badge: 'Friendly reminder',
    lead: (inv, due) => `Just a quick reminder that invoice <strong>${inv}</strong> was due on ${due}. You can settle it in a minute below.`,
    close: 'If you’ve already paid, thank you, and please ignore this note.',
  },
  firm: {
    badge: 'Payment overdue',
    lead: (inv, due) => `Invoice <strong>${inv}</strong> (due ${due}) is now more than a week overdue. Please arrange payment as soon as you can.`,
    close: 'If something’s holding it up, just reply to this email and we’ll sort it out together.',
  },
  final: {
    badge: 'Final notice',
    lead: (inv, due) => `Invoice <strong>${inv}</strong> (due ${due}) is now significantly overdue, and we may need to pause work until it’s settled.`,
    close: 'Please reply today if you’d like to discuss a plan.',
  },
}

/** Branded overdue-invoice reminder: one-tap card payment (Ziina, client
 *  covers the fee) and bank-transfer details with the invoice as reference. */
export function reminderHtml(o: {
  tone: ReminderTone
  clientName: string // already escaped
  invoiceNumber: string
  balance: number
  dueDate: string
  viewUrl: string
  payUrl: string
}) {
  const c = COPY[o.tone]
  const inv = escapeHtml(o.invoiceNumber)
  const card = ziinaConfigured() ? ziinaCharge(o.balance) : null
  const accent = o.tone === 'final' ? '#9b1c1c' : '#5b1a24'
  const row = (k: string, v: string) =>
    `<tr><td style="padding:4px 0;color:#7a6f66;font-size:13px">${k}</td><td style="padding:4px 0;font-size:13px;text-align:right;font-weight:600">${v}</td></tr>`

  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f1ea;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#231b17">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f1ea;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:18px;overflow:hidden">
  <tr><td style="background:${accent};padding:22px 24px;color:#fff">
    <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.8">${c.badge}</div>
    <div style="font-size:26px;font-weight:700;margin-top:6px">${money(o.balance)}</div>
    <div style="font-size:13px;opacity:.85;margin-top:2px">Invoice ${inv} · due ${escapeHtml(o.dueDate)}</div>
  </td></tr>
  <tr><td style="padding:22px 24px">
    <p style="margin:0 0 12px;font-size:15px">Dear ${o.clientName},</p>
    <p style="margin:0 0 18px;font-size:15px;line-height:1.5">${c.lead(inv, escapeHtml(o.dueDate))}</p>
    ${card ? `
    <a href="${o.payUrl}" style="display:block;text-align:center;background:${accent};color:#fff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 18px;border-radius:12px">Pay ${money(card.charge)} by card or Apple Pay</a>
    <p style="margin:8px 0 18px;font-size:12px;color:#7a6f66;text-align:center">Includes ${money(card.fee)} card fee · bank transfer has no fee</p>` : ''}
    <div style="background:#faf6f0;border:1px solid #eee3d6;border-radius:12px;padding:14px 16px">
      <div style="font-size:13px;font-weight:700;margin-bottom:6px">Or pay by bank transfer (no fee)</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${row('Amount', money(o.balance))}
        ${row('Account name', escapeHtml(COMPANY.account_name))}
        ${row('IBAN', escapeHtml(COMPANY.iban))}
        ${row('Account no.', escapeHtml(COMPANY.account_number))}
        ${row('Bank', escapeHtml(COMPANY.bank_name))}
        ${row('Reference', inv)}
      </table>
    </div>
    <p style="margin:18px 0 0;font-size:14px"><a href="${o.viewUrl}" style="color:${accent};font-weight:600">View the invoice →</a></p>
    <p style="margin:14px 0 0;font-size:13px;color:#7a6f66;line-height:1.5">${c.close}</p>
    <p style="margin:18px 0 0;font-size:14px">${escapeHtml(COMPANY.name)}<br><span style="color:#7a6f66;font-size:12px">${escapeHtml(COMPANY.email)} · WhatsApp +${escapeHtml(COMPANY.whatsapp)}</span></p>
  </td></tr>
</table></td></tr></table></body></html>`
}
