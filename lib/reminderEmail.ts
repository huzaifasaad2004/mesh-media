import { bankBox, brandedEmail } from '@/lib/emailLayout'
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
  return brandedEmail({
    preview: `${c.badge}: invoice ${o.invoiceNumber} · ${money(o.balance)}`,
    eyebrow: c.badge,
    title: money(o.balance),
    subtitle: `Invoice ${o.invoiceNumber} · due ${o.dueDate}`,
    badge: o.tone === 'final' ? { label: 'FINAL NOTICE', tone: 'gold' } : undefined,
    bodyHtml: `<p style="margin:0 0 10px">Dear ${o.clientName},</p><p style="margin:0">${c.lead(inv, escapeHtml(o.dueDate))}</p>`,
    cta: card
      ? { label: `Pay ${money(card.charge)} with Apple Pay or card`, url: o.payUrl, note: `Includes ${money(card.fee)} card fee · bank transfer has no fee` }
      : { label: 'View & pay the invoice', url: o.viewUrl },
    secondary: card ? { label: 'View the invoice', url: o.viewUrl } : undefined,
    afterHtml: `${bankBox(money(o.balance), o.invoiceNumber)}<p style="margin:18px 0 0;font-size:13px;color:#7A6F66;line-height:1.5">${c.close}</p>`,
  })
}
