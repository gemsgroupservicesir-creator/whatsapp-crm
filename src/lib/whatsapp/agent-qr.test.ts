import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  BRIDGE_CONFIG_FIELD,
  formatPairingCode,
  loadBridgeConfig,
  makeAgentSessionId,
  normalizeBridgeUrl,
  parseAgentSessionId,
  phoneFromBridgeJid,
  requestBridgePairingCode,
  saveBridgeConfig,
  sendAgentQrMessageToConversation,
  timingSafeSecretEquals,
} from '@/lib/whatsapp/agent-qr';

function createMemorySupabase(seed: {
  customFields?: Array<Record<string, unknown>>;
  conversation?: Record<string, unknown>;
} = {}) {
  const customFields = [...(seed.customFields ?? [])];
  const insertedMessages: Array<Record<string, unknown>> = [];
  const conversationUpdates: Array<Record<string, unknown>> = [];
  const flowUpdates: Array<Record<string, unknown>> = [];

  const makeBuilder = (table: string) => {
    const filters: Record<string, unknown> = {};
    let inFilter: { col: string; vals: unknown[] } | null = null;
    let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Record<string, unknown> = {};
    let orderedList = false;

    const resolveQuery = async () => {
      if (table === 'custom_fields') {
        if (mode === 'select') {
          const matches = customFields
            .filter((r) =>
              Object.entries(filters).every(([k, v]) => r[k] === v)
            )
            .slice()
            .reverse();
          return orderedList
            ? { data: matches, error: null }
            : { data: matches[0] ?? null, error: null };
        }
        if (mode === 'insert') {
          const row = { id: `cf-${customFields.length + 1}`, ...payload };
          customFields.push(row);
          return { data: row, error: null };
        }
        if (mode === 'update') {
          for (const row of customFields) {
            if (Object.entries(filters).every(([k, v]) => row[k] === v)) {
              Object.assign(row, payload);
            }
          }
          return { data: null, error: null };
        }
        if (mode === 'delete') {
          for (let idx = customFields.length - 1; idx >= 0; idx--) {
            const row = customFields[idx];
            const matchesFilters = Object.entries(filters).every(([k, v]) => row[k] === v);
            const matchesIn = inFilter
              ? inFilter.vals.includes(row[inFilter.col])
              : true;
            if (matchesFilters && matchesIn) {
              customFields.splice(idx, 1);
            }
          }
          return { data: null, error: null };
        }
      }

      if (table === 'conversations') {
        if (mode === 'select') {
          return { data: seed.conversation ?? null, error: null };
        }
        if (mode === 'update') {
          conversationUpdates.push(payload);
          return { data: null, error: null };
        }
      }

      if (table === 'messages' && mode === 'insert') {
        const row = { id: `msg-${insertedMessages.length + 1}`, ...payload };
        insertedMessages.push(row);
        return { data: row, error: null };
      }

      if (table === 'flow_runs' && mode === 'update') {
        flowUpdates.push(payload);
        return { data: null, error: null };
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
    b.in = vi.fn((col: string, vals: unknown[]) => {
      inFilter = { col, vals };
      return b;
    });
    b.order = vi.fn(() => {
      orderedList = true;
      return b;
    });
    b.limit = vi.fn(() => {
      orderedList = true;
      return b;
    });
    b.like = vi.fn(chain);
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
  };

  return {
    db: { from: vi.fn((table: string) => makeBuilder(table)) } as unknown as SupabaseClient,
    customFields,
    insertedMessages,
    conversationUpdates,
    flowUpdates,
  };
}

describe('agent-qr helpers & transport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds and parses deterministic session IDs for UUID accounts and agents', () => {
    const accountId = '1f6396c6-b208-4652-af3d-9858eaebc2b9';
    const userId = 'a1b2c3d4-1111-2222-3333-444455556666';

    const sessionId = makeAgentSessionId(accountId, userId);
    expect(sessionId).toBe(
      'agent_1f6396c6b2084652af3d9858eaebc2b9_a1b2c3d4111122223333444455556666'
    );
    expect(parseAgentSessionId(sessionId)).toEqual({ accountId, userId });
    expect(parseAgentSessionId('invalid-session')).toBeNull();
  });

  it('extracts clean E.164 phones from Baileys JIDs and rejects LIDs', () => {
    expect(phoneFromBridgeJid('919876543210:14@s.whatsapp.net')).toBe('+919876543210');
    expect(phoneFromBridgeJid('14155550123@s.whatsapp.net')).toBe('+14155550123');
    expect(phoneFromBridgeJid('123456@lid')).toBeNull();
    expect(phoneFromBridgeJid('')).toBeNull();
  });

  it('normalizes bridge URLs and compares secrets in constant time', () => {
    expect(normalizeBridgeUrl(' https://bridge.example.com/// ')).toBe(
      'https://bridge.example.com'
    );
    expect(timingSafeSecretEquals('secret-key-123', 'secret-key-123')).toBe(true);
    expect(timingSafeSecretEquals('secret-key-123', 'secret-key-124')).toBe(false);
    expect(timingSafeSecretEquals('short', 'longer-secret')).toBe(false);
  });

  it('encrypts bridge API keys in custom_fields and decrypts them cleanly', async () => {
    const accountId = '1f6396c6-b208-4652-af3d-9858eaebc2b9';
    const userId = 'a1b2c3d4-1111-2222-3333-444455556666';
    const mem = createMemorySupabase();

    await saveBridgeConfig(mem.db, accountId, userId, {
      bridgeUrl: 'https://demo-tunnel.trycloudflare.com/',
      apiKey: 'super-secret-bridge-key',
      provider: 'baileys-bridge',
      defaultChannel: 'agent_qr',
    });

    expect(mem.customFields).toHaveLength(1);
    const storedOpts = mem.customFields[0].field_options as Record<string, string>;
    expect(storedOpts.bridgeUrl).toBe('https://demo-tunnel.trycloudflare.com');
    expect(storedOpts.encryptedApiKey).not.toContain('super-secret-bridge-key');

    const loaded = await loadBridgeConfig(mem.db, accountId);
    expect(loaded?.bridgeUrl).toBe('https://demo-tunnel.trycloudflare.com');
    expect(loaded?.apiKey).toBe('super-secret-bridge-key');
  });

  it('sends text via connected agent QR bridge and persists message + conversation update', async () => {
    const accountId = '1f6396c6-b208-4652-af3d-9858eaebc2b9';
    const userId = 'a1b2c3d4-1111-2222-3333-444455556666';

    const mem = createMemorySupabase({
      conversation: {
        id: 'conv-99',
        account_id: accountId,
        assigned_agent_id: null,
        contact: { id: 'contact-99', phone: '+919876543210' },
      },
    });

    await saveBridgeConfig(mem.db, accountId, userId, {
      bridgeUrl: 'https://bridge.test',
      apiKey: 'bridge-secret-1',
    });

    mem.customFields.push({
      id: 'cf-sess',
      account_id: accountId,
      user_id: userId,
      field_name: `__wa_agent_session_${userId}__`,
      field_type: 'json',
      field_options: {
        userId,
        accountId,
        sessionId: makeAgentSessionId(accountId, userId),
        status: 'connected',
        phoneNumber: '+918971871113',
        preferredChannel: 'agent_qr',
      },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          messageId: 'BAE5999ABC',
          remoteJid: '919876543210@s.whatsapp.net',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await sendAgentQrMessageToConversation(mem.db, accountId, userId, {
      conversationId: 'conv-99',
      messageType: 'text',
      contentText: 'Hello from agent personal WhatsApp!',
      senderId: userId,
    });

    expect(res).toEqual({
      messageId: 'msg-1',
      whatsappMessageId: 'BAE5999ABC',
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://bridge.test/messages/send',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'x-bridge-key': 'bridge-secret-1',
        }),
      })
    );
    expect(mem.insertedMessages).toHaveLength(1);
    expect(mem.insertedMessages[0]).toMatchObject({
      conversation_id: 'conv-99',
      sender_type: 'agent',
      sender_id: userId,
      content_text: 'Hello from agent personal WhatsApp!',
      message_id: 'BAE5999ABC',
      status: 'sent',
    });
    expect(mem.conversationUpdates[0]).toMatchObject({
      last_message_text: 'Hello from agent personal WhatsApp!',
      assigned_agent_id: userId,
    });
    expect(mem.flowUpdates).toHaveLength(1);
    expect(BRIDGE_CONFIG_FIELD).toBe('__wa_bridge_config__');
  });

  it('recovers and self-heals duplicate agent session rows in custom_fields without PGRST116 errors', async () => {
    const accountId = '1f6396c6-b208-4652-af3d-9858eaebc2b9';
    const userId = '9442de53-334b-48e3-97a9-83ed74231bd6';
    const fieldName = `__wa_agent_session_${userId}__`;
    const { loadAgentQrSession, saveAgentQrSession } = await import('@/lib/whatsapp/agent-qr');

    const mem = createMemorySupabase({
      customFields: [
        {
          id: 'cf-old',
          account_id: accountId,
          user_id: userId,
          field_name: fieldName,
          field_type: 'json',
          field_options: {
            userId,
            accountId,
            sessionId: makeAgentSessionId(accountId, userId),
            status: 'disconnected',
            preferredChannel: 'agent_qr',
          },
        },
        {
          id: 'cf-new',
          account_id: accountId,
          user_id: userId,
          field_name: fieldName,
          field_type: 'json',
          field_options: {
            userId,
            accountId,
            sessionId: makeAgentSessionId(accountId, userId),
            status: 'qr_ready',
            preferredChannel: 'agent_qr',
          },
        },
      ],
    });

    const loaded = await loadAgentQrSession(mem.db, accountId, userId);
    expect(loaded?.status).toBe('qr_ready');

    const updated = await saveAgentQrSession(mem.db, accountId, userId, {
      status: 'connected',
      phoneNumber: '+919876543210',
    });
    expect(updated.status).toBe('connected');
    expect(mem.customFields).toHaveLength(1);
    expect(mem.customFields[0].id).toBe('cf-new');
  });

  it('formats 8-character OTP pairing codes cleanly and forwards bridge pairing request', async () => {
    expect(formatPairingCode('abcd1234')).toBe('ABCD-1234');
    expect(formatPairingCode(null)).toBeNull();

    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          sessionId: 'agent_1_2',
          status: 'qr_ready',
          pairingCode: 'WXYZ5678',
          pairingPhone: '919876543210',
          lastPairingAt: '2026-12-12T10:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const state = await requestBridgePairingCode(
      {
        bridgeUrl: 'https://bridge.example.test',
        encryptedApiKey: 'enc',
        apiKey: 'secret-key',
        provider: 'baileys-bridge',
        defaultChannel: 'agent_qr',
        updatedAt: '2026-12-12T10:00:00Z',
      },
      {
        sessionId: 'agent_1_2',
        phoneNumber: '919876543210',
        webhookUrl: 'https://crm.example.test/api/whatsapp/bridge/webhook',
        accountId: '1',
        userId: '2',
        agentName: 'Agent Two',
      },
    );

    expect(state.pairingCode).toBe('WXYZ5678');
    expect(state.pairingPhone).toBe('919876543210');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://bridge.example.test/sessions/pairing-code',
      expect.objectContaining({ method: 'POST' }),
    );
    vi.unstubAllGlobals();
  });
});
