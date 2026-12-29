import { NextRequest, NextResponse } from 'next/server'
import { docLink } from '@/lib/docAccess'
import { Resend } from 'resend'
import { serviceRole } from '@/lib/apiAuth'
import { requireCronOrFinanceWrite } from '@/lib/cron'
import { logActivity } from '@/lib/activityLog'
import { reminderHtml } from '@/lib/reminderEmail'
import { escapeHtml } from '@/lib/utils'

export const runtime = 'nodejs'

// Escalating overdue reminders — polite on day 0, firm at 7 days overdue,
// final notice at 14. Stops automatically once an invoice is no longer
// 'overdue' (paid/cancelled), since it's excluded from the query below.
const STAGES = [
  { stage: 1, minDaysOverdue: 0, subjectPrefix: 'Payment Reminder', tone: 'polite' as const },
  { stage: 2, minDaysOverdue: 7, subjectPrefix: 'Second Reminder — Payment Overdue', tone: 'firm' as const },
  { stage: 3, minDaysOverdue: 14, subjectPrefix: 'Final Notice — Payment Seriously Overdue', tone: 'final' as const },
]

async function run(req: NextRequest) {
  const auth = await requireCronOrFinanceWrite(req)
  if ('res' in auth) return auth.res

  // Dry run: compute exactly what would be sent/skipped — no email, no
  // status flip, no dunning_stage/last_reminder_sent_at write. Safe to call
  // anytime against real production data to sanity-check the logic before
  // trusting the real (mutating) run.
  const dryRun = req.nextUrl.searchParams.get('dryRun') === '1' || req.nextUrl.searchParams.get('dryRun') === 'true'

  const db = serviceRole()
  const today = new Date().toISOString().split('T')[0]

  // Flip anything past due into 'overdue' first, so the query below is accurate.
  // A partially_paid invoice keeps its status (it still has a real payment
  // history to preserve) but is just as overdue — dunning targets it too.
  if (!dryRun) {
    await db.from('invoices').update({ status: 'overdue' }).eq('status', 'sent').lt('due_date', today)
  }

  const { data: overdue } = await db
    .from('invoices')
    .select('id, invoice_number, total, amount_paid, due_date, dunning_stage, status, public_token, client:clients(company_name, email, contact_person)')
    .in('status', dryRun ? ['sent', 'overdue', 'partially_paid'] : ['overdue', 'partially_paid'])
    .lt('due_date', today)

  const resend = !dryRun && process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin

  const sent: string[] = []
  const skipped: string[] = []
  const preview: Array<{ invoice_number: string; client: string; email: string | null; stage: number; tone: string; amount: string; days_overdue: number; would_email: boolean }> = []

  for (const inv of overdue ?? []) {
    const client = inv.client as any
    if (!client?.email) { skipped.push(`${inv.invoice_number} (no client email)`); continue }

    const daysOverdue = Math.floor((Date.now() - new Date(inv.due_date).getTime()) / (24 * 60 * 60 * 1000))
    const target = [...STAGES].reverse().find((s) => daysOverdue >= s.minDaysOverdue)
    if (!target || target.stage <= inv.dunning_stage) { skipped.push(`${inv.invoice_number} (not due for next stage)`); continue }

    const amount = `AED ${(Number(inv.total) - Number(inv.amount_paid ?? 0)).toLocaleString('en-AE', { minimumFractionDigits: 2 })}`

    if (dryRun) {
      preview.push({
        invoice_number: inv.invoice_number, client: client.company_name, email: client.email,
        stage: target.stage, tone: target.tone, amount, days_overdue: daysOverdue, would_email: true,
      })
      continue
    }

    const dueDateLabel = new Date(inv.due_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    const url = docLink(baseUrl, 'invoice', inv.id, (inv as any).public_token)
    const clientName = escapeHtml(client.contact_person ?? client.company_name)

    if (resend) {
      const { error: sendError } = await resend.emails.send({
        from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'invoices@m3m.ae'}>`,
        to: client.email,
        subject: `${target.subjectPrefix}: Invoice ${inv.invoice_number}`,
        html: reminderHtml({
          tone: target.tone, clientName, invoiceNumber: inv.invoice_number,
          balance: Number(inv.total) - Number(inv.amount_paid ?? 0), dueDate: dueDateLabel, viewUrl: url,
          payUrl: `${baseUrl}/api/invoices/${inv.id}/pay?token=${encodeURIComponent((inv as any).public_token ?? '')}`,
        }),
      })
      if (sendError) { skipped.push(`${inv.invoice_number} (send failed)`); continue }
    }

    await db.from('invoices').update({ dunning_stage: target.stage, last_reminder_sent_at: new Date().toISOString() }).eq('id', inv.id)
    sent.push(`${inv.invoice_number} (stage ${target.stage})`)
  }

  if (dryRun) return NextResponse.json({ dryRun: true, would_send: preview, skipped })

  if (auth.user) await logActivity(auth.user, 'run', 'dunning', null, `${sent.length} reminders sent, ${skipped.length} skipped`)

  return NextResponse.json({ success: true, sent, skipped })
}

export async function GET(req: NextRequest) { return run(req) }
export async function POST(req: NextRequest) { return run(req) }
