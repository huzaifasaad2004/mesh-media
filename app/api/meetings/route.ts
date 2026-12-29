import { NextRequest, NextResponse } from 'next/server'
import { requireUser, requireMeetingsWrite, stripProtected } from '@/lib/apiAuth'
import { createMeeting } from '@/lib/meetingCreate'

// RLS-scoped: managers+ see every meeting; anyone else only sees meetings
// they're actually invited to (or tagged to their own client, for a
// client-portal user).
export async function GET() {
  const auth = await requireUser()
  if ('res' in auth) return auth.res
  const { data, error } = await auth.db
    .from('meetings')
    .select('*, client:clients(company_name), organizer:profiles!meetings_organizer_id_fkey(full_name), attendees:meeting_attendees(id, user_id, name, email, role, response_status)')
    .order('start_time', { ascending: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json(data)
}

// Body: { title, description?, client_id?, start_time, end_time, meet_link?,
//         attendees: [{ name, email, role, user_id? }] }
export async function POST(req: NextRequest) {
  const auth = await requireMeetingsWrite()
  if ('res' in auth) return auth.res
  const body = stripProtected(await req.json())
  const { title, start_time, end_time, attendees } = body as {
    title?: string; start_time?: string; end_time?: string
    attendees?: { name: string; email: string; role?: string; user_id?: string }[]
  }
  if (!title?.trim() || !start_time || !end_time) {
    return NextResponse.json({ error: 'title, start_time, and end_time are required' }, { status: 400 })
  }
  if (new Date(end_time) <= new Date(start_time)) {
    return NextResponse.json({ error: 'End time must be after start time' }, { status: 400 })
  }
  if (!Array.isArray(attendees) || attendees.length === 0) {
    return NextResponse.json({ error: 'At least one attendee is required' }, { status: 400 })
  }
  for (const a of attendees) {
    if (!a.name?.trim() || !a.email?.trim()) {
      return NextResponse.json({ error: 'Every attendee needs a name and email' }, { status: 400 })
    }
  }

  try {
    const meeting = await createMeeting({
      title: title.trim(), description: body.description || null, client_id: body.client_id || null,
      start_time, end_time, meet_link: body.meet_link || null, attendees,
    }, auth.user)
    return NextResponse.json(meeting)
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 400 })
  }
}
