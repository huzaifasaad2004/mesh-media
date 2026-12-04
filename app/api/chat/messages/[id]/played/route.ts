import { NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { canAccessChatChannel } from '@/lib/chat'

/** Marks a voice message as played by me (shown to the sender as "Played"). */
export async function POST(_: Request, { params }: { params: { id: string } }) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const db = serviceRole()
  const { data: message } = await db.from('chat_messages').select('channel_id, sender_id, message_type').eq('id', params.id).maybeSingle()
  if (!message || message.message_type !== 'voice' || !await canAccessChatChannel(auth.user.id, message.channel_id)) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }
  if (message.sender_id === auth.user.id) return NextResponse.json({ ok: true })
  const { error } = await db.from('chat_voice_plays')
    .upsert({ message_id: params.id, user_id: auth.user.id }, { onConflict: 'message_id,user_id', ignoreDuplicates: true })
  // Before the voice migration the table doesn't exist — playing still works.
  return NextResponse.json({ ok: !error })
}
