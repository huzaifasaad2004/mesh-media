import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { COMPANY } from '@/lib/company'

/**
 * The client-portal invite (moved here from app/api/clients/[id]/invite so the
 * quote-accepted onboarding can send the exact same invite). Generates a
 * sign-in link (invite, or a magic link for an existing account), links the
 * person to the company, and emails a branded invite via Resend.
 *
 * `db` must be a service-role client and the caller must already be allowed
 * to invite (owner/admin route, or the automatic onboarding).
 */
export type InviteResult = { ok: true; to: string; userId: string } | { ok: false; status: number; error: string }

export async function sendClientPortalInvite(db: SupabaseClient, opts: { clientId: string; email?: string | null; baseUrl: string }): Promise<InviteResult> {
  const { data: client, error: clientError } = await db
    .from('clients').select('id, company_name, email, contact_person').eq('id', opts.clientId).single()
  if (clientError || !client) return { ok: false, status: 404, error: 'Client not found' }

  const email = (opts.email ?? client.email)?.trim()
  if (!email) return { ok: false, status: 400, error: 'Client has no email address — add one first' }

  // Guard: never turn a staff member into a client. One email = one account =
  // one role, so inviting a staff email as a client would demote them.
  const { data: existingProfile } = await db
    .from('profiles').select('id, role').ilike('email', email).maybeSingle()
  if (existingProfile && ['owner', 'admin', 'manager', 'member', 'viewer', 'contractor'].includes(existingProfile.role)) {
    return { ok: false, status: 400, error: 'This email belongs to a team member. Use a different email for client portal access.' }
  }

  // Same click-to-confirm pattern as team invites.
  const fullName = client.contact_person ?? client.company_name
  let actionLink: string | undefined
  let userId: string | undefined

  const invite = await db.auth.admin.generateLink({
    type: 'invite',
    email,
    options: { data: { full_name: fullName, role: 'client' } },
  })

  if (invite.error) {
    const msg = invite.error.message.toLowerCase()
    if (msg.includes('already') || msg.includes('registered') || msg.includes('exists')) {
      // Existing user — send a magic link instead
      const magic = await db.auth.admin.generateLink({ type: 'magiclink', email })
      if (magic.error) return { ok: false, status: 400, error: magic.error.message }
      if (magic.data.properties?.hashed_token) {
        actionLink = `${opts.baseUrl}/auth/confirm?token_hash=${magic.data.properties.hashed_token}&type=magiclink&next=/portal`
      }
      userId = magic.data.user?.id
    } else {
      return { ok: false, status: 400, error: invite.error.message }
    }
  } else {
    if (invite.data.properties?.hashed_token) {
      actionLink = `${opts.baseUrl}/auth/confirm?token_hash=${invite.data.properties.hashed_token}&type=invite&next=/portal`
    }
    userId = invite.data.user?.id
  }

  if (!actionLink || !userId) return { ok: false, status: 500, error: 'Could not generate an invite link' }

  // Link the user to this client and ensure client role
  await db.from('client_contacts').upsert({ user_id: userId, client_id: opts.clientId }, { onConflict: 'user_id,client_id' })
  await db.from('profiles').update({ role: 'client' }).eq('id', userId)

  if (!process.env.RESEND_API_KEY) return { ok: false, status: 500, error: 'Invite created but email is not configured (RESEND_API_KEY)' }
  const resend = new Resend(process.env.RESEND_API_KEY)
  const { error: sendError } = await resend.emails.send({
    from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'hello@m3m.ae'}>`,
    to: email,
    subject: `Your MeshMedia client portal is ready`,
    html: `
<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
  body { font-family: Inter, Arial, sans-serif; margin:0; background:#f5f5f5; color:#1a1a1a; }
  .wrap { max-width:520px; margin:32px auto; background:#fff; border-radius:12px; overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,.08); }
  .header { background:#6E1318; padding:28px 32px; }
  .header h1 { color:#fff; margin:0; font-size:20px; font-weight:700; }
  .body { padding:28px 32px; font-size:14px; line-height:1.6; }
  .cta { display:inline-block; background:#6E1318; color:#fff !important; text-decoration:none; padding:13px 26px; border-radius:8px; font-weight:600; margin:18px 0; }
  .footer { background:#f9f9f9; border-top:1px solid #eee; padding:16px 32px; font-size:11px; color:#999; text-align:center; }
</style></head><body>
<div class="wrap">
  <div class="header"><h1>${COMPANY.name}</h1></div>
  <div class="body">
    <p>Hi ${escapeHtml(fullName)},</p>
    <p>You've been given access to your private client portal, where you can view your projects, approve quotations, see invoices, download files, and send us requests.</p>
    <p><a href="${actionLink}" class="cta">Open my client portal →</a></p>
    <p style="color:#888;font-size:12px;">This secure link signs you in automatically. If the button doesn't work, copy and paste this URL into your browser:<br>${actionLink}</p>
  </div>
  <div class="footer">${COMPANY.name} · ${COMPANY.email} · ${COMPANY.phone}</div>
</div>
</body></html>`,
  })
  if (sendError) return { ok: false, status: 500, error: `Invite created but email failed: ${sendError.message}` }

  return { ok: true, to: email, userId }
}

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#039;')
