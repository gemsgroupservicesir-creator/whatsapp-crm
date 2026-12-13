import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const {
  mockFindOrCreateContact,
  mockResolveAuditUserId,
  mockLoadAgentQrSession,
  mockSendAgentQrMessageToConversation,
} = vi.hoisted(() => ({
  mockFindOrCreateContact: vi.fn(async () => ({ id: 'contact-lead-1', created: true })),
  mockResolveAuditUserId: vi.fn(async () => 'owner-1'),
  mockLoadAgentQrSession: vi.fn(async () => ({
    phoneNumber: '919606098141',
    status: 'connected',
  })),
  mockSendAgentQrMessageToConversation: vi.fn(async () => ({
    whatsappMessageId: 'qr-wamid-1',
  })),
}));

vi.mock('@/lib/api/v1/contacts', () => ({
  findOrCreateContact: mockFindOrCreateContact,
  resolveAuditUserId: mockResolveAuditUserId,
}));

vi.mock('@/lib/whatsapp/agent-qr', () => ({
  loadAgentQrSession: mockLoadAgentQrSession,
  sendAgentQrMessageToConversation: mockSendAgentQrMessageToConversation,
}));

import {
  buildLeadWelcomeWhatsAppText,
  ensureLeadConversationForAgent,
  findMatchingLeadAssignmentRule,
  matchLeadAssignmentRule,
  sendLeadWhatsAppMessage,
} from './meta-leads';

