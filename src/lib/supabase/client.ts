import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'

export const BROWSER_AUTH_FETCH_TIMEOUT_MS = 15_000

/**
 * Bounds browser-side Supabase Auth requests (/auth/v1/) so an upstream database
 * stall or Cloudflare 504/522/524 gateway error resolves quickly with valid JSON
 * instead of hanging for ~100s or failing JSON parsing on an HTML error page.
 */
export async function fetchWithBoundedBrowserAuth(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url

  if (!url.includes('/auth/v1/')) {
    return fetch(input, init)
  }

  const controller = new AbortController()
  let timedOut = false

  const externalSignal = init?.signal
  const onExternalAbort = () => controller.abort(externalSignal?.reason)
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason)
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, BROWSER_AUTH_FETCH_TIMEOUT_MS)

  try {
    const res = await fetch(input, { ...init, signal: controller.signal })
    if (res.status >= 500) {
      const contentType = res.headers.get('content-type') ?? ''
      if (!contentType.toLowerCase().includes('application/json')) {
        return new Response(
          JSON.stringify({
            error: 'upstream_timeout',
            error_description: `Authentication service timed out (HTTP ${res.status}). Please retry in a moment.`,
          }),
          {
            status: res.status,
            headers: { 'Content-Type': 'application/json' },
          },
        )
      }
    }
    return res
  } catch (err) {
    if (timedOut) {
      return new Response(
        JSON.stringify({
          error: 'gateway_timeout',
          error_description:
            'Authentication service timed out (HTTP 504). Please retry in a moment.',
        }),
        {
          status: 504,
          headers: { 'Content-Type': 'application/json' },
        },
      )
    }
    throw err
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

// Singleton instance — one client shared across the whole browser session.
// Creating multiple clients causes auth-lock contention ("Lock was released
// because another request stole it") and intermittent fetch failures.
let browserClient: SupabaseClient | undefined

export function createClient() {
  if (browserClient) return browserClient

  browserClient = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        fetch: fetchWithBoundedBrowserAuth,
      },
    },
  )

  return browserClient
}
