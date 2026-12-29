import { brandedEmail } from '@/lib/emailLayout'
import { NextRequest, NextResponse } from 'next/server'
import { Resend } from 'resend'
import { serviceRole } from '@/lib/apiAuth'
import { bookingCaller, typesFor } from '@/lib/booking'
import { slotStillFree } from '@/lib/availability'
import { createMeeting } from '@/lib/meetingCreate'
import { notifyUsers, staffIds } from '@/lib/notify'
import { escapeHtml } from '@/lib/utils'

export const dynamic = 'force-dynamic'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' })

// Book a slot. Body: { type_id, start (ISO), notes?, client_id? (staff),
//   name?, email?, phone?, company? (public /book page) }
// Meetings become normal meetings (Google Meet + invites + reminders);
// shoots become planned shoots with the type's people as crew.
export async function POST(req: NextRequest) {
  const caller = await bookingCaller()
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const str = (k: string, max = 200) => (typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, max) : '')
  const db = serviceRole()

  const type = (await typesFor(db, caller)).find((t) => t.id === str('type_id'))
  if (!type) return NextResponse.json({ error: 'That booking type isn’t available.' }, { status: 404 })
  const start = str('start', 40)
  if (!start || !Number.isFinite(Date.parse(start))) return NextResponse.json({ error: 'Pick a time' }, { status: 400 })
  const end = new Date(Date.parse(start) + type.duration_minutes * 60000).toISOString()
  const notes = str('notes', 1000)

  // Who is it for?
  let client: { id: string; company_name: string; email: string | null; contact_person: string | null } | null = null
  let guest: { name: string; email: string; userId: string | null } | null = null
  if (caller.kind === 'client') {
    const { data: ids } = await db.from('client_contacts').select('client_id').eq('user_id', caller.userId).limit(1)
    const cid = (ids?.[0] as any)?.client_id
    const { data: c } = cid ? await db.from('clients').select('id, company_name, email, contact_person').eq('id', cid).maybeSingle() : { data: null }
    client = c as any
    guest = { name: caller.name || client?.contact_person || client?.company_name || 'Client', email: caller.email || client?.email || '', userId: caller.userId }
  } else if (caller.kind === 'staff') {
    const cid = str('client_id', 40)
    if (cid) {
      const { data: c } = await db.from('clients').select('id, company_name, email, contact_person').eq('id', cid).maybeSingle()
      client = c as any
      if (client?.email) guest = { name: client.contact_person || client.company_name, email: client.email, userId: null }
    }
  } else {
    const name = str('name', 120); const email = str('email', 200).toLowerCase()
    if (!name || !EMAIL.test(email)) return NextResponse.json({ error: 'Please add your name and a valid email' }, { status: 400 })
    if (str('website', 100)) return NextResponse.json({ ok: true }) // honeypot
    guest = { name, email, userId: null }
  }

  if (!(await slotStillFree(db, type.people, start, type.duration_minutes))) {
    return NextResponse.json({ error: 'Sorry, that time was just taken. Please pick another.' }, { status: 409 })
  }

  const { data: people } = await db.from('profiles').select('id, full_name, email').in('id', type.people.length ? type.people : ['00000000-0000-0000-0000-000000000000'])
  const team = (people ?? []) as { id: string; full_name: string | null; email: string | null }[]
  const via = caller.kind === 'public' ? 'website' : caller.kind === 'client' ? (str('via', 10) === 'portal' ? 'portal' : 'app') : 'app'
  const who = client?.company_name || (caller.kind === 'public' ? (str('company', 120) || guest?.name) : null) || 'Mesh Media'

  // Public bookings also land in the CRM as a website lead.
  if (caller.kind === 'public' && guest) {
    const { data: first } = await db.from('pipeline_stages').select('id').order('position').limit(1).maybeSingle()
    await db.from('leads').insert({
      company_name: str('company', 120) || guest.name, contact_name: guest.name, email: guest.email, phone: str('phone', 40) || null,
      source: 'website', stage_id: (first as any)?.id ?? null, status: 'open', assigned_to: type.people[0] ?? null,
      notes: `Booked “${type.name}” for ${when(start)} on the website.${notes ? `\n${notes}` : ''}`,
    }).then(() => undefined, () => undefined)
  }

  if (type.kind === 'meeting') {
    const attendees = [
      ...team.filter((p) => p.email).map((p) => ({ name: p.full_name || p.email!, email: p.email!, role: 'staff', user_id: p.id })),
      ...(guest?.email ? [{ name: guest.name, email: guest.email, role: caller.kind === 'public' ? 'other' : 'client', user_id: guest.userId }] : []),
    ]
    if (!attendees.length) return NextResponse.json({ error: 'Nobody is set up for this booking type yet.' }, { status: 400 })
    try {
      const meeting = await createMeeting({
        title: `${type.name} · ${who}`,
        description: [notes, `Booked ${via === 'website' ? 'on the website' : 'in the app'}.`].filter(Boolean).join('\n\n'),
        client_id: client?.id ?? null, start_time: start, end_time: end, attendees,
        extra: { booking_type_id: type.id, booked_via: via },
      }, null, type.people[0] ?? null)
      return NextResponse.json({ ok: true, kind: 'meeting', id: meeting.id, start, end, meet_link: meeting.meet_link ?? null })
    } catch (e: any) {
      return NextResponse.json({ error: e.message ?? 'Couldn’t book that' }, { status: 400 })
    }
  }

  // Shoot: a planned shoot with the type's people as crew.
  const { data: shoot, error } = await db.from('shoots').insert({
    title: `Shoot · ${who}`.slice(0, 160), client_id: client?.id ?? null, call_at: start, wrap_at: end, status: 'planned',
    notes: [notes, `Booked by ${guest?.name ?? 'the team'} ${via === 'website' ? 'on the website' : 'in the app'} — add the location and shot list.`].filter(Boolean).join('\n\n').slice(0, 5000),
    created_by: caller.kind === 'public' ? null : caller.userId, booking_type_id: type.id, booked_via: via, approval: 'planning',
  }).select('id').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (team.length) await db.from('shoot_crew').insert(team.map((p) => ({ shoot_id: shoot.id, user_id: p.id })))

  const owners = await staffIds(db, ['owner', 'admin'])
  await notifyUsers(db, {
    userIds: Array.from(new Set([...team.map((p) => p.id), ...owners])),
    title: `Shoot booked: ${who}`,
    body: `${type.name} · ${when(start)} — plan the brief (location, shots, references) and send it for approval`,
    href: `/shoots/${shoot.id}`, category: 'meeting',
  }).catch(() => {})
  if (guest?.email && process.env.RESEND_API_KEY) {
    await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: `MeshMedia <${process.env.RESEND_FROM_EMAIL ?? 'invoices@m3m.ae'}>`,
      to: guest.email,
      subject: `Your shoot is booked · ${when(start)}`,
      html: brandedEmail({
        preview: `Your ${type.name} is booked for ${when(start)}`,
        eyebrow: 'Booking confirmed',
        title: 'Your shoot is booked',
        subtitle: `${when(start)} · Abu Dhabi time`,
        badge: { label: String(type.name).toUpperCase(), tone: 'light' },
        bodyHtml: `<p style="margin:0 0 10px">Hi ${escapeHtml(guest.name)},</p><p style="margin:0">You’re in our calendar. Our production team will be in touch shortly to confirm the location and plan the shots with you — references and ideas are always welcome, just reply to this email.</p>`,
      }),
    }).catch(() => undefined)
  }
  return NextResponse.json({ ok: true, kind: 'shoot', id: shoot.id, start, end })
}
