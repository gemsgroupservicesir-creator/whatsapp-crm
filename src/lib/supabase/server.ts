import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

function fetchWithBoundedAuth(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.includes('/auth/v1/')) {
    return fetch(input, init)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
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
  return fetch(input, { ...init, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  )
}

export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        fetch: fetchWithBoundedAuth,
      },
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing sessions.
          }
        },
      },
    }
  )
}
