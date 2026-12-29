import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { isStaff, type Role } from '@/lib/roles'
import type { BookingType } from '@/lib/availability'

export type Caller =
  | { kind: 'staff'; userId: string; role: Role }
  | { kind: 'client'; userId: string; email: string | null; name: string | null }
  | { kind: 'public' }

/** Who is asking — signed-in staff, a signed-in client, or the public /book page. */
export async function bookingCaller(): Promise<Caller> {
  const db = createClient()
  const { data: { user } } = await db.auth.getUser()
  if (!user) return { kind: 'public' }
  const { data: p } = await db.from('profiles').select('role, full_name, email, archived_at').eq('id', user.id).maybeSingle()
  if (p?.archived_at) return { kind: 'public' }
  if (isStaff(p?.role)) return { kind: 'staff', userId: user.id, role: p!.role as Role }
  if (p?.role === 'client') return { kind: 'client', userId: user.id, email: p?.email ?? user.email ?? null, name: p?.full_name ?? null }
  return { kind: 'public' }
}

/** Booking types this caller may see. */
export async function typesFor(db: SupabaseClient, caller: Caller): Promise<BookingType[]> {
  let q = db.from('booking_types').select('*').eq('active', true).order('position')
  if (caller.kind === 'client') q = q.eq('client_bookable', true)
  if (caller.kind === 'public') q = q.eq('public_bookable', true)
  const { data } = await q
  return (data ?? []) as BookingType[]
}

/** What a non-staff caller sees of a type (never who's behind it). */
export const publicType = (t: BookingType) => ({ id: t.id, name: t.name, description: t.description, kind: t.kind, duration_minutes: t.duration_minutes })
