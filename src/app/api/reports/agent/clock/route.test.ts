import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  savedRows: [] as Record<string, unknown>[],
  updatedRows: [] as Record<string, unknown>[],
  insertedNotifs: [] as Record<string, unknown>[],
  existingReport: null as Record<string, unknown> | null,
}));

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: h.getCurrentAccount,
  toErrorResponse: (err: unknown) =>
    new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}));

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'profiles') {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          in: () =>
            Promise.resolve({
              data: [{ user_id: 'owner-1' }],
              error: null,
            }),
          maybeSingle: () =>
            Promise.resolve({
              data: {
                full_name: 'Aarti',
                email: 'aarti@gems.edu',
                account_role: 'agent',
              },
              error: null,
            }),
        };
        return chain;
      }

      if (table === 'custom_fields') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: () =>
                  Promise.resolve({
                    data: h.existingReport
                      ? { id: 'cf-1', field_options: h.existingReport }
                      : null,
                    error: null,
                  }),
              }),
            }),
          }),
          insert: (row: Record<string, unknown>) => {
            h.savedRows.push(row);
            h.existingReport = row.field_options as Record<string, unknown>;
            return Promise.resolve({ error: null });
          },
          update: (patch: Record<string, unknown>) => ({
            eq: () => {
              h.updatedRows.push(patch);
              h.existingReport = patch.field_options as Record<string, unknown>;
              return Promise.resolve({ error: null });
            },
          }),
        };
      }

      if (table === 'notifications') {
        return {
          insert: (rows: Record<string, unknown>[]) => {
            h.insertedNotifs.push(...rows);
            return Promise.resolve({ error: null });
          },
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { POST } from './route';

beforeEach(() => {
  vi.clearAllMocks();
  h.savedRows = [];
  h.updatedRows = [];
  h.insertedNotifs = [];
  h.existingReport = null;

  // Caller is a regular agent (NOT admin), and ctx.supabase throws if used directly!
  h.getCurrentAccount.mockResolvedValue({
    userId: 'agent-1',
    accountId: 'acct-1',
    role: 'agent',
    account: { id: 'acct-1', name: 'Gems' },
    supabase: {
      from: () => {
        throw new Error('RLS policy violation on ctx.supabase');
      },
    },
  });
});

describe('POST /api/reports/agent/clock for agent users', () => {
  it('allows an agent to clock in using service-role persistence without hitting custom_fields RLS', async () => {
    const req = new NextRequest('http://localhost/api/reports/agent/clock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'clock_in',
        location: 'office',
        date: '2026-12-12',
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.report.session_status).toBe('clocked_in');
    expect(data.report.clock_in_at).toBeTruthy();
    expect(data.report.clock_out_at).toBeNull();
    expect(h.savedRows).toHaveLength(1);
    expect(h.insertedNotifs).toHaveLength(1);
  });

  it('allows an agent to clock out and resets clock_out_at if clocking in again later', async () => {
    // First clock in
    await POST(
      new NextRequest('http://localhost/api/reports/agent/clock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clock_in', location: 'remote', date: '2026-12-12' }),
      })
    );

    // Clock out
    const outRes = await POST(
      new NextRequest('http://localhost/api/reports/agent/clock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clock_out', date: '2026-12-12' }),
      })
    );
    expect(outRes.status).toBe(200);
    const outData = await outRes.json();
    expect(outData.report.session_status).toBe('clocked_out');
    expect(outData.report.clock_out_at).toBeTruthy();

    // Second clock in on same day clears stale clock_out_at
    const secondInRes = await POST(
      new NextRequest('http://localhost/api/reports/agent/clock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clock_in', location: 'field', date: '2026-12-12' }),
      })
    );
    const secondInData = await secondInRes.json();
    expect(secondInData.report.session_status).toBe('clocked_in');
    expect(secondInData.report.clock_out_at).toBeNull();
    expect(secondInData.report.work_location).toBe('field');
  });
});
