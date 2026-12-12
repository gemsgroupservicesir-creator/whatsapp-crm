import { beforeEach, describe, expect, it, vi } from 'vitest';

let callerRole: 'owner' | 'admin' | 'agent' | 'viewer' = 'agent';
let callerUserId = 'agent-mamata';
const ACCOUNT_ID = 'acct-gems';

const recordedFilters: Array<{ table: string; op: string; col: string; val: unknown }> = [];
let mockConversations: Array<Record<string, unknown>> = [];
let mockSingleConversation: Record<string, unknown> | null = null;

vi.mock('@/lib/auth/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/account')>();
  return {
    ...actual,
    requireRole: vi.fn(async () => ({
      accountId: ACCOUNT_ID,
      userId: callerUserId,
      role: callerRole,
    })),
  };
});

vi.mock('@/lib/whatsapp/agent-qr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/whatsapp/agent-qr')>();
  return {
    ...actual,
    listAccountAgentQrSessions: vi.fn(async () => [
      {
        userId: 'agent-mamata',
        accountId: ACCOUNT_ID,
        sessionId: 'sess-mamata',
        status: 'connected',
        phoneNumber: '+919800000001',
        pushName: 'Mamata',
        jid: null,
        preferredChannel: 'agent_qr',
        lastQrAt: null,
        connectedAt: null,
        lastError: null,
        updatedAt: '2026-12-12T10:00:00Z',
      },
      {
        userId: 'owner-gems',
        accountId: ACCOUNT_ID,
        sessionId: 'sess-gems',
        status: 'connected',
        phoneNumber: '+919606098141',
        pushName: 'Gems Education',
        jid: null,
        preferredChannel: 'agent_qr',
        lastQrAt: null,
        connectedAt: null,
        lastError: null,
        updatedAt: '2026-12-12T10:00:00Z',
      },
    ]),
  };
});

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {
        select: vi.fn(() => b),
        eq: vi.fn((col: string, val: unknown) => {
          recordedFilters.push({ table, op: 'eq', col, val });
          return b;
        }),
        is: vi.fn((col: string, val: unknown) => {
          recordedFilters.push({ table, op: 'is', col, val });
          return b;
        }),
        order: vi.fn(() => b),
        limit: vi.fn(() => b),
        maybeSingle: vi.fn(async () => ({
          data: mockSingleConversation,
          error: null,
        })),
        then: (resolve: (v: unknown) => unknown) => {
          if (table === 'profiles') {
            return resolve({
              data: [
                {
                  user_id: 'owner-gems',
                  full_name: 'Gems Education',
                  email: 'gems@example.com',
                  account_role: 'owner',
                },
                {
                  user_id: 'agent-mamata',
                  full_name: 'Mamata Yadav',
                  email: 'mamata@example.com',
                  account_role: 'agent',
                },
                {
                  user_id: 'agent-priyanshu',
                  full_name: 'Priyanshu Neupane',
                  email: 'priyanshu@example.com',
                  account_role: 'agent',
                },
              ],
              error: null,
            });
          }
          if (table === 'conversations') {
            return resolve({ data: mockConversations, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return b;
    },
  }),
}));

import { GET } from './route';

describe('GET /api/inbox/conversations privacy & admin overview', () => {
  beforeEach(() => {
    recordedFilters.length = 0;
    mockSingleConversation = null;
    mockConversations = [];
    callerRole = 'agent';
    callerUserId = 'agent-mamata';
  });

  it('strictly filters conversations by assigned_agent_id = userId for regular agents', async () => {
    mockConversations = [
      {
        id: 'conv-mamata-1',
        user_id: 'owner-gems',
        account_id: ACCOUNT_ID,
        contact_id: 'c-1',
        assigned_agent_id: 'agent-mamata',
        status: 'open',
        unread_count: 1,
        last_message_text: 'Hi Mamata',
        last_message_at: '2026-12-12T10:00:00Z',
        created_at: '2026-12-12T10:00:00Z',
        updated_at: '2026-12-12T10:00:00Z',
        contact: { id: 'c-1', name: 'Seema', phone: '+919611271169', contact_tags: [] },
      },
    ];

    const res = await GET(new Request('http://localhost/api/inbox/conversations?agentId=owner-gems'));
    const json = await res.json();

    expect(res.status).toBe(200);
    // Ignores ?agentId filter for regular agents and enforces assigned_agent_id = callerUserId
    expect(recordedFilters).toContainEqual({
      table: 'conversations',
      op: 'eq',
      col: 'assigned_agent_id',
      val: 'agent-mamata',
    });
    expect(recordedFilters).not.toContainEqual({
      table: 'conversations',
      op: 'eq',
      col: 'assigned_agent_id',
      val: 'owner-gems',
    });
    expect(json.agents).toHaveLength(1);
    expect(json.agents[0].userId).toBe('agent-mamata');
  });

  it('enforces assigned_agent_id ownership on single-conversation ?id= hydration for agents', async () => {
    mockSingleConversation = null;

    const res = await GET(
      new Request('http://localhost/api/inbox/conversations?id=conv-priyanshu'),
    );

    expect(res.status).toBe(404);
    expect(recordedFilters).toContainEqual({
      table: 'conversations',
      op: 'eq',
      col: 'assigned_agent_id',
      val: 'agent-mamata',
    });
  });

  it('allows Gems Education (owner) to see all workspace agents and attached agent WA numbers', async () => {
    callerRole = 'owner';
    callerUserId = 'owner-gems';
    mockConversations = [
      {
        id: 'conv-mamata-1',
        user_id: 'owner-gems',
        account_id: ACCOUNT_ID,
        contact_id: 'c-1',
        assigned_agent_id: 'agent-mamata',
        status: 'open',
        unread_count: 1,
        last_message_text: 'Hi',
        last_message_at: '2026-12-12T10:00:00Z',
        created_at: '2026-12-12T10:00:00Z',
        updated_at: '2026-12-12T10:00:00Z',
        contact: { id: 'c-1', name: 'Seema', phone: '+919611271169', contact_tags: [] },
      },
      {
        id: 'conv-priyanshu-1',
        user_id: 'owner-gems',
        account_id: ACCOUNT_ID,
        contact_id: 'c-2',
        assigned_agent_id: 'agent-priyanshu',
        status: 'open',
        unread_count: 0,
        last_message_text: 'Details please',
        last_message_at: '2026-12-12T09:00:00Z',
        created_at: '2026-12-12T09:00:00Z',
        updated_at: '2026-12-12T09:00:00Z',
        contact: { id: 'c-2', name: 'Gautam', phone: '+9779817835226', contact_tags: [] },
      },
    ];

    const res = await GET(new Request('http://localhost/api/inbox/conversations'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.conversations).toHaveLength(2);
    expect(json.conversations[0].assigned_agent).toMatchObject({
      userId: 'agent-mamata',
      fullName: 'Mamata Yadav',
      whatsappPhone: '+919800000001',
    });
    expect(json.conversations[1].assigned_agent).toMatchObject({
      userId: 'agent-priyanshu',
      fullName: 'Priyanshu Neupane',
    });
    expect(json.agents).toHaveLength(3);
  });
});
