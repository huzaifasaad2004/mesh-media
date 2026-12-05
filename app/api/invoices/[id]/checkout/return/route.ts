import { NextRequest, NextResponse } from 'next/server'

// Stripe Checkout started from the phone app comes back here, and we hand
// straight back to the app (meshmedia://), which closes the in-app browser
// and refreshes the invoice. Public like the rest of /api/invoices — it
// reads nothing and only ever redirects into the Mesh Media app. Payment
// is confirmed by the Stripe webhook, never by this URL.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) return NextResponse.json({ error: 'Invalid invoice' }, { status: 400 })
  const status = req.nextUrl.searchParams.get('status') === 'paid' ? 'paid' : 'cancelled'
  const target = `meshmedia://client/invoices?${status}=${params.id}`
  return new NextResponse(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mesh Media</title></head>` +
    `<body style="font-family:system-ui;background:#FAF9F5;color:#151312;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
    `<p style="text-align:center">${status === 'paid' ? 'Thank you — taking you back to the app.' : 'No payment was taken.'}<br><br>` +
    `<a href="${target}" style="color:#6E1318;font-weight:600">Back to the Mesh Media app</a></p></body></html>`,
    { status: 302, headers: { Location: target, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )
}