describe('Campaign Lead Assignment & AI matching', () => {
  it('matches a campaign rule by campaignName and extracts AI settings', async () => {
    const mockRules = [
      {
        id: 'rule-mamata',
        account_id: 'acct-1',
        name: 'Mamata MBA Campaign Rule',
        criteria_type: 'campaign_name',
        operator: 'contains',
        match_value: 'Mamata MBA',
        assign_to_user_id: 'user-mamata',
        is_active: true,
        priority: 1,
        followup_template_name: 'education_admissions_welcome',
        ai_auto_chat_enabled: true,
        ai_campaign_prompt: 'Guidance: Mention merit scholarship up to 30% and MBA specializations.',
      },
    ];

    const fakeAdmin = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              order: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({ data: mockRules, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const match = await findMatchingLeadAssignmentRule(fakeAdmin, 'acct-1', {
      campaignName: 'Mamata MBA',
      course: 'MBA',
    });

    expect(match).not.toBeNull();
    expect(match?.name).toBe('Mamata MBA Campaign Rule');
    expect(match?.assign_to_user_id).toBe('user-mamata');
    expect(match?.followup_template_name).toBe('education_admissions_welcome');
    expect(match?.ai_auto_chat_enabled).toBe(true);
    expect(match?.ai_campaign_prompt).toContain('merit scholarship up to 30%');

    const matchedUserId = await matchLeadAssignmentRule(fakeAdmin, 'acct-1', {
      campaignName: 'Mamata MBA',
    });
    expect(matchedUserId).toBe('user-mamata');
  });

  it('returns null when no rule matches the campaign or criteria', async () => {
    const mockRules = [
      {
        id: 'rule-btech',
        name: 'B.Tech Rule',
        criteria_type: 'course',
        operator: 'contains',
        match_value: 'B.Tech',
        assign_to_user_id: 'user-btech',
        is_active: true,
      },
    ];

    const fakeAdmin = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              order: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({ data: mockRules, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const match = await findMatchingLeadAssignmentRule(fakeAdmin, 'acct-1', {
      campaignName: 'Unrelated Ad Campaign',
      course: 'MBA',
    });

    expect(match).toBeNull();
  });

  it('matches when form_name is entered in campaign_name rule (Aarti Nursing case)', async () => {
    const mockRules = [
      {
        id: 'rule-aarti',
        name: 'Aarti Nursing Counselling',
        criteria_type: 'campaign_name',
        operator: 'equals',
        match_value: 'GEMS_Nursing_India_2027_Lead_Form',
        assign_to_user_id: 'user-aarti',
        is_active: true,
        priority: 1,
      },
    ];

    const fakeAdmin = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              order: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({ data: mockRules, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    // Incoming lead has campaignName: "Nursing Aarti Madam" and formName: "GEMS_Nursing_India_2027_Lead_Form"
    const match = await findMatchingLeadAssignmentRule(fakeAdmin, 'acct-1', {
      campaignName: 'Nursing Aarti Madam',
      formName: 'GEMS_Nursing_India_2027_Lead_Form',
      course: 'B.Sc Nursing',
      college: 'Bangalore',
    });

    expect(match).not.toBeNull();
    expect(match?.name).toBe('Aarti Nursing Counselling');
    expect(match?.assign_to_user_id).toBe('user-aarti');
  });

  it('matches multi-term comma-separated keywords and tolerant underscores', async () => {
    const mockRules = [
      {
        id: 'rule-management',
        name: 'Management Admissions',
        criteria_type: 'course',
        operator: 'contains',
        match_value: 'MBA, BBA, PGDM, Management',
        assign_to_user_id: 'user-management',
        is_active: true,
        priority: 1,
      },
      {
        id: 'rule-nit',
        name: 'NIT Admissions',
        criteria_type: 'campaign_name',
        operator: 'equals',
        match_value: 'GEMS_NIT_Admissions_2027_28',
        assign_to_user_id: 'user-nit',
        is_active: true,
        priority: 2,
      },
    ];

    const fakeAdmin = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              order: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({ data: mockRules, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    // Test 1: BBA matches multi-term course rule
    const matchBBA = await findMatchingLeadAssignmentRule(fakeAdmin, 'acct-1', {
      course: 'BBA',
    });
    expect(matchBBA?.assign_to_user_id).toBe('user-management');

    // Test 2: Tolerant match on NIT campaign with spaces / suffixes
    const matchNIT = await findMatchingLeadAssignmentRule(fakeAdmin, 'acct-1', {
      campaignName: 'GEMS_NIT_Admissions_2027_28_Nepal',
      formName: 'GEMS_NIT_Engineering_2027_28_Nepal',
    });
    expect(matchNIT?.assign_to_user_id).toBe('user-nit');
  });
});

describe('Lead conversation sync & per-agent QR sending', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates/links contact and conversation with assigned_agent_id without requiring Cloud API', async () => {
    const convInserts: Array<Record<string, unknown>> = [];
    const convUpdates: Array<Record<string, unknown>> = [];
    const leadUpdates: Array<Record<string, unknown>> = [];

    const makeAdmin = () =>
      ({
        from: vi.fn((table: string) => {
          let mode: 'select' | 'insert' | 'update' = 'select';
          const b: Record<string, unknown> = {
            select: vi.fn(() => b),
            eq: vi.fn(() => b),
            insert: vi.fn((payload: Record<string, unknown>) => {
              mode = 'insert';
              if (table === 'conversations') convInserts.push(payload);
              return b;
            }),
            update: vi.fn((payload: Record<string, unknown>) => {
              mode = 'update';
              if (table === 'conversations') convUpdates.push(payload);
              if (table === 'meta_lead_logs') leadUpdates.push(payload);
              return b;
            }),
            maybeSingle: vi.fn(async () => ({ data: null, error: null })),
            single: vi.fn(async () =>
              table === 'conversations' && mode === 'insert'
                ? { data: { id: 'conv-synced-1' }, error: null }
                : { data: null, error: null },
            ),
            then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }),
          };
          return b;
        }),
      }) as unknown as SupabaseClient;

    const synced = await ensureLeadConversationForAgent(
      makeAdmin(),
      'acct-1',
      {
        id: 'lead-1',
        full_name: 'Aarav Sharma',
        phone: '+919876543210',
        email: 'aarav@example.com',
        contact_id: null,
        conversation_id: null,
      },
      'agent-1',
    );

    expect(synced).toEqual({
      contactId: 'contact-lead-1',
      conversationId: 'conv-synced-1',
    });
    expect(mockFindOrCreateContact).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      'agent-1',
      expect.objectContaining({ phone: '+919876543210', name: 'Aarav Sharma' }),
    );
    expect(convInserts[0]).toMatchObject({
      account_id: 'acct-1',
      user_id: 'agent-1',
      contact_id: 'contact-lead-1',
      assigned_agent_id: 'agent-1',
    });
    expect(convUpdates[0]).toMatchObject({ assigned_agent_id: 'agent-1' });
    expect(leadUpdates[0]).toMatchObject({
      contact_id: 'contact-lead-1',
      conversation_id: 'conv-synced-1',
    });
  });

  it('sends welcome message via agent_qr without needing whatsapp_config', async () => {
    const leadUpdates: Array<Record<string, unknown>> = [];
    const convUpdates: Array<Record<string, unknown>> = [];

    const fakeLeadRow = {
      id: 'lead-qr-1',
      account_id: 'acct-1',
      full_name: 'Sita Verma',
      phone: '+919811112222',
      email: 'sita@example.com',
      college: 'Gems',
      course: 'MBA',
      assigned_to: 'agent-qr-1',
      contact_id: 'contact-lead-1',
      conversation_id: 'conv-existing-1',
      notes: null,
    };

    const fakeAdmin = {
      from: vi.fn((table: string) => {
        const b: Record<string, unknown> = {
          select: vi.fn(() => b),
          eq: vi.fn(() => b),
          update: vi.fn((payload: Record<string, unknown>) => {
            if (table === 'meta_lead_logs') leadUpdates.push(payload);
            if (table === 'conversations') convUpdates.push(payload);
            return b;
          }),
          maybeSingle: vi.fn(async () =>
            table === 'meta_lead_logs'
              ? { data: fakeLeadRow, error: null }
              : { data: null, error: null },
          ),
          then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }),
        };
        return b;
      }),
    } as unknown as SupabaseClient;

    const result = await sendLeadWhatsAppMessage({
      admin: fakeAdmin,
      accountId: 'acct-1',
      leadId: 'lead-qr-1',
      senderUserId: 'agent-qr-1',
      channel: 'agent_qr',
    });

    expect(result.success).toBe(true);
    expect(result.channel).toBe('agent_qr');
    expect(result.senderPhoneNumber).toBe('919606098141');
    expect(result.conversationId).toBe('conv-existing-1');
    expect(mockSendAgentQrMessageToConversation).toHaveBeenCalledWith(
      fakeAdmin,
      'acct-1',
      'agent-qr-1',
      expect.objectContaining({
        conversationId: 'conv-existing-1',
        messageType: 'text',
        senderId: 'agent-qr-1',
      }),
    );
    expect(convUpdates[0]).toMatchObject({ assigned_agent_id: 'agent-qr-1' });
    expect(leadUpdates[0]).toMatchObject({
      whatsapp_sent: true,
      ai_followup_status: 'sent',
      conversation_id: 'conv-existing-1',
    });
  });
});

describe('buildLeadWelcomeWhatsAppText', () => {
  it('includes student name, course, college, and counselor name when provided', () => {
    const msg = buildLeadWelcomeWhatsAppText({
      fullName: 'Aarav Sharma',
      course: 'B.Tech CSE',
      college: 'NIT Warangal',
      counselorName: 'Mamata',
    });
    expect(msg).toContain('Aarav Sharma');
    expect(msg).toContain('B.Tech CSE at NIT Warangal');
    expect(msg).toContain('Mamata');
  });

  it('falls back cleanly when program or counselor is missing', () => {
    const msg = buildLeadWelcomeWhatsAppText({
      fullName: 'Priya',
    });
    expect(msg).toContain('Hi Priya!');
    expect(msg).toContain('GEMS Education');
  });
});
