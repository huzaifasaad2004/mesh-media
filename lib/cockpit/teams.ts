import type { SupabaseClient } from '@supabase/supabase-js'

const STAFF_ROLES = ['owner', 'admin', 'manager', 'member', 'viewer']

export function validTeamInput(body: any, creating: boolean):
  { name: string | null; color: string | null; memberIds: string[] | null } | { error: string } {
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 60) : ''
  if (creating && !name) return { error: 'Give the team a name' }
  const color = typeof body?.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.color) ? body.color : null
  let memberIds: string[] | null = null
  if (body?.member_ids !== undefined) {
    if (!Array.isArray(body.member_ids) || body.member_ids.length > 200 || body.member_ids.some((x: unknown) => typeof x !== 'string')) {
      return { error: 'Invalid members' }
    }
    memberIds = Array.from(new Set(body.member_ids as string[]))
  }
  return { name: name || null, color, memberIds }
}

/** Make `memberIds` exactly the team's members. Someone already in another
 *  team moves to this one (one team per person). Staff only. */
export async function setTeamMembers(db: SupabaseClient, teamId: string, memberIds: string[]): Promise<{ error?: string }> {
  let valid: string[] = []
  if (memberIds.length) {
    const { data } = await db.from('profiles').select('id').in('id', memberIds).in('role', STAFF_ROLES).is('archived_at', null)
    valid = (data ?? []).map((p: any) => p.id)
  }
  const { error: clearErr } = await db.from('team_members').delete().eq('team_id', teamId)
  if (clearErr) return { error: clearErr.message }
  if (!valid.length) return {}
  const { error: moveErr } = await db.from('team_members').delete().in('user_id', valid)
  if (moveErr) return { error: moveErr.message }
  const { error } = await db.from('team_members').insert(valid.map((user_id) => ({ team_id: teamId, user_id })))
  return error ? { error: error.message } : {}
}
