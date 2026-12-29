import { COMPANY } from '@/lib/company'
import { escapeHtml } from '@/lib/utils'

// One branded look for every client email: cream page, maroon hero with the
// white Mesh logo, a clear amount/title, one big button, tidy detail rows and
// a quiet footer. Inline styles + tables only — that's what Gmail, Outlook
// and Apple Mail all render the same way.

export const BRAND = { maroon: '#6E1318', deep: '#3D0A0E', cream: '#F6F1EA', sand: '#EEE3D6', ink: '#231B17', muted: '#7A6F66', green: '#238B57' }

const site = () => (process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.m3m.ae').replace(/\/$/, '')

export type EmailRow = [label: string, value: string]

export function brandedEmail(o: {
  /** Small caps line above the title, e.g. "Invoice MM-INV-2026-00104". */
  eyebrow: string
  /** Big line in the hero, e.g. "AED 4,200.00" or "Your shoot is booked". Plain text. */
  title: string
  /** Under the title. Plain text. */
  subtitle?: string
  /** A pill in the hero, e.g. "PAID IN FULL". */
  badge?: { label: string; tone?: 'green' | 'gold' | 'light' }
  /** Already-safe HTML paragraphs. */
  bodyHtml: string
  cta?: { label: string; url: string; note?: string }
  secondary?: { label: string; url: string }
  /** Detail rows (values are escaped here). */
  rows?: EmailRow[]
  rowsTitle?: string
  /** Extra safe HTML after the rows (bank details box etc). */
  afterHtml?: string
  /** Hidden preview text shown in the inbox list. */
  preview?: string
}) {
  const b = BRAND
  const badge = o.badge
    ? `<div style="display:inline-block;margin-top:14px;padding:6px 12px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.06em;${
        o.badge.tone === 'green' ? 'background:#E6F4EC;color:#1C6E45' : o.badge.tone === 'gold' ? 'background:#F6ECD6;color:#8A5E12' : 'background:rgba(255,255,255,.16);color:#fff'
      }">${escapeHtml(o.badge.label)}</div>`
    : ''
  const rows = o.rows?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:22px;border-top:1px solid ${b.sand}">
        ${o.rowsTitle ? `<tr><td colspan="2" style="padding:14px 0 6px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:${b.muted}">${escapeHtml(o.rowsTitle)}</td></tr>` : ''}
        ${o.rows
          .map(([k, v], i) => {
            const last = i === o.rows!.length - 1 && /total|balance|amount due/i.test(k)
            return `<tr><td style="padding:9px 0;font-size:14px;color:${last ? b.ink : b.muted};${last ? 'font-weight:700;' : ''}border-bottom:1px solid #F3ECE3">${escapeHtml(k)}</td><td style="padding:9px 0;font-size:14px;text-align:right;font-weight:${last ? 800 : 600};color:${last ? b.maroon : b.ink};border-bottom:1px solid #F3ECE3">${escapeHtml(v)}</td></tr>`
          })
          .join('')}
      </table>`
    : ''
  const cta = o.cta
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px"><tr><td align="center" bgcolor="${b.maroon}" style="border-radius:14px;background:${b.maroon};background-image:linear-gradient(135deg,${b.maroon},${b.deep})">
        <a href="${o.cta.url}" style="display:block;padding:16px 20px;color:#fff;text-decoration:none;font-weight:700;font-size:16px;letter-spacing:.01em">${escapeHtml(o.cta.label)}</a>
      </td></tr></table>
      ${o.cta.note ? `<p style="margin:8px 0 0;text-align:center;font-size:12px;color:${b.muted}">${escapeHtml(o.cta.note)}</p>` : ''}`
    : ''
  const secondary = o.secondary
    ? `<p style="margin:16px 0 0;text-align:center;font-size:14px"><a href="${o.secondary.url}" style="color:${b.maroon};font-weight:600;text-decoration:none">${escapeHtml(o.secondary.label)} →</a></p>`
    : ''

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:${b.cream};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:${b.ink}">
${o.preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(o.preview)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${b.cream};padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
  <tr><td bgcolor="${b.maroon}" style="border-radius:22px 22px 0 0;background:${b.maroon};background-image:radial-gradient(circle at 100% 0%,#8E2A30 0%,rgba(142,42,48,0) 55%),linear-gradient(160deg,${b.maroon} 0%,${b.deep} 100%);padding:26px 28px 30px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td><img src="${site()}/brand/mm_logo_a.png" width="118" alt="MeshMedia" style="display:block;border:0;height:auto"></td>
      <td align="right"><img src="${site()}/brand/mm_mark_cream.png" width="22" alt="" style="display:inline-block;border:0;opacity:.55"></td>
    </tr></table>
    <div style="margin-top:26px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:rgba(255,255,255,.7)">${escapeHtml(o.eyebrow)}</div>
    <div style="margin-top:6px;font-size:30px;line-height:1.15;font-weight:800;color:#fff;font-family:Georgia,'Times New Roman',serif">${escapeHtml(o.title)}</div>
    ${o.subtitle ? `<div style="margin-top:6px;font-size:14px;color:rgba(255,255,255,.78)">${escapeHtml(o.subtitle)}</div>` : ''}
    ${badge}
  </td></tr>
  <tr><td bgcolor="#ffffff" style="background:#fff;border-radius:0 0 22px 22px;padding:28px 28px 30px;font-size:15px;line-height:1.6">
    ${o.bodyHtml}
    ${cta}
    ${secondary}
    ${rows}
    ${o.afterHtml ?? ''}
  </td></tr>
  <tr><td align="center" style="padding:20px 12px 0;font-size:12px;line-height:1.7;color:${b.muted}">
    <strong style="color:${b.ink}">${escapeHtml(COMPANY.name)}</strong><br>
    ${escapeHtml(COMPANY.address)}, ${escapeHtml(COMPANY.city)}<br>
    <a href="mailto:${COMPANY.email}" style="color:${b.muted}">${COMPANY.email}</a> · <a href="https://wa.me/${COMPANY.whatsapp}" style="color:${b.muted}">WhatsApp</a> · <a href="https://${COMPANY.website}" style="color:${b.muted}">${COMPANY.website}</a>
  </td></tr>
</table></td></tr></table></body></html>`
}

/** Bank transfer box, the same everywhere. */
export function bankBox(amount: string, reference: string) {
  const b = BRAND
  const r = (k: string, v: string) => `<tr><td style="padding:3px 0;color:${b.muted};font-size:13px">${k}</td><td style="padding:3px 0;font-size:13px;text-align:right;font-weight:600">${escapeHtml(v)}</td></tr>`
  return `<div style="margin-top:22px;background:#FAF6F0;border:1px solid ${b.sand};border-radius:14px;padding:16px 18px">
    <div style="font-size:13px;font-weight:700;margin-bottom:8px">Or pay by bank transfer — no fee</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${r('Amount', amount)}${r('Account name', COMPANY.account_name)}${r('IBAN', COMPANY.iban)}${r('Account no.', COMPANY.account_number)}${r('Bank', COMPANY.bank_name)}${r('Reference', reference)}
    </table></div>`
}
