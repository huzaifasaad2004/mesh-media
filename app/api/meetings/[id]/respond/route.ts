import { NextRequest, NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { notifyUsers } from '@/lib/notify'

// Body: { response: 'accepted' | 'declined' }
// Any invited attendee (staff/contractor/client-portal user) can respond to
// their own invite — RLS's "meeting attendees self respond" policy backs this.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const { response } = await req.json()
  if (!['accepted', 'declined'].includes(response)) {
    return NextResponse.json({ error: 'response must be accepted or declined' }, { status: 400 })
  }

  const { data, error } = await auth.db
    .from('meeting_attendees')
    .update({ response_status: response })
    .eq('meeting_id', params.id)
    .eq('user_id', auth.user.id)
    .select()
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'You are not an attendee of this meeting' }, { status: 404 })

  // Let whoever set up the meeting know.
  const db = serviceRole()
  const [{ data: meeting }, { data: me }] = await Promise.all([
    db.from('meetings').select('id, title, organizer_id').eq('id', params.id).maybeSingle(),
    db.from('profiles').select('full_name, email').eq('id', auth.user.id).maybeSingle(),
  ])
  if (meeting?.organizer_id && meeting.organizer_id !== auth.user.id) {
    await notifyUsers(db, {
      userIds: [meeting.organizer_id],
      title: `${me?.full_name || me?.email || 'Someone'} ${response === 'accepted' ? 'accepted' : 'declined'}`,
      body: meeting.title ?? 'Your meeting', href: '/meetings', category: 'meeting', email: false,
    }).catch(() => {})
  }

  return NextResponse.json(data)
}
