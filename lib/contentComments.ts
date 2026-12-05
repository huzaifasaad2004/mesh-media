import type { SupabaseClient } from '@supabase/supabase-js'
import { isStaff, type Role } from '@/lib/roles'

export const CLIENT_STAGES = ['pending_client', 'client_approved', 'client_declined']

export type ContentComment = {
  id: string
  content_item_id: string
  parent_id: string | null
  author_id: string | null
  author_name: string
  author_kind: 'client' | 'staff'
  body: string
  media_index: number
  x_pct: number | null
  y_pct: number | null
  video_seconds: number | null
  resolved_at: string | null
  created_at: string
}

export type CommentAccess =
  | { ok: true; kind: 'client' | 'staff'; item: any }
  | { ok: false; status: number; error: string }

/**
 * May this user read/write comments on this content item?
 *  • client: a portal login for the item's company, the company's portal
 *    isn't paused, and the item has reached the client (never internal
 *    review stages);
 *  • staff: can see the item under RLS (members: assigned clients only).
 * `admin` is a service-role client, `rls` the caller's own client.
 */
export async function contentCommentAccess(admin: SupabaseClient, rls: SupabaseClient, userId: string, role: Role, itemId: string): Promise<CommentAccess> {
  const { data: item } = await admin.from('content_items')
    .select('id, title, status, client_id, created_by, manager_id, assigned_manager_id, client:clients(*)')
    .eq('id', itemId).maybeSingle()
  if (!item) return { ok: false, status: 404, error: 'Not found' }

  if (role === 'client') {
    const { data: link } = await admin.from('client_contacts').select('client_id').eq('user_id', userId).eq('client_id', item.client_id).maybeSingle()
    if (!link) return { ok: false, status: 403, error: 'Not allowed' }
    if ((item as any).client?.portal_enabled === false) return { ok: false, status: 403, error: 'Portal access is paused' }
    if (!CLIENT_STAGES.includes(item.status)) return { ok: false, status: 404, error: 'Not found' }
    return { ok: true, kind: 'client', item }
  }
  if (isStaff(role)) {
    const { data: visible } = await rls.from('content_items').select('id').eq('id', itemId).maybeSingle()
    if (!visible) return { ok: false, status: 404, error: 'Not found' }
    return { ok: true, kind: 'staff', item }
  }
  return { ok: false, status: 403, error: 'Not allowed' }
}

/** "0:07" / "1:02:03" for a video timestamp. */
export function formatTimestamp(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}
