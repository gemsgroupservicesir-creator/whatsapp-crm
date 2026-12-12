import { beforeEach, describe, expect, it, vi } from 'vitest';

let callerRole: 'owner' | 'admin' | 'agent' | 'viewer' = 'admin';
let callerUserId = 'admin-1';
const ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const AGENT_2_ID = '22222222-2222-2222-2222-222222222222';

const {
  mockLoadBridgeConfig,
  mockLoadAgentQrSession,
  mockSaveAgentQrSession,
  mockRequestBridgePairingCode,
  mockDisconnectBridgeSession,
  mockSendViaBridge,
  mockLoadEmailConfig,
  mockSendEmailWithResend,
} = vi.hoisted(() => ({
  mockLoadBridgeConfig: vi.fn(async () => ({
    bridgeUrl: 'https://bridge.example.test',
    encryptedApiKey: 'enc',
    apiKey: 'secret-key',
    provider: 'baileys-bridge',
    defaultChannel: 'agent_qr',
    updatedAt: '2026-12-12T10:00:00Z',
  })),
  mockLoadAgentQrSession: vi.fn(async (_db: unknown, _acct: string, uid: string) =>
    uid === 'admin-1'
      ? {
          userId: 'admin-1',
          accountId: ACCOUNT_ID,
          sessionId: 'sess-admin',
          status: 'connected',
          phoneNumber: '+919606098141',
          pushName: 'Admin',
          jid: '919606098141@s.whatsapp.net',
          preferredChannel: 'agent_qr',
          lastQrAt: null,
          connectedAt: '2026-12-12T09:00:00Z',
          lastError: null,
          updatedAt: '2026-12-12T09:00:00Z',
        }
      : null,
  ),
  mockSaveAgentQrSession: vi.fn(
    async (_db: unknown, accountId: string, userId: string, patch: Record<string, unknown>) => ({
      userId,
      accountId,
      sessionId: `agent_${userId}`,
      status: 'qr_ready',
      phoneNumber: null,
      pushName: null,
      jid: null,
      preferredChannel: 'agent_qr',
      lastQrAt: null,
      connectedAt: null,
      lastError: null,
      updatedAt: '2026-12-12T10:00:00Z',
      ...patch,
    }),
  ),
  mockRequestBridgePairingCode: vi.fn(async () => ({
    sessionId: `agent_${AGENT_2_ID}`,
    status: 'qr_ready',
    qrDataUrl: null,
    qrText: 'qr-text',
    pairingCode: 'ABCD1234',
    pairingPhone: '919876543210',
    lastPairingAt: '2026-12-12T10:00:00Z',
    phoneNumber: null,
    pushName: null,
    jid: null,
    lastError: null,
    connectedAt: null,
    lastQrAt: '2026-12-12T10:00:00Z',
  })),
  mockDisconnectBridgeSession: vi.fn(async () => {}),
  mockSendViaBridge: vi.fn(async () => ({ messageId: 'msg-otp-1' })),
  mockLoadEmailConfig: vi.fn(async () => ({
    provider: 'resend',
    apiKey: 're_test_123',
    fromEmail: 'CRM <noreply@example.com>',
    autoEmailEnabled: true,
  })),
  mockSendEmailWithResend: vi.fn(async () => ({ success: true, id: 'email-otp-1' })),
}));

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

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => {
      const b: Record<string, unknown> = {
        select: vi.fn(() => b),
        eq: vi.fn(() => b),
        order: vi.fn(() => b),
        maybeSingle: vi.fn(async () => ({
          data: {
            user_id: AGENT_2_ID,
            full_name: 'Riya Counselor',
            email: 'riya@example.com',
          },
          error: null,
        })),
      };
      return b;
    },
  }),
}));

vi.mock('@/lib/email/config', () => ({
  loadEmailConfig: mockLoadEmailConfig,
}));

vi.mock('@/lib/email/resend', () => ({
  sendEmailWithResend: mockSendEmailWithResend,
}));

vi.mock('@/lib/whatsapp/agent-qr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/whatsapp/agent-qr')>();
  return {
    ...actual,
    loadBridgeConfig: mockLoadBridgeConfig,
    loadAgentQrSession: mockLoadAgentQrSession,
    saveAgentQrSession: mockSaveAgentQrSession,
    requestBridgePairingCode: mockRequestBridgePairingCode,
    disconnectBridgeSession: mockDisconnectBridgeSession,
    sendViaBridge: mockSendViaBridge,
  };
});

import { DELETE, POST } from './route';

describe('/api/whatsapp/agent-session OTP pairing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    callerRole = 'admin';
    callerUserId = 'admin-1';
  });

  it('allows an admin to generate an OTP pairing code for another agent and delivers via WhatsApp and Email', async () => {
    const res = await POST(
      new Request('http://localhost/api/whatsapp/agent-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pairing_code',
          targetUserId: AGENT_2_ID,
          phoneNumber: '+91 98765-43210',
        }),
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.pairingCode).toBe('ABCD1234');
    expect(json.formattedPairingCode).toBe('ABCD-1234');
    expect(json.pairingPhone).toBe('919876543210');
    expect(mockRequestBridgePairingCode).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        phoneNumber: '919876543210',
        userId: AGENT_2_ID,
      }),
    );
    expect(mockSaveAgentQrSession).toHaveBeenCalledWith(
      expect.anything(),
      ACCOUNT_ID,
      AGENT_2_ID,
      expect.objectContaining({
        pairingCode: 'ABCD1234',
        pairingPhone: '919876543210',
      }),
    );
    expect(mockSendViaBridge).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: 'sess-admin',
        toPhone: '919876543210',
      }),
    );
    expect(mockSendEmailWithResend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'riya@example.com',
        subject: expect.stringContaining('ABCD-1234'),
      }),
    );
    expect(json.delivery).toMatchObject({
      whatsapp: { sent: true },
      email: { sent: true, to: 'riya@example.com' },
    });
  });

  it('blocks a non-admin agent from requesting an OTP or unlinking for another agent', async () => {
    callerRole = 'agent';
    callerUserId = 'agent-self';

    const postRes = await POST(
      new Request('http://localhost/api/whatsapp/agent-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pairing_code',
          targetUserId: AGENT_2_ID,
          phoneNumber: '+919876543210',
        }),
      }),
    );
    expect(postRes.status).toBe(403);
    expect(mockRequestBridgePairingCode).not.toHaveBeenCalled();

    const delRes = await DELETE(
      new Request(`http://localhost/api/whatsapp/agent-session?userId=${AGENT_2_ID}`, {
        method: 'DELETE',
      }),
    );
    expect(delRes.status).toBe(403);
    expect(mockDisconnectBridgeSession).not.toHaveBeenCalled();
  });

  it('rejects phone numbers missing the + country code', async () => {
    const res = await POST(
      new Request('http://localhost/api/whatsapp/agent-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pairing_code',
          targetUserId: AGENT_2_ID,
          phoneNumber: '9876543210',
        }),
      }),
    );
    expect(res.status).toBe(400);
    expect(mockRequestBridgePairingCode).not.toHaveBeenCalled();
  });
});
