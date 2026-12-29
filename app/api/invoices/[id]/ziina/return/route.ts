import { NextRequest, NextResponse } from 'next/server'
import { serviceRole } from '@/lib/apiAuth'
import { docLink } from '@/lib/docAccess'
import { settleZiinaPayment } from '@/lib/ziina'

export const runtime = 'nodejs'

// Ziina's hosted checkout comes back here. We ask Ziina ourselves whether the
// payment really completed (the URL alone proves nothing), record it, then
// send the client on: to=app → the phone app (meshmedia://, which closes the
// in-app payment sheet), to=portal → web Billing, else the public invoice page.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Invalid invoice' }, { status: 400 })
  const q = req.nextUrl.searchParams
  const to = q.get('to')
  const pi = q.get('pi') ?? ''
  let paid = false
  if (q.get('status') === 'paid' && pi) {
    try {
      const result = await settleZiinaPayment(serviceRole(), params.id, pi)
      paid = result.status === 'completed'
    } catch (e: any) {
      console.error('Ziina return check failed:', e?.message)
    }
  }
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin
  let target: string
  if (to === 'app') target = `meshmedia://client/invoices?${paid ? 'paid' : 'cancelled'}=${params.id}`
  else if (to === 'portal') target = `${baseUrl}/portal/billing?${paid ? 'paid' : 'cancelled'}=${params.id}`
  else {
    const { data: inv } = await serviceRole().from('invoices').select('id, public_token').eq('id', params.id).maybeSingle()
    target = inv ? docLink(baseUrl, 'invoice', inv.id, inv.public_token, paid ? 'paid=1' : 'paid=0') : baseUrl
  }
  return new NextResponse(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mesh Media</title></head>` +
    `<body style="font-family:system-ui;background:#FAF9F5;color:#151312;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
    `<p style="text-align:center">${paid ? 'Thank you — payment received.' : 'No payment was taken.'}<br><br>` +
    `<a href="${target}" style="color:#6E1318;font-weight:600">Continue</a></p></body></html>`,
    { status: 302, headers: { Location: target, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )
}
