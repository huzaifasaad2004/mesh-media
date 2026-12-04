import { NextRequest, NextResponse } from 'next/server'
import { createClient as createAdmin } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { notifyUsers } from '@/lib/notify'
import { isAdmin } from '@/lib/roles'
import { CLIENT_REQUEST_STATUSES, workingClientIds } from '@/lib/clientRequests'

const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const { data: me } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!me || !['owner', 'admin', 'manager', 'member'].includes(me.role)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }

  const { status } = await req.json()
  if (!CLIENT_REQUEST_STATUSES.includes(status)) return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
  // Non-admins may only move requests for clients they work with (same scope as the list).
  if (!isAdmin(me.role)) {
    const { data: request } = await admin().from('client_requests').select('client_id').eq('id', params.id).maybeSingle()
    const ids = await workingClientIds(admin(), user.id)
    if (!request?.client_id || !ids.has(request.client_id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const { data, error } = await admin().from('client_requests').update({ status }).eq('id', params.id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  // Tell the client who asked that their request moved.
  const LABEL: Record<string, string> = { open: 'reopened', in_progress: 'in progress', resolved: 'resolved', closed: 'closed' }
  if (data?.created_by && data.created_by !== user.id && LABEL[status]) {
    await notifyUsers(admin(), {
      userIds: [data.created_by], title: `Your request is ${LABEL[status]}`, body: data.subject,
      href: '/portal', category: 'critical_alert', email: false,
    }).catch(() => {})
  }
  return NextResponse.json(data)
}
