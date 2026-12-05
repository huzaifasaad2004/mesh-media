import { NextResponse } from 'next/server'
import { requireUser, serviceRole, type Authed, type Denied } from '@/lib/apiAuth'
import { isStaff } from '@/lib/roles'

export type PortalClient = {
  id: string
  company_name: string
  email: string | null
  contact_person: string | null
  portal_enabled: boolean
  portal_show_ad_results: boolean
}

export type PortalAuthed = Authed & { client: PortalClient }

const deny = (status: number, error: string): Denied => ({ res: NextResponse.json({ error }, { status }) })

/**
 * Caller must be a client-portal user linked to a company (client_contacts),
 * and that company's portal must not be paused. Returns the company — every
 * portal route scopes its service-role reads to `client.id` and nothing else,
 * so one client can never reach another client's data.
 */
export async function requirePortalClient(): Promise<PortalAuthed | Denied> {
  const auth = await requireUser()
  if ('res' in auth) return auth
  if (auth.role !== 'client') return deny(403, 'This is for client portal accounts')

  // client_contacts is the source of truth for which company a portal user
  // belongs to. `*` on clients keeps this working before newer columns exist.
  const { data: links } = await serviceRole()
    .from('client_contacts')
    .select('client_id, client:clients(*)')
    .eq('user_id', auth.user.id)
    .limit(1)
  const row = links?.[0] as { client_id: string; client: Record<string, any> | null } | undefined
  if (!row?.client) return deny(403, 'Your account isn’t linked to a company yet')
  if (row.client.portal_enabled === false) return deny(403, 'Portal access is paused')

  return {
    ...auth,
    client: {
      id: row.client_id,
      company_name: row.client.company_name,
      email: row.client.email ?? null,
      contact_person: row.client.contact_person ?? null,
      portal_enabled: row.client.portal_enabled ?? true,
      portal_show_ad_results: row.client.portal_show_ad_results ?? true,
    },
  }
}

/** Staff caller who can see this client under RLS (members: only assigned
 *  clients). Use before any service-role read scoped to `clientId`. */
export async function requireStaffForClient(clientId: string): Promise<Authed | Denied> {
  const auth = await requireUser()
  if ('res' in auth) return auth
  if (!isStaff(auth.role)) return deny(403, 'Not allowed')
  const { data } = await auth.db.from('clients').select('id').eq('id', clientId).maybeSingle()
  if (!data) return deny(404, 'Client not found')
  return auth
}

/** User ids of every portal login for a company (for notifications). */
export async function portalUserIds(clientId: string): Promise<string[]> {
  const { data } = await serviceRole().from('client_contacts').select('user_id').eq('client_id', clientId)
  return Array.from(new Set((data ?? []).map((r: any) => r.user_id).filter(Boolean)))
}

/** 'YYYY-MM' for now in Dubai, or the validated ?month= value. */
export function monthParam(value: string | null | undefined): string {
  if (value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }).slice(0, 7)
}
