import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  BROWSER_AUTH_FETCH_TIMEOUT_MS,
  fetchWithBoundedBrowserAuth,
} from './client'

describe('fetchWithBoundedBrowserAuth', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('passes non-auth requests straight through without adding abort wrappers', async () => {
    const okResponse = new Response(JSON.stringify({ ok: true }), { status: 200 })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse)

    const res = await fetchWithBoundedBrowserAuth(
      'https://example.supabase.co/rest/v1/leads?select=id',
      { method: 'GET' },
    )

    expect(res).toBe(okResponse)
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.supabase.co/rest/v1/leads?select=id',
      { method: 'GET' },
    )
  })

  it('normalizes non-JSON 5xx gateway error pages on /auth/v1/ into structured JSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html><body>504 Gateway Time-out</body></html>', {
        status: 504,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    )

    const res = await fetchWithBoundedBrowserAuth(
      'https://example.supabase.co/auth/v1/token?grant_type=password',
      { method: 'POST' },
    )

    expect(res.status).toBe(504)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = await res.json()
    expect(body).toEqual({
      error: 'upstream_timeout',
      error_description:
        'Authentication service timed out (HTTP 504). Please retry in a moment.',
    })
  })

  it('preserves JSON 5xx responses from Supabase Auth unchanged', async () => {
    const authJson = new Response(
      JSON.stringify({ error_code: 'request_timeout', msg: 'context deadline exceeded' }),
      {
        status: 504,
        headers: { 'Content-Type': 'application/json' },
      },
    )
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(authJson)

    const res = await fetchWithBoundedBrowserAuth(
      'https://example.supabase.co/auth/v1/token?grant_type=password',
      { method: 'POST' },
    )

    expect(res).toBe(authJson)
  })

  it('returns a 504 JSON response when /auth/v1/ hangs past BROWSER_AUTH_FETCH_TIMEOUT_MS', async () => {
    vi.useFakeTimers()

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted.', 'AbortError')),
            { once: true },
          )
        }),
    )

    const pending = fetchWithBoundedBrowserAuth(
      'https://example.supabase.co/auth/v1/token?grant_type=password',
      { method: 'POST' },
    )

    await vi.advanceTimersByTimeAsync(BROWSER_AUTH_FETCH_TIMEOUT_MS + 10)
    const res = await pending

    expect(res.status).toBe(504)
    const body = await res.json()
    expect(body.error).toBe('gateway_timeout')
    expect(body.error_description).toContain('HTTP 504')
  })
})
