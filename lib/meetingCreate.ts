import type { User } from '@supabase/supabase-js'
import { serviceRole } from '@/lib/apiAuth'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { createMeetEvent, isGoogleCalendarConnected } from '@/lib/google/calendar'
import { sendMeetingEmail, scheduleAttendeeReminders } from '@/lib/meetingEmail'

const ATTENDEE_ROLES = ['staff', 'contractor', 'client', 'other']

export type NewMeeting = {
  title: string
  description?: string | null
  client_id?: string | null
  start_time: string
  end_time: string
  meet_link?: string | null
  attendees: { name: string; email: string; role?: string; user_id?: string | null }[]
  /** Extra columns (booking_type_id, booked_via). */
  extra?: Record<string, unknown>
}

/** Creates a meeting with a Google Meet link (when Google is connected),
 *  attendees, branded invite emails, reminders and in-app notifications.
 *  Shared by POST /api/meetings and bookings. `actor` is who made it (null
 *  for a website booking); `organizerId` defaults to the actor. */
export async function createMeeting(input: NewMeeting, actor: User | null, organizerId?: string | null) {
  const title = input.title
  const start_time = input.start_time
  const end_time = input.end_time
  const attendees = input.attendees
  const body = { description: input.description ?? null, client_id: input.client_id ?? null, meet_link: input.meet_link ?? null }
  const auth = { user: { id: organizerId ?? actor?.id ?? null } as { id: string | null } }
  const db = serviceRole()
  const { data: organizer } = auth.user.id ? await db.from('profiles').select('full_name').eq('id', auth.user.id).single() : { data: null }

  // Try to mint a real Google Meet link. Never let a Calendar failure block
  // scheduling — the meeting still gets created, just with meet_link null
  // (or whatever manual link the organizer pasted) and a recorded error.
  let meetLink: string | null = body.meet_link || null
  let calendarEventId: string | null = null
  let calendarSyncError: string | null = null
  if (await isGoogleCalendarConnected()) {
    try {
      const result = await createMeetEvent({
        title: title.trim(),
        description: body.description || null,
        startTime: start_time,
        endTime: end_time,
        attendeeEmails: attendees.map((a) => a.email.trim()),
      })
      calendarEventId = result.eventId
      meetLink = result.meetLink ?? meetLink
    } catch (e: any) {
      calendarSyncError = e.message ?? 'Google Calendar sync failed'
    }
  } else if (!meetLink) {
    calendarSyncError = 'Google Calendar is not connected — paste a Meet link manually or ask an admin to finish the Google setup.'
  }

  const { data: meeting, error } = await db.from('meetings').insert({
    title: title.trim(),
    description: body.description || null,
    client_id: body.client_id || null,
    organizer_id: auth.user.id,
    ...(input.extra ?? {}),
    start_time, end_time,
    meet_link: meetLink,
    calendar_event_id: calendarEventId,
    calendar_sync_error: calendarSyncError,
  }).select('*, client:clients(company_name)').single()
  if (error) throw new Error(error.message)

  const { data: createdAttendees, error: attErr } = await db.from('meeting_attendees').insert(
    attendees.map((a) => ({
      meeting_id: meeting.id,
      user_id: a.user_id || null,
      name: a.name.trim(),
      email: a.email.trim(),
      role: ATTENDEE_ROLES.includes(a.role ?? '') ? a.role : 'other',
    }))
  ).select('*')
  if (attErr) throw new Error(attErr.message)

  if (actor) await logActivity(actor, 'create', 'meeting', meeting.id, `${title} · ${createdAttendees.length} attendee(s)`)

  // Email every attendee (best-effort, failures don't block the response),
  // and notify anyone with an account in-app too. Reminders are scheduled
  // right now via Resend's native scheduledAt — exact to the minute,
  // no polling cron required.
  const emailResults = await Promise.all(createdAttendees.map(async (a) => {
    const inviteResult = await sendMeetingEmail(a.email, 'invite', {
      attendeeName: a.name, title: meeting.title, description: meeting.description,
      startTime: meeting.start_time, endTime: meeting.end_time, meetLink: meeting.meet_link,
      organizerName: organizer?.full_name ?? 'Your team',
    })
    const reminders = await scheduleAttendeeReminders(a, meeting, organizer?.full_name ?? 'Your team')
    await db.from('meeting_attendees').update(reminders).eq('id', a.id)
    return { email: a.email, ...inviteResult }
  }))

  const notifyIds = createdAttendees.map((a) => a.user_id).filter((id): id is string => !!id && id !== auth.user.id)
  if (notifyIds.length) {
    await notifyUsers(db, {
      userIds: notifyIds,
      title: 'New meeting scheduled',
      body: `${meeting.title} · ${new Date(meeting.start_time).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })}`,
      href: '/meetings',
      category: 'meeting',
    })
  }

  return { ...meeting, attendees: createdAttendees, emailResults }
}
