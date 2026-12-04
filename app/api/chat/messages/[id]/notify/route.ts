import { NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { VOICE_PUSH_TEXT, canAccessChatChannel, chatRecipients } from '@/lib/chat'
import { notifyUsers } from '@/lib/notify'
import { sendBrowserPush } from '@/lib/push'

export async function POST(_: Request, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: message } = await db.from('chat_messages')
    .select('id, channel_id, sender_id, body, message_type, attachment_name, created_at, sender:profiles!chat_messages_sender_id_fkey(full_name, email), mentions:chat_mentions(user_id)')
    .eq('id', params.id).maybeSingle()
  if (!message || message.sender_id !== auth.user.id || !await canAccessChatChannel(auth.user.id, message.channel_id)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }
  // Only for a message that was just sent — an old message can't be used to
  // re-alert the whole team.
  if (Date.now() - new Date(message.created_at).getTime() > 10 * 60_000) return NextResponse.json({ ok: true, skipped: true })

  const { channel, ids: userIds } = await chatRecipients(db, message.channel_id, auth.user.id)
  const sender = Array.isArray(message.sender) ? message.sender[0] : message.sender
  const senderName = sender?.full_name || sender?.email || 'A teammate'
  const preview = message.message_type === 'voice'
    ? VOICE_PUSH_TEXT
    : message.body || (message.message_type === 'image' ? '📷 Photo' : `📎 ${message.attachment_name || 'File'}`)
  const mentionIds = (message.mentions ?? []).map((mention: any) => mention.user_id as string).filter((id: string) => userIds.includes(id))
  const href = `/chat?channel=${message.channel_id}`
  const pushBase = { body: String(preview).slice(0, 240), href, tag: `mesh-chat-${message.channel_id}` }
  // In group conversations the push says who sent it ("Sara: 🎤 Voice message").
  const groupBody = channel?.kind === 'direct' ? pushBase.body : `${senderName.split(' ')[0]}: ${pushBase.body}`.slice(0, 240)
  await Promise.all([notifyUsers(db, {
    userIds,
    title: `New message from ${senderName}`,
    body: String(preview).slice(0, 240),
    href,
    category: 'chat',
    // The two pushes below already reach everyone (with nicer titles) —
    // letting notifyUsers push too sent every chat message twice.
    push: false,
    // Chat is instant on phone + web; an email per message is just noise.
    email: false,
  }), sendBrowserPush(mentionIds, {
    ...pushBase,
    title: `${senderName} mentioned you`,
  }), sendBrowserPush(userIds.filter((id) => !mentionIds.includes(id)), {
    ...pushBase,
    body: groupBody,
    title: channel?.kind === 'direct' ? senderName : channel?.name ? `#${channel.name}` : 'Mesh Chat',
  })])
  return NextResponse.json({ ok: true })
}
