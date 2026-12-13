import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt } from '@/lib/whatsapp/encryption';
import { makeAgentSessionId } from '@/lib/whatsapp/agent-qr';

vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: vi.fn(async () => {}),
}));

const ACCOUNT_ID = '1f6396c6-b208-4652-af3d-9858eaebc2b9';
const AGENT_ID = 'a1b2c3d4-1111-2222-3333-444455556666';
const SESSION_ID = makeAgentSessionId(ACCOUNT_ID, AGENT_ID);
const API_KEY = 'test-bridge-key-001';

const inserts: Record<string, Array<Record<string, unknown>>> = {
  contacts: [],
  conversations: [],
  messages: [],
};
const updates: Record<string, Array<Record<string, unknown>>> = {
  custom_fields: [],
  conversations: [],
};

let existingContact: Record<string, unknown> | null = null;
let existingConv: Record<string, unknown> | null = null;
let existingMsg: Record<string, unknown> | null = null;

function makeAdminMock() {
  const encryptedApiKey = encrypt(API_KEY);
  return {
    from: vi.fn((table: string) => {
      let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
      let payload: Record<string, unknown> = {};
      const filters: Record<string, unknown> = {};
      let usedIn = false;
      let orderedList = false;

      const resolveQuery = async () => {
        if (table === 'custom_fields') {
          if (mode === 'select' && filters.field_name === '__wa_bridge_config__') {
            const row = {
              id: 'cf-bridge',
              field_options: {
                bridgeUrl: 'https://bridge.test',
                encryptedApiKey,
                provider: 'baileys-bridge',
                defaultChannel: 'agent_qr',
              },
            };
            return {
              data: orderedList ? [row] : row,
              error: null,
            };
          }
          if (mode === 'select' && orderedList) {
            return { data: [], error: null };
          }
          if (mode === 'update') {
            updates.custom_fields.push(payload);
            return { data: null, error: null };
          }
          return { data: null, error: null };
        }

        if (table === 'contacts') {
          if (mode === 'select') {
            if (usedIn) {
              return { data: existingContact ? [existingContact] : [], error: null };
            }
            return { data: existingContact, error: null };
          }
          if (mode === 'insert') {
            const row = { id: 'contact-1', ...payload };
            inserts.contacts.push(row);
            return { data: row, error: null };
          }
        }

        if (table === 'conversations') {
          if (mode === 'select') return { data: existingConv, error: null };
          if (mode === 'insert') {
            const row = {
              id: 'conv-1',
              status: 'open',
              unread_count: 0,
              assigned_agent_id: AGENT_ID,
              ...payload,
            };
            inserts.conversations.push(row);
            existingConv = row;
            return { data: row, error: null };
          }
          if (mode === 'update') {
            updates.conversations.push(payload);
            return { data: null, error: null };
          }
        }

        if (table === 'messages') {
          if (mode === 'select') return { data: existingMsg, error: null };
          if (mode === 'insert') {
            const row = { id: 'msg-1', ...payload };
            inserts.messages.push(row);
            return { data: row, error: null };
          }
        }

        return { data: null, error: null };
      };

      const b: Record<string, unknown> = {};
      const chain = () => b;
      b.select = vi.fn(chain);
      b.eq = vi.fn((col: string, val: unknown) => {
        filters[col] = val;
        return b;
      });
      b.in = vi.fn(() => {
        usedIn = true;
        return b;
      });
      b.or = vi.fn(chain);
      b.order = vi.fn(() => {
        orderedList = true;
        return b;
      });
      b.limit = vi.fn(() => {
        orderedList = true;
        return b;
      });
      b.insert = vi.fn((p: Record<string, unknown>) => {
        mode = 'insert';
        payload = p;
        return b;
      });
      b.update = vi.fn((p: Record<string, unknown>) => {
        mode = 'update';
        payload = p;
        return b;
      });
      b.delete = vi.fn(() => {
        mode = 'delete';
        return b;
      });
      b.single = vi.fn(() => {
        orderedList = false;
        return resolveQuery();
      });
      b.maybeSingle = vi.fn(() => {
        orderedList = false;
        return resolveQuery();
      });
      b.then = (resolve: (v: unknown) => unknown) => resolveQuery().then(resolve);
      return b;
    }),
  };
}

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => makeAdminMock(),
}));

import { POST } from './route';

describe('POST /api/whatsapp/bridge/webhook', () => {
  beforeEach(() => {
    inserts.contacts.length = 0;
    inserts.conversations.length = 0;
    inserts.messages.length = 0;
    updates.custom_fields.length = 0;
    updates.conversations.length = 0;
    existingContact = null;
    existingConv = null;
    existingMsg = null;
  });

  it('rejects requests with an invalid x-bridge-key header', async () => {
    const res = await POST(
      new Request('http://localhost/api/whatsapp/bridge/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-key': 'wrong-key',
        },
        body: JSON.stringify({
          event: 'session.status',
          sessionId: SESSION_ID,
          status: 'connected',
        }),
      })
    );
    expect(res.status).toBe(401);
  });

  it('ingests inbound customer message and auto-assigns new conversation to agent', async () => {
    const res = await POST(
      new Request('http://localhost/api/whatsapp/bridge/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-key': API_KEY,
        },
        body: JSON.stringify({
          event: 'message.upsert',
          sessionId: SESSION_ID,
          messageId: 'wa-qr-msg-100',
          fromMe: false,
          remotePhone: '919876543210',
          remoteName: 'Aarav Sharma',
          messageType: 'text',
          contentText: 'Hi, please share MBBS admission fees',
          timestamp: '2026-12-12T10:00:00.000Z',
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(inserts.contacts[0]).toMatchObject({
      account_id: ACCOUNT_ID,
      phone: '919876543210',
      name: 'Aarav Sharma',
    });
    expect(inserts.conversations[0]).toMatchObject({
      account_id: ACCOUNT_ID,
      assigned_agent_id: AGENT_ID,
    });
    expect(inserts.messages[0]).toMatchObject({
      sender_type: 'customer',
      content_text: 'Hi, please share MBBS admission fees',
      message_id: 'wa-qr-msg-100',
    });
    expect(updates.conversations[0]).toMatchObject({
      last_message_text: 'Hi, please share MBBS admission fees',
      unread_count: 1,
    });
  });

  it('deduplicates outbound echoes already saved by CRM Inbox', async () => {
    existingContact = { id: 'contact-1', phone: '919876543210', name: 'Aarav' };
    existingConv = {
      id: 'conv-1',
      status: 'open',
      unread_count: 0,
      assigned_agent_id: AGENT_ID,
    };
    existingMsg = { id: 'existing-msg-row' };

    const res = await POST(
      new Request('http://localhost/api/whatsapp/bridge/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-key': API_KEY,
        },
        body: JSON.stringify({
          event: 'message.upsert',
          sessionId: SESSION_ID,
          messageId: 'wa-qr-msg-existing',
          fromMe: true,
          remotePhone: '919876543210',
          messageType: 'text',
          contentText: 'Sent from CRM Inbox',
        }),
      })
    );

    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.deduplicated).toBe(true);
    expect(inserts.messages).toHaveLength(0);
  });
});
