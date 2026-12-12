import { beforeEach, describe, expect, it, vi } from 'vitest';

let callerRole: 'owner' | 'admin' | 'agent' | 'viewer' = 'agent';
let callerUserId = 'agent-1';
const ACCOUNT_ID = 'acct-1';

const recordedFilters: Array<{ table: string; op: string; col: string; val: unknown }> = [];
const recordedLeadUpdates: Array<Record<string, unknown>> = [];
const recordedConvInserts: Array<Record<string, unknown>> = [];

let leadLookupResult: Record<string, unknown> | null = null;
let leadLookupList: Array<Record<string, unknown>> = [];
let convLookupResult: Record<string, unknown> | null = null;
let convLookupList: Array<Record<string, unknown>> = [];
let contactLookupResult: Record<string, unknown> | null = { id: 'contact-1' };
let contactLookupList: Array<Record<string, unknown>> = [];
let ownedConvCheck: Record<string, unknown> | null = null;
let ownedLeadCheck: Record<string, unknown> | null = null;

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

vi.mock('@/lib/api/v1/contacts', () => ({
  findOrCreateContact: vi.fn(async () => ({ id: 'contact-1', created: false })),
}));

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const filters: Array<{ col: string; val: unknown }> = [];
      let didInsert = false;
      const b: Record<string, unknown> = {
        select: vi.fn(() => b),
        eq: vi.fn((col: string, val: unknown) => {
          filters.push({ col, val });
          recordedFilters.push({ table, op: 'eq', col, val });
          return b;
        }),
        in: vi.fn((col: string, val: unknown) => {
          recordedFilters.push({ table, op: 'in', col, val });
          return b;
        }),
        or: vi.fn(() => b),
        order: vi.fn(() => b),
        limit: vi.fn(() => b),
        insert: vi.fn((payload: Record<string, unknown>) => {
          didInsert = true;
          if (table === 'conversations') recordedConvInserts.push(payload);
          return b;
        }),
        update: vi.fn((payload: Record<string, unknown>) => {
          if (table === 'meta_lead_logs') recordedLeadUpdates.push(payload);
          return b;
        }),
        maybeSingle: vi.fn(async () => {
          if (table === 'contacts') return { data: contactLookupResult, error: null };
          if (table === 'meta_lead_logs') {
            if (filters.some((f) => f.col === 'contact_id') && filters.some((f) => f.col === 'assigned_to')) {
              return { data: ownedLeadCheck, error: null };
            }
            return { data: leadLookupResult, error: null };
          }
          if (table === 'conversations') {
            if (filters.some((f) => f.col === 'assigned_agent_id')) {
              return { data: ownedConvCheck, error: null };
            }
            return { data: convLookupResult, error: null };
          }
          return { data: null, error: null };
        }),
        then: (resolve: (v: unknown) => unknown) => {
          if (didInsert) return resolve({ data: null, error: null });
          if (table === 'meta_lead_logs') return resolve({ data: leadLookupList, error: null });
          if (table === 'conversations') return resolve({ data: convLookupList, error: null });
          if (table === 'contacts') return resolve({ data: contactLookupList, error: null });
          return resolve({ data: null, error: null });
        },
      };
      return b;
    },
  }),
}));

import { GET, POST } from './route';

