import { NextRequest, NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { isProtectedBucket, type ProtectedBucket } from '@/lib/ownStorage'
import { tokenMatches } from '@/lib/docAccess'

/**
 * Gatekeeper for the PRIVATE storage buckets (receipts, signable-documents,
 * client-reports, project-files). Stored links point here instead of at a
 * public bucket URL. Access:
 *  - a personal ?token= (document signer, or contractor) for its own files, or
 *  - a signed-in user (cookie or the app's Bearer token) whose own database
 *    access (RLS) can see the record the file belongs to.
 * On success it redirects to a 5-minute signed storage link.
 */
export const dynamic = 'force-dynamic'

const deny = (req: NextRequest, status: number, error: string) => {
  if (status === 401 && (req.headers.get('accept') ?? '').includes('text/html')) {
    const url = req.nextUrl.clone()
    url.pathname = '/login'
    url.search = `?next=${encodeURIComponent(req.nextUrl.pathname)}`
    return NextResponse.redirect(url)
  }
  return NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

const like = (path: string) => `%/${path.replace(/[%_\\]/g, (c) => `\\${c}`)}`

/** Signer / contractor link codes. */
async function tokenAllows(bucket: ProtectedBucket, path: string, token: string) {
  const db = serviceRole()
  if (bucket === 'signable-documents') {
    const { data: docs } = await db.from('signable_documents').select('id, status')
      .or(`storage_path.eq.${JSON.stringify(path)},file_url.like.${JSON.stringify(like(path))},merged_file_url.like.${JSON.stringify(like(path))},completion_certificate_url.like.${JSON.stringify(like(path))}`)
      .limit(5)
    const live = (docs ?? []).filter((d) => d.status !== 'cancelled').map((d) => d.id)
    if (!live.length) return false
    const { data: r } = await db.from('document_recipients').select('id').eq('sign_token', token).in('document_id', live).limit(1)
    return !!r?.length
  }
  if (bucket === 'project-files') {
    const { data: f } = await db.from('files').select('contractor_id').eq('storage_path', path).not('contractor_id', 'is', null).limit(1).maybeSingle()
    if (!f?.contractor_id) return false
    const { data: c } = await db.from('contractors').select('access_token').eq('id', f.contractor_id).maybeSingle()
    return tokenMatches(token, c?.access_token)
  }
  return false
}

/** Signed-in user: can they see the record that owns this file? (RLS decides.) */
async function sessionAllows(bucket: ProtectedBucket, path: string) {
  const auth = await requireUser()
  if ('res' in auth) return { status: 401 as const }
  const ok = async () => {
    switch (bucket) {
      case 'receipts': {
        if (path.startsWith(`${auth.user.id}/`)) return true // your own upload
        const { data } = await auth.db.from('expenses').select('id').like('receipt_url', like(path)).limit(1)
        return !!data?.length
      }
      case 'client-reports': {
        const { data } = await auth.db.from('client_reports').select('id').like('pdf_url', like(path)).limit(1)
        return !!data?.length
      }
      case 'signable-documents': {
        const { data } = await auth.db.from('signable_documents').select('id')
          .or(`storage_path.eq.${JSON.stringify(path)},file_url.like.${JSON.stringify(like(path))},merged_file_url.like.${JSON.stringify(like(path))},completion_certificate_url.like.${JSON.stringify(like(path))}`)
          .limit(1)
        return !!data?.length
      }
      case 'project-files': {
        const { data } = await auth.db.from('files').select('id').eq('storage_path', path).limit(1)
        return !!data?.length
      }
    }
  }
  return (await ok()) ? { status: 200 as const } : { status: 404 as const }
}

export async function GET(req: NextRequest, { params }: { params: { bucket: string; path: string[] } }) {
  const { bucket } = params
  const path = (params.path ?? []).map((s) => decodeURIComponent(s)).join('/')
  if (!isProtectedBucket(bucket) || !path || path.split('/').some((s) => !s || s === '.' || s === '..')) return deny(req, 404, 'Not found')

  const token = req.nextUrl.searchParams.get('token')
  let allowed = !!token && await tokenAllows(bucket, path, token)
  if (!allowed) {
    const r = await sessionAllows(bucket, path)
    if (r.status === 401) return deny(req, 401, 'Sign in to open this file')
    if (r.status === 404) return deny(req, 404, 'Not found')
    allowed = true
  }

  const download = req.nextUrl.searchParams.get('download')
  const { data, error } = await serviceRole().storage.from(bucket).createSignedUrl(path, 300, download ? { download: download === '1' ? true : download } : undefined)
  if (error || !data?.signedUrl) return deny(req, 404, 'File not found')
  if (req.nextUrl.searchParams.get('json') === '1') return NextResponse.json({ url: data.signedUrl }, { headers: { 'Cache-Control': 'no-store' } })
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: { 'Cache-Control': 'private, no-store' } })
}
