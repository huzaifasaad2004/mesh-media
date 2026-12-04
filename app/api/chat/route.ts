import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { CHAT_STAFF_ROLES } from '@/lib/chat'

const STAFF = CHAT_STAFF_ROLES

export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()

  // Make the first visit useful without requiring a separate setup screen.
  const { count } = await db.from('chat_channels').select('id', { count: 'exact', head: true })
  if (count === 0) {
    const { data: general } = await db.from('chat_channels').insert({
      name: 'general', description: 'Company-wide announcements and conversation',
      kind: 'channel', is_private: false, created_by: auth.user.id,
    }).select('id').single()
    if (general) await db.from('chat_channel_members').insert({ channel_id: general.id, user_id: auth.user.id, role: 'owner' })
  }

  const [{ data: channels, error }, { data: people }] = await Promise.all([
    auth.db.from('chat_channels').select('*, members:chat_channel_members(user_id, role, last_read_at, profile:profiles(id, full_name, email, avatar_url, role))').order('updated_at', { ascending: false }),
    db.from('profiles').select('id, full_name, email, avatar_url, role').in('role', STAFF).is('archived_at', null).order('full_name'),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  const channelIds = (channels ?? []).map((channel: any) => channel.id as string)
  const enriched = await withSidebarSummary(db, channels ?? [], channelIds, auth.user.id)
  return NextResponse.json({ channels: enriched, people: people ?? [], me: auth.user.id })
}

export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const body = await req.json()
  const kind = ['channel', 'group', 'direct'].includes(body.kind) ? body.kind : 'channel'
  const memberIds = Array.from(new Set<string>([auth.user.id, ...(Array.isArray(body.member_ids) ? body.member_ids : [])]))
  if (kind === 'direct' && memberIds.length !== 2) return NextResponse.json({ error: 'Choose one person for a direct message' }, { status: 400 })
  if (kind === 'channel' && !body.name?.trim()) return NextResponse.json({ error: 'Channel name is required' }, { status: 400 })

  const db = serviceRole()
  const { data: validMembers } = await db.from('profiles').select('id').in('id', memberIds).in('role', STAFF).is('archived_at', null)
  if ((validMembers ?? []).length !== memberIds.length) {
    return NextResponse.json({ error: 'Every chat member must be an active staff user' }, { status: 400 })
  }
  if (kind === 'direct') {
    const { data: candidates } = await db.from('chat_channels').select('*, members:chat_channel_members(user_id)').eq('kind', 'direct')
    const existing = candidates?.find((c: any) => c.members?.length === 2 && memberIds.every((id) => c.members.some((m: any) => m.user_id === id)))
    if (existing) return NextResponse.json(existing)
  }

  const { data: channel, error } = await db.from('chat_channels').insert({
    name: kind === 'direct' ? null : body.name?.trim(), description: body.description?.trim() || null,
    kind, is_private: kind !== 'channel' || !!body.is_private, created_by: auth.user.id,
  }).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const { error: memberError } = await db.from('chat_channel_members').insert(memberIds.map((userId) => ({
    channel_id: channel.id, user_id: userId, role: userId === auth.user.id ? 'owner' : 'member',
  })))
  if (memberError) { await db.from('chat_channels').delete().eq('id', channel.id); return NextResponse.json({ error: memberError.message }, { status: 400 }) }
  return NextResponse.json(channel, { status: 201 })
}

/** Unread counts + latest message per conversation. One SQL call when the
 *  20261205160000 migration is applied; otherwise the older single query. */
async function withSidebarSummary(db: SupabaseClient, channels: any[], channelIds: string[], me: string) {
  if (!channelIds.length) return []
  const { data: summary, error } = await db.rpc('chat_sidebar_summary', { p_user: me, p_channels: channelIds })
  if (!error && Array.isArray(summary)) {
    const byChannel = new Map<string, any>(summary.map((row: any) => [row.channel_id, row]))
    return channels.map((channel: any) => {
      const row = byChannel.get(channel.id)
      return {
        ...channel,
        unread_count: Number(row?.unread_count ?? 0),
        last_message: row?.last_id ? {
          id: row.last_id, channel_id: channel.id, sender_id: row.last_sender_id,
          body: row.last_body, message_type: row.last_type, created_at: row.last_created_at,
        } : null,
      }
    })
  }

  const { data: sidebarMessages } = await db.from('chat_messages').select('id, channel_id, sender_id, body, message_type, created_at')
    .in('channel_id', channelIds).is('deleted_at', null).order('created_at', { ascending: false }).limit(5000)
  const grouped = new Map<string, any[]>()
  for (const message of sidebarMessages ?? []) {
    const list = grouped.get(message.channel_id) ?? []
    list.push(message)
    grouped.set(message.channel_id, list)
  }
  return channels.map((channel: any) => {
    const mine = channel.members?.find((m: any) => m.user_id === me)
    const list = grouped.get(channel.id) ?? []
    const lastRead = new Date(mine?.last_read_at ?? 0).getTime()
    const unread = list.filter((message) => message.sender_id !== me && new Date(message.created_at).getTime() > lastRead).length
    return { ...channel, unread_count: unread, last_message: list[0] ?? null }
  })
}
