import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { bearerToken } from '@/lib/supabase/bearer'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options as Parameters<typeof supabaseResponse.cookies.set>[2])
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  const isAuthPage = request.nextUrl.pathname.startsWith('/login')
  const isSetPassword = request.nextUrl.pathname === '/set-password'
  const isPublicPath = request.nextUrl.pathname === '/'
    // Required by the App Store / Play Store listing for the phone app.
    || request.nextUrl.pathname === '/privacy'
    || request.nextUrl.pathname.startsWith('/auth/')
    || request.nextUrl.pathname.startsWith('/campaign-report/')
    || request.nextUrl.pathname.startsWith('/api/campaign-reporting/public/')
    // Celine's action API authenticates its own requests via CELINE_API_TOKEN
    // bearer token (see lib/celine/auth.ts) — it has no browser session to check.
    || request.nextUrl.pathname.startsWith('/api/celine/')
    // Clients open these print pages from an emailed link with no session at
    // all. The underlying API routes already gate writes with their own
    // requireRoles()/requireFinanceRead() checks (401/403 JSON) — the
    // middleware only needs to stop redirecting reads to an HTML /login page.
    || request.nextUrl.pathname.startsWith('/invoice/')
    || request.nextUrl.pathname.startsWith('/quotation/')
    || request.nextUrl.pathname.startsWith('/api/invoices')
    || request.nextUrl.pathname.startsWith('/api/quotations')
    // Document recipients with no account sign via a personal ?token= link
    // (see app/api/documents/[id]/public/route.ts, which verifies the token
    // itself); the page and its field-fill API self-enforce the token check.
    || request.nextUrl.pathname.startsWith('/documents/')
    || request.nextUrl.pathname.startsWith('/api/documents/')
    // Contractors (project-based freelancers, most without accounts) get the
    // same personal ?token= link pattern, plus a public receipt print page —
    // both self-enforce the token check server-side.
    || request.nextUrl.pathname.startsWith('/contractors/')
    || request.nextUrl.pathname.startsWith('/api/contractors/')
    || request.nextUrl.pathname.startsWith('/receipt/')
    || request.nextUrl.pathname.startsWith('/api/receipt/')
    // Stripe's servers call this with no browser session — verified by
    // webhook signature instead (see app/api/webhooks/stripe/route.ts).
    || request.nextUrl.pathname.startsWith('/api/webhooks/')
    // Vercel Cron calls these with no browser session — verified by
    // CRON_SECRET bearer token instead (see lib/cron.ts).
    || request.nextUrl.pathname.startsWith('/api/cron/')
    // Portal sign-in link requests come from the login page, before any session exists.
    || request.nextUrl.pathname === '/api/auth/portal-link'
    // Client referral links (m3m.ae/r/<code>) and their form — public by
    // design; the API validates, rate-limits and never reveals client data.
    || request.nextUrl.pathname.startsWith('/r/')
    || request.nextUrl.pathname.startsWith('/api/referrals/public/')
    // Office TV: no staff login on the screen — its secret key (stored only as
    // a hash, revocable) is checked by /api/tv itself on every refresh.
    || request.nextUrl.pathname === '/tv'
    || request.nextUrl.pathname === '/api/tv'
    // Bank texts from the owner's iPhone Shortcuts automation: its personal
    // key (stored only as a hash, replaceable) is checked by the route itself.
    || request.nextUrl.pathname === '/api/bank-sms/ingest'
    // Private-file gatekeeper: checks a signer/contractor ?token= or the
    // caller's own session itself (see app/api/storage/[bucket]/[...path]).
    || request.nextUrl.pathname.startsWith('/api/storage/')
    // Booking: types/slots/booking work signed-in (app, portal) and for the
    // public /book page; each route decides what the caller may see.
    || request.nextUrl.pathname.startsWith('/api/booking')
    || request.nextUrl.pathname === '/book'
    // Branded pay page from emailed links (?token= checked by the page).
    || request.nextUrl.pathname.startsWith('/pay/')

  // The mobile app has no cookies — it sends its Supabase session token as
  // `Authorization: Bearer` instead (see lib/supabase/server.ts). Verify it
  // here rather than just waving the request through: a few routes rely on
  // this middleware as their only sign-in check. API clients get a 401 they
  // can act on, never an HTML redirect to /login.
  const apiToken = request.nextUrl.pathname.startsWith('/api/')
    ? bearerToken(request.headers.get('authorization'))
    : null
  if (!user && apiToken && !isPublicPath) {
    const { data } = await supabase.auth.getUser(apiToken)
    if (!data.user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    return NextResponse.next({ request })
  }

  if (!user && !isPublicPath && request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  if (!user && !isAuthPage && !isPublicPath && !isSetPassword) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  if (user && isAuthPage) {
    try {
      const { data: profile } = await supabase.from('profiles').select('archived_at').eq('id', user.id).single()
      if (profile?.archived_at) {
        await supabase.auth.signOut()
        return supabaseResponse
      }
    } catch { /* migration not applied yet — preserve the existing login flow */ }
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    return NextResponse.redirect(url)
  }

  // Invited teammates must choose a password before touching anything else.
  // This depends on a migration (profiles.password_set) — never let a
  // missing column/table or any other hiccup here take down the whole app;
  // worst case we just skip the redirect for this request.
  if (user && !isSetPassword && !isPublicPath && !request.nextUrl.pathname.startsWith('/api')) {
    try {
      const { data: profile } = await supabase.from('profiles').select('password_set, archived_at').eq('id', user.id).single()
      if (profile?.archived_at) {
        await supabase.auth.signOut()
        const url = request.nextUrl.clone()
        url.pathname = '/login'
        url.searchParams.set('error', 'access_removed')
        return NextResponse.redirect(url)
      }
      if (profile && profile.password_set === false) {
        const url = request.nextUrl.clone()
        url.pathname = '/set-password'
        return NextResponse.redirect(url)
      }
    } catch { /* schema not migrated yet or transient error — fail open */ }
  }

  return supabaseResponse
}

export const config = {
  // The browser must fetch the push service worker before a user session exists, and the
  // pdf.js worker before one may ever exist (signers opening an emailed link) — gating it
  // behind /login left every token signer looking at a blank document.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|push-sw\\.js|pdf\\.worker\\.min\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp|woff|woff2|ttf|otf)$).*)'],
}
