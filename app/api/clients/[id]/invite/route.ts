import { NextRequest, NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { logActivity } from '@/lib/activityLog'
import { sendClientPortalInvite } from '@/lib/clientInvite'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  // Only owner/admin may invite portal users
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  const { data: me } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!me || !['owner', 'admin'].includes(me.role)) {
    return NextResponse.json({ error: 'Only admins can invite clients' }, { status: 403 })
  }

  const body = await req.json().catch(() => ({}))
  const admin = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

  // The invite itself (link, client_contacts, branded email) is shared with
  // the quote-accepted onboarding — see lib/clientInvite.ts.
  const result = await sendClientPortalInvite(admin, {
    clientId: params.id,
    email: typeof body.email === 'string' ? body.email : null,
    baseUrl: process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  const { data: client } = await admin.from('clients').select('company_name').eq('id', params.id).maybeSingle()
  await logActivity(user, 'invite', 'client_portal', params.id, `${client?.company_name ?? 'Client'} · ${result.to}`)

  return NextResponse.json({ success: true, to: result.to })
}
