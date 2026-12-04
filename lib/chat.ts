import type { SupabaseClient } from '@supabase/supabase-js'
import { serviceRole } from '@/lib/apiAuth'

export const CHAT_BUCKET = 'chat-attachments'
export const CHAT_STAFF_ROLES = ['owner', 'admin', 'manager', 'member', 'viewer']
export const SENDER_SELECT = 'sender:profiles!chat_messages_sender_id_fkey(id, full_name, email, avatar_url, role)'

/** What chat accepts. Audio: m4a/AAC from phones, Safari and Chrome; WAV from
 *  Firefox/older browsers (iPhones can't play WebM, so the website never
 *  records WebM any more — old WebM notes still play in browsers). */
export const CHAT_ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf',
  'audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/aac', 'audio/x-m4a',
  'video/webm',
])
export const CHAT_MAX_BYTES = 20 * 1024 * 1024
export const VOICE_MAX_BYTES = 12 * 1024 * 1024
export const VOICE_MAX_SECONDS = 15 * 60
export const VOICE_PUSH_TEXT = '🎤 Voice message'

export async function canAccessChatChannel(userId: string, channelId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) return false
  const db = serviceRole()
  const { data: channel } = await db.from('chat_channels').select('id, is_private').eq('id', channelId).maybeSingle()
  if (!channel) return false
  if (!channel.is_private) return true
  const { data: member } = await db.from('chat_channel_members').select('user_id').eq('channel_id', channelId).eq('user_id', userId).maybeSingle()
  return !!member
}

/** Signed (1 hour) URLs for chat files, in one storage call. A file is only
 *  signed if it lives in the message's own conversation folder, so a message
 *  can never be used to read another conversation's files. */
export async function attachSignedUrls<T extends Record<string, any>>(messages: T[]): Promise<(T & { attachment_url?: string | null })[]> {
  const paths = Array.from(new Set(messages
    .filter((m) => m.attachment_path && !m.deleted_at && String(m.attachment_path).startsWith(`${m.channel_id}/`))
    .map((m) => m.attachment_path as string)))
  if (!paths.length) return messages
  const { data } = await serviceRole().storage.from(CHAT_BUCKET).createSignedUrls(paths, 3600)
  const byPath = new Map((data ?? []).filter((d: any) => d.signedUrl && d.path).map((d: any) => [d.path as string, d.signedUrl as string]))
  return messages.map((m) => m.attachment_path ? { ...m, attachment_url: byPath.get(m.attachment_path) ?? null } : m)
}

/** Everyone who should receive a message in this conversation, minus the sender:
 *  all active staff for an open channel, otherwise the members. */
export async function chatRecipients(db: SupabaseClient, channelId: string, senderId: string) {
  const { data: channel } = await db.from('chat_channels').select('name, kind, is_private').eq('id', channelId).single()
  if (channel?.kind === 'channel' && !channel.is_private) {
    const { data } = await db.from('profiles').select('id').in('role', CHAT_STAFF_ROLES).is('archived_at', null).neq('id', senderId)
    return { channel, ids: (data ?? []).map((p: any) => p.id as string) }
  }
  const { data: members } = await db.from('chat_channel_members').select('user_id').eq('channel_id', channelId).neq('user_id', senderId)
  const memberIds = (members ?? []).map((m: any) => m.user_id as string)
  if (!memberIds.length) return { channel, ids: [] as string[] }
  // Members whose account was archived or turned into a client/contractor
  // never receive anything from team chat.
  const { data: active } = await db.from('profiles').select('id').in('id', memberIds).in('role', CHAT_STAFF_ROLES).is('archived_at', null)
  return { channel, ids: (active ?? []).map((p: any) => p.id as string) }
}

/** The quoted message must be in the same conversation (else it is dropped). */
export async function validReplyId(db: SupabaseClient, channelId: string, replyId: unknown) {
  if (typeof replyId !== 'string' || !/^[0-9a-f-]{36}$/i.test(replyId)) return null
  const { data } = await db.from('chat_messages').select('id').eq('id', replyId).eq('channel_id', channelId).maybeSingle()
  return data?.id ?? null
}

export const cleanClientId = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : null

/** 0–100 bar heights, at most 64 of them. */
export function cleanWaveform(value: unknown) {
  if (!Array.isArray(value) || !value.length) return null
  const bars = value.slice(0, 64).map((v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0))))
  return bars.some((v) => v > 0) ? bars : null
}

const MISSING_COLUMN = /voice_waveform|client_id/
const RETURN_SELECT = `*, ${SENDER_SELECT}, reactions:chat_reactions(emoji, user_id)`

/**
 * Saves a message. With a client_id, a retried send returns the message that
 * was already saved instead of posting it twice. Works before the voice
 * migration is applied (the new columns are then simply left out).
 */
export async function insertChatMessage(db: SupabaseClient, row: Record<string, any>) {
  const attempt = (values: Record<string, any>) => db.from('chat_messages').insert(values).select(RETURN_SELECT).single()
  let result = await attempt(row)
  if (result.error && MISSING_COLUMN.test(result.error.message ?? '')) {
    result = await attempt(Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'voice_waveform' && key !== 'client_id')))
  }
  if (result.error?.code === '23505' && row.client_id) {
    const existing = await db.from('chat_messages').select(RETURN_SELECT)
      .eq('sender_id', row.sender_id).eq('client_id', row.client_id).maybeSingle()
    if (existing.data) return { data: existing.data, error: null, duplicate: true }
  }
  return { data: result.data, error: result.error, duplicate: false }
}

/** Receipts for everyone else + bump the conversation + mark it read for me. */
export async function afterMessageSaved(db: SupabaseClient, channelId: string, messageId: string, senderId: string, recipientIds: string[]) {
  const now = new Date().toISOString()
  await Promise.all([
    recipientIds.length ? db.from('chat_message_receipts').insert(recipientIds.map((userId) => ({ message_id: messageId, user_id: userId }))) : Promise.resolve(),
    db.from('chat_channels').update({ updated_at: now }).eq('id', channelId),
    db.from('chat_channel_members').upsert({ channel_id: channelId, user_id: senderId, last_read_at: now }, { onConflict: 'channel_id,user_id' }),
  ])
}

export function attachmentKind(type: string) {
  return type.startsWith('audio/') ? 'voice' : type.startsWith('image/') ? 'image' : 'file'
}

export const safeFileName = (name: string) => (name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120)
