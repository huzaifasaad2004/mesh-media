import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import {
  SENDER_SELECT, afterMessageSaved, attachSignedUrls, canAccessChatChannel, chatRecipients,
  cleanClientId, insertChatMessage, validReplyId,
} from '@/lib/chat'

const PAGE = 60

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  if (!await canAccessChatChannel(auth.user.id, params.id)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const before = req.nextUrl.searchParams.get('before')
  if (before && Number.isNaN(Date.parse(before))) return NextResponse.json({ error: 'Invalid cursor' }, { status: 400 })
  const db = serviceRole()
  let query = db.from('chat_messages')
    .select(`*, ${SENDER_SELECT}, reactions:chat_reactions(emoji, user_id), receipts:chat_message_receipts(user_id, delivered_at, read_at), mentions:chat_mentions(user_id)`)
    .eq('channel_id', params.id).order('created_at', { ascending: false }).limit(PAGE)
  if (before) query = query.lt('created_at', before)
  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  const deliveredAt = new Date().toISOString()
  const ids = (data ?? []).map((message: any) => message.id as string)
  const voiceIds = (data ?? []).filter((message: any) => message.message_type === 'voice').map((message: any) => message.id as string)
  const replyIds = Array.from(new Set((data ?? []).map((message: any) => message.reply_to_id).filter(Boolean))) as string[]

  // Independent lookups in parallel. "Played" needs the voice migration — if it
  // isn't applied yet the query errors and voice notes simply show as unplayed.
  const [, playsResult, repliesResult] = await Promise.all([
    ids.length
      ? db.from('chat_message_receipts').update({ delivered_at: deliveredAt })
        .eq('user_id', auth.user.id).in('message_id', ids).is('delivered_at', null)
      : Promise.resolve(null),
    voiceIds.length
      ? db.from('chat_voice_plays').select('message_id, user_id, played_at').in('message_id', voiceIds)
      : Promise.resolve({ data: [] as any[], error: null }),
    replyIds.length
      ? db.from('chat_messages').select('id, body, sender_id, message_type, deleted_at, sender:profiles!chat_messages_sender_id_fkey(full_name)')
        .in('id', replyIds).eq('channel_id', params.id)
      : Promise.resolve({ data: [] as any[], error: null }),
  ])

  const playsByMessage = new Map<string, { user_id: string; played_at: string }[]>()
  for (const play of (playsResult as any)?.error ? [] : (playsResult as any)?.data ?? []) {
    const list = playsByMessage.get(play.message_id) ?? []
    list.push({ user_id: play.user_id, played_at: play.played_at })
    playsByMessage.set(play.message_id, list)
  }
  const replyById = new Map<string, any>(((repliesResult as any)?.data ?? []).map((reply: any) => [reply.id, reply]))

  const rows = (data ?? []).reverse().map((message: any) => {
    const reply = message.reply_to_id ? replyById.get(message.reply_to_id) : null
    const replySender = Array.isArray(reply?.sender) ? reply.sender[0] : reply?.sender
    return {
      ...message,
      // A deleted message keeps its place but none of its content.
      ...(message.deleted_at ? { body: null, attachment_path: null, attachment_name: null, voice_waveform: null } : {}),
      receipts: (message.receipts ?? []).map((receipt: any) => receipt.user_id === auth.user.id && !receipt.delivered_at
        ? { ...receipt, delivered_at: deliveredAt }
        : receipt),
      plays: playsByMessage.get(message.id) ?? [],
      reply: reply ? {
        id: reply.id,
        body: reply.deleted_at ? null : reply.body,
        message_type: reply.message_type,
        sender: { full_name: replySender?.full_name ?? 'Team member' },
      } : null,
    }
  })
  return NextResponse.json(await attachSignedUrls(rows))
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  if (!await canAccessChatChannel(auth.user.id, params.id)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const text = typeof body.body === 'string' ? body.body.trim().slice(0, 10000) : ''
  if (!text) return NextResponse.json({ error: 'Message cannot be empty' }, { status: 400 })
  const db = serviceRole()
  const replyId = await validReplyId(db, params.id, body.reply_to_id)
  const { data, error, duplicate } = await insertChatMessage(db, {
    channel_id: params.id, sender_id: auth.user.id, body: text, reply_to_id: replyId,
    client_id: cleanClientId(body.client_id),
  })
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Message failed' }, { status: 400 })
  if (duplicate) return NextResponse.json(data, { status: 200 })

  const { ids: recipientIds } = await chatRecipients(db, params.id, auth.user.id)
  const requestedMentions = Array.isArray(body.mention_user_ids) ? body.mention_user_ids.filter((id: unknown): id is string => typeof id === 'string') : []
  const validRequestedIds = Array.from(new Set<string>(requestedMentions.filter((id: string) => recipientIds.includes(id))))
  const { data: mentionedPeople } = validRequestedIds.length
    ? await db.from('profiles').select('id, full_name, email').in('id', validRequestedIds)
    : { data: [] }
  const mentionIds = (mentionedPeople ?? []).filter((person) => {
    const label = person.full_name || person.email
    return !!label && text.toLocaleLowerCase().includes(`@${label.toLocaleLowerCase()}`)
  }).map((person) => person.id)
  await Promise.all([
    afterMessageSaved(db, params.id, data.id, auth.user.id, recipientIds),
    mentionIds.length ? db.from('chat_mentions').insert(mentionIds.map((userId) => ({ message_id: data.id, user_id: userId }))) : Promise.resolve(),
  ])
  return NextResponse.json(data, { status: 201 })
}