describe('/api/inbox/start-chat strict per-agent isolation', () => {
  beforeEach(() => {
    callerRole = 'agent';
    callerUserId = 'agent-1';
    recordedFilters.length = 0;
    recordedLeadUpdates.length = 0;
    recordedConvInserts.length = 0;
    leadLookupResult = null;
    leadLookupList = [];
    convLookupResult = null;
    convLookupList = [];
    contactLookupResult = { id: 'contact-1' };
    contactLookupList = [];
    ownedConvCheck = null;
    ownedLeadCheck = null;
  });

  it('scopes GET leads, conversations, and contacts to caller userId for agent role', async () => {
    leadLookupList = [
      {
        id: 'lead-own-1',
        full_name: 'Priya Nair',
        phone: '+919876543210',
        email: 'priya@example.com',
        course: 'MBA',
        college: 'Gems',
        status: 'new',
        assigned_to: 'agent-1',
        contact_id: 'contact-own-1',
        conversation_id: null,
        created_at: '2026-12-12T10:00:00Z',
      },
    ];
    convLookupList = [
      {
        id: 'conv-own-1',
        contact_id: 'contact-own-1',
        assigned_agent_id: 'agent-1',
        contact: { phone: '+919876543210' },
      },
    ];

    const res = await GET(new Request('http://localhost/api/inbox/start-chat?q=priya'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.items).toHaveLength(1);
    expect(json.items[0]).toMatchObject({
      id: 'lead-own-1',
      phone: '+919876543210',
      existingConversationId: 'conv-own-1',
    });
    expect(recordedFilters).toContainEqual({
      table: 'meta_lead_logs',
      op: 'eq',
      col: 'assigned_to',
      val: 'agent-1',
    });
    expect(recordedFilters).toContainEqual({
      table: 'conversations',
      op: 'eq',
      col: 'assigned_agent_id',
      val: 'agent-1',
    });
    expect(recordedFilters).toContainEqual({
      table: 'contacts',
      op: 'in',
      col: 'id',
      val: ['contact-own-1'],
    });
  });

  it('rejects POST when an agent tries to open another agent lead', async () => {
    leadLookupResult = {
      id: 'lead-other',
      full_name: 'Other Lead',
      phone: '+919800001111',
      email: null,
      assigned_to: 'agent-2',
      contact_id: 'contact-2',
      conversation_id: 'conv-2',
    };

    const res = await POST(
      new Request('http://localhost/api/inbox/start-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadId: 'lead-other' }),
      }),
    );

    expect(res.status).toBe(403);
    expect(recordedConvInserts).toHaveLength(0);
  });

  it('rejects POST when an agent tries to open an unassigned lead', async () => {
    leadLookupResult = {
      id: 'lead-unassigned',
      full_name: 'Unassigned Lead',
      phone: '+919800002222',
      email: null,
      assigned_to: null,
      contact_id: null,
      conversation_id: null,
    };

    const res = await POST(
      new Request('http://localhost/api/inbox/start-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadId: 'lead-unassigned' }),
      }),
    );

    expect(res.status).toBe(403);
    expect(recordedConvInserts).toHaveLength(0);
  });

  it('rejects POST when an agent targets a contactId not allocated to them', async () => {
    ownedConvCheck = null;
    ownedLeadCheck = null;

    const res = await POST(
      new Request('http://localhost/api/inbox/start-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contactId: 'contact-unowned' }),
      }),
    );

    expect(res.status).toBe(403);
    expect(recordedConvInserts).toHaveLength(0);
  });

  it('allows an agent to open their assigned lead and links meta_lead_logs.conversation_id', async () => {
    leadLookupResult = {
      id: 'lead-own-1',
      full_name: 'Priya Nair',
      phone: '+919876543210',
      email: 'priya@example.com',
      assigned_to: 'agent-1',
      contact_id: null,
      conversation_id: null,
    };
    convLookupResult = {
      id: 'conv-linked-1',
      account_id: ACCOUNT_ID,
      contact_id: 'contact-1',
      assigned_agent_id: 'agent-1',
      status: 'open',
      unread_count: 0,
      last_message_text: null,
      last_message_at: '2026-12-12T10:00:00Z',
      created_at: '2026-12-12T10:00:00Z',
      updated_at: '2026-12-12T10:00:00Z',
      contact: {
        id: 'contact-1',
        name: 'Priya Nair',
        phone: '+919876543210',
        email: 'priya@example.com',
        avatar_url: null,
      },
      tags: [],
    };

    const res = await POST(
      new Request('http://localhost/api/inbox/start-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadId: 'lead-own-1' }),
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.conversation).toMatchObject({
      id: 'conv-linked-1',
      assigned_agent_id: 'agent-1',
    });
    expect(recordedLeadUpdates).toContainEqual({
      contact_id: 'contact-1',
      conversation_id: 'conv-linked-1',
    });
  });
});
