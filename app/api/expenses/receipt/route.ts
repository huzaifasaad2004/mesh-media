import { NextRequest, NextResponse } from 'next/server'
import { protectedFileUrl } from '@/lib/ownStorage'
import { createClient as createAdmin } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { MAX_DIRECT_UPLOAD_BYTES, MAX_DIRECT_UPLOAD_LABEL } from '@/lib/uploadLimits'

const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

// Uploads a base64 receipt image to the 'receipts' storage bucket and returns its (gatekeeper) URL.
export async function POST(req: NextRequest) {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  const { image_base64, mime_type } = await req.json()
  if (!image_base64) return NextResponse.json({ error: 'No image provided' }, { status: 400 })

  const buffer = Buffer.from(image_base64, 'base64')
  if (buffer.byteLength > MAX_DIRECT_UPLOAD_BYTES) {
    return NextResponse.json({ error: `Image is too large (max ${MAX_DIRECT_UPLOAD_LABEL}) — try a lower-resolution photo` }, { status: 400 })
  }

  const mime = mime_type || 'image/jpeg'
  const ext = mime.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'
  const path = `${user.id}/${Date.now()}.${ext}`

  const db = admin()
  const { error } = await db.storage.from('receipts').upload(path, buffer, { contentType: mime, upsert: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  // Private bucket — the stored link goes through the /api/storage gatekeeper.
  return NextResponse.json({ url: protectedFileUrl('receipts', path) })
}
