import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireRoles, serviceRole } from '@/lib/apiAuth'
import { tagBatch, tagNow } from '@/lib/contentEngine/footage'

export const maxDuration = 60

// POST {}                     → tag a few untagged images / videos (≤ 3)
// POST { file_id }            → (re)tag one file now
// POST { content_item_id }    → (re)tag one content item now
// The caller must be able to see the file / content item under RLS.
export async function POST(req: NextRequest) {
  const auth = await requireRoles(OPS_WRITE)
  if ('res' in auth) return auth.res
  const body = await req.json().catch(() => ({}))
  const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)

  if (uuid(body.file_id) || uuid(body.content_item_id)) {
    const table = body.file_id ? 'files' : 'content_items'
    const { data } = await auth.db.from(table).select('id').eq('id', body.file_id ?? body.content_item_id).maybeSingle()
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const result = await tagNow(serviceRole(), { file_id: body.file_id ?? null, content_item_id: body.content_item_id ?? null })
    return NextResponse.json({ result })
  }
  const limit = Math.min(Math.max(Number(body.limit) || 3, 1), 5)
  return NextResponse.json(await tagBatch(serviceRole(), { limit, delayMs: 800 }))
}
