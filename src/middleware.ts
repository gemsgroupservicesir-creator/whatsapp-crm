import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

const AUTH_FETCH_TIMEOUT_MS = 3000
const AUTH_MIDDLEWARE_TIMEOUT_MS = 4000

const BYPASS_AUTH_PATHS = [
  '/api/whatsapp/webhook',
  '/api/whatsapp/bridge/webhook',
  '/api/leads/meta',
  '/api/automations/cron',
  '/api/flows/cron',
]

function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some(
      (cookie) =>
        cookie.name.startsWith('sb-') &&
        cookie.name.includes('-auth-token') &&
        cookie.value.length > 0
    )
}

function fetchWithAuthTimeout(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS)
  if (init?.signal) {
    if (init.signal.aborted) {
      clearTimeout(timer)
      controller.abort()
    } else {
      init.signal.addEventListener('abort', () => controller.abort(), {
        once: true,
      })
    }
  }
  return fetch(input, {
    ...init,
    signal: controller.signal,
  }).finally(() => clearTimeout(timer))
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname

  // Background webhooks and cron endpoints authenticate via HMAC/bridge-key/cron-secret
  // and carry no Supabase user cookie — skip auth refresh to avoid unnecessary latency.
  if (BYPASS_AUTH_PATHS.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        fetch: fetchWithAuthTimeout,
      },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  let user: { id: string } | null = null
  let authTimedOut = false
  let timeoutId: ReturnType<typeof setTimeout> | undefined

  try {
    const outcome = await Promise.race([
      supabase.auth
        .getUser()
        .then((result) => ({ timedOut: false as const, result })),
      new Promise<{ timedOut: true }>((resolve) => {
        timeoutId = setTimeout(
          () => resolve({ timedOut: true }),
          AUTH_MIDDLEWARE_TIMEOUT_MS
        )
      }),
    ])

    if (outcome.timedOut) {
      authTimedOut = true
    } else {
      user = outcome.result?.data?.user ?? null
      const status = (outcome.result as { error?: { status?: number } | null })?.error?.status
      if (!user && typeof status === 'number' && status >= 500) {
        authTimedOut = true
      }
    }
  } catch {
    authTimedOut = true
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  // If Supabase Auth upstream is temporarily degraded/timing out and the
  // browser already holds an auth session cookie, pass the request through
  // instead of hitting Vercel's 25s Edge timeout or kicking users to /login;
  // server/RLS/API handlers enforce strict verification independently.
  if (authTimedOut && hasSupabaseAuthCookie(request)) {
    return supabaseResponse
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (user && (
    pathname === '/login' ||
    pathname === '/signup' ||
    pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (pathname === '/login' ||
        pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = '/dashboard'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated
  // Every top-level route under src/app/(dashboard)/ belongs here —
  // middleware.test.ts reads that directory and fails on a missing one.
  const protectedPaths = ['/dashboard', '/inbox', '/contacts', '/leads', '/counselling', '/reports', '/pipelines', '/broadcasts', '/automations', '/flows', '/agents', '/notifications', '/settings']
  if (!user && protectedPaths.some(path => pathname.startsWith(path))) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks)
  if (!user && pathname.startsWith('/api/whatsapp/') &&
      !pathname.includes('/webhook')) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
