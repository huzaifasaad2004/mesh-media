import { timingSafeEqual } from 'crypto'
import { requireUser } from '@/lib/apiAuth'

/**
 * Who may open an invoice / quotation (and its print page):
 *  - anyone holding the document's secret link (`?token=<public_token>`), except drafts
 *  - a signed-in user whose own database access (RLS) can see the row —
 *    staff with finance access, or the client it belongs to (never drafts).
 * A bare id is no longer enough (security audit, 2026-12).
 */
export type DocKind = 'invoice' | 'quotation'

export function tokenMatches(given: string | null | undefined, actual: string | null | undefined): boolean {
  if (!given || !actual) return false
  const a = Buffer.from(given), b = Buffer.from(actual)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function canOpenDoc(
  kind: DocKind,
  row: { id: string; status?: string | null; public_token?: string | null },
  token: string | null,
): Promise<{ ok: true; via: 'token' | 'session'; role?: string } | { ok: false; status: number; error: string }> {
  if (token && tokenMatches(token, row.public_token)) {
    if (row.status === 'draft') return { ok: false, status: 404, error: 'This document isn’t available yet.' }
    return { ok: true, via: 'token' }
  }
  const auth = await requireUser()
  if ('res' in auth) return { ok: false, status: 401, error: 'This link has expired. Ask Mesh Media for a fresh link, or sign in.' }
  const { data } = await auth.db.from(kind === 'invoice' ? 'invoices' : 'quotations').select('id').eq('id', row.id).maybeSingle()
  if (!data) return { ok: false, status: 404, error: 'Not found' }
  return { ok: true, via: 'session', role: auth.role }
}

/** Public link for emails / WhatsApp. */
export function docLink(baseUrl: string, kind: DocKind, id: string, token: string | null | undefined, extra = ''): string {
  const qs = [token ? `token=${encodeURIComponent(token)}` : '', extra].filter(Boolean).join('&')
  return `${baseUrl}/${kind}/${id}${qs ? `?${qs}` : ''}`
}
