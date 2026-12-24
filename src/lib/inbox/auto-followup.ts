import type { SupabaseClient } from '@supabase/supabase-js';
import type { AutoFollowupConfig, Message } from '@/types';
import { loadAiConfig } from '@/lib/ai/config';
import { buildConversationContext } from '@/lib/ai/context';
import { retrieveKnowledge } from '@/lib/ai/knowledge';
import { generateReply } from '@/lib/ai/generate';
import { buildSystemPrompt } from '@/lib/ai/defaults';
import {
  loadAgentQrSession,
  loadBridgeConfig,
  sendAgentQrMessageToConversation,
} from '@/lib/whatsapp/agent-qr';
import { loadAccountMetaCredentials } from '@/lib/flows/meta-send';
import {
  sendMessageToConversation,
  SendMessageError,
} from '@/lib/whatsapp/send-message';

export const AUTO_FOLLOWUP_FIELD_NAME = '__inbox_auto_followup__';

export const DEFAULT_AUTO_FOLLOWUP: AutoFollowupConfig = {
  enabled: false,
  intervalHours: 24,
  nextRunAt: null,
  lastSentAt: null,
};

function parseConfig(raw: string | null | undefined): AutoFollowupConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AutoFollowupConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      intervalHours:
        typeof parsed.intervalHours === 'number' && parsed.intervalHours > 0
          ? parsed.intervalHours
          : 24,
      nextRunAt: parsed.nextRunAt ?? null,
      lastSentAt: parsed.lastSentAt ?? null,
    };
  } catch {
    return null;
  }
}

async function getOrCreateAutoFollowupFieldId(
  admin: SupabaseClient,
  accountId: string,
  ownerUserId?: string,
): Promise<string | null> {
  const { data: existing } = await admin
    .from('custom_fields')
    .select('id')
    .eq('account_id', accountId)
    .eq('field_name', AUTO_FOLLOWUP_FIELD_NAME)
    .maybeSingle();

  if (existing?.id) return existing.id as string;

  let userId = ownerUserId;
  if (!userId) {
    const { data: acct } = await admin
      .from('accounts')
      .select('owner_user_id')
      .eq('id', accountId)
      .maybeSingle();
    userId = acct?.owner_user_id as string | undefined;
  }
  if (!userId) return null;

  const { data: inserted, error } = await admin
    .from('custom_fields')
    .insert({
      account_id: accountId,
      user_id: userId,
      field_name: AUTO_FOLLOWUP_FIELD_NAME,
      field_type: 'json',
    })
    .select('id')
    .maybeSingle();

  if (error || !inserted?.id) {
    const { data: retry } = await admin
      .from('custom_fields')
      .select('id')
      .eq('account_id', accountId)
      .eq('field_name', AUTO_FOLLOWUP_FIELD_NAME)
      .maybeSingle();
    return (retry?.id as string) ?? null;
  }

  return inserted.id as string;
}

export async function loadAutoFollowupMap(
  admin: SupabaseClient,
  accountId: string,
  contactIds: string[],
): Promise<Map<string, AutoFollowupConfig>> {
  const map = new Map<string, AutoFollowupConfig>();
  if (contactIds.length === 0) return map;

  const { data: field } = await admin
    .from('custom_fields')
    .select('id')
    .eq('account_id', accountId)
    .eq('field_name', AUTO_FOLLOWUP_FIELD_NAME)
    .maybeSingle();

  if (!field?.id) return map;

  const { data: rows } = await admin
    .from('contact_custom_values')
    .select('contact_id, value')
    .eq('custom_field_id', field.id)
    .in('contact_id', contactIds);

  for (const row of rows || []) {
    const cfg = parseConfig(row.value as string | null);
    if (cfg) {
      map.set(row.contact_id as string, cfg);
    }
  }
  return map;
}

export async function saveAutoFollowupConfig(
  admin: SupabaseClient,
  accountId: string,
  contactId: string,
  config: AutoFollowupConfig,
  actingUserId?: string,
): Promise<AutoFollowupConfig> {
  const fieldId = await getOrCreateAutoFollowupFieldId(
    admin,
    accountId,
    actingUserId,
  );
  if (!fieldId) {
    throw new Error('Could not initialize auto follow-up storage');
  }

  const serialized = JSON.stringify(config);
  const { data: existing } = await admin
    .from('contact_custom_values')
    .select('id')
    .eq('contact_id', contactId)
    .eq('custom_field_id', fieldId)
    .maybeSingle();

  if (existing?.id) {
    const { error } = await admin
      .from('contact_custom_values')
      .update({ value: serialized })
      .eq('id', existing.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await admin
      .from('contact_custom_values')
      .insert({
        contact_id: contactId,
        custom_field_id: fieldId,
        value: serialized,
      });
    if (error) throw new Error(error.message);
  }

  return config;
}

async function craftFollowupText(
  admin: SupabaseClient,
  accountId: string,
  conversationId: string,
  contactName: string,
): Promise<string> {
  const { data: leadLog } = await admin
    .from('meta_lead_logs')
    .select('full_name, college, course, city, campaign_name')
    .eq('account_id', accountId)
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const firstName =
    (leadLog?.full_name || contactName || 'there').trim().split(/\s+/)[0] ||
    'there';

  const config = await loadAiConfig(admin, accountId).catch(() => null);
  if (config?.apiKey) {
    try {
      const history = await buildConversationContext(admin, conversationId);
      const knowledge = await retrieveKnowledge(
        admin,
        accountId,
        config,
        'follow up admissions course details next steps',
      ).catch(() => []);

      const leadHint = leadLog
        ? `Student context: Name=${leadLog.full_name}, Course=${leadLog.course || 'N/A'}, College=${leadLog.college || 'N/A'}, City=${leadLog.city || 'N/A'}.`
        : '';

      const basePrompt = buildSystemPrompt({
        userPrompt: config.systemPrompt || '',
        mode: 'auto_reply',
        knowledge,
      });

      const systemPrompt = `${basePrompt}

Task: Write a warm, concise, natural WhatsApp follow-up message (2-3 sentences max) to re-engage ${firstName}. ${leadHint}
Do not include placeholders like [Name] or subject lines. Just output the exact WhatsApp message to send.`;

      const result = await generateReply({
        config,
        systemPrompt,
        messages:
          history.length > 0
            ? history
            : [
                {
                  role: 'user',
                  content: `Please write a friendly WhatsApp follow-up for ${firstName}.`,
                },
              ],
      });

      const cleaned = result.text?.trim();
      if (cleaned) return cleaned;
    } catch (err) {
      console.warn('[auto-followup] AI generation failed, using fallback:', err);
    }
  }

  const courseNote = leadLog?.course ? ` regarding ${leadLog.course}` : '';
  return `Hi ${firstName}, just checking in${courseNote}! Let us know if you have any questions or would like to schedule a quick call with our counselor.`;
}

export async function generateAndSendConversationFollowup(args: {
  admin: SupabaseClient;
  accountId: string;
  conversationId: string;
  actingUserId: string;
}): Promise<{
  message: Message | null;
  text: string;
  channel: 'agent_qr' | 'cloud_api';
}> {
  const { admin, accountId, conversationId, actingUserId } = args;

  const { data: conv, error: convErr } = await admin
    .from('conversations')
    .select('id, contact_id, assigned_agent_id, contact:contacts(id, name, phone)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle();

  if (convErr || !conv) {
    throw new Error('Conversation not found');
  }

  const contact = (Array.isArray(conv.contact)
    ? conv.contact[0]
    : conv.contact) as { id: string; name?: string; phone?: string } | null;
  const contactName = contact?.name || contact?.phone || 'there';

  const text = await craftFollowupText(
    admin,
    accountId,
    conversationId,
    contactName,
  );

  // Prefer the assigned agent's or acting user's WhatsApp QR (matching /api/whatsapp/send)
  const preferredAgentId =
    (conv.assigned_agent_id as string | null) || actingUserId;
  const [preferredQr, actingQr, bridgeCfg] = await Promise.all([
    loadAgentQrSession(admin, accountId, preferredAgentId).catch(() => null),
    preferredAgentId !== actingUserId
      ? loadAgentQrSession(admin, accountId, actingUserId).catch(() => null)
      : Promise.resolve(null),
    loadBridgeConfig(admin, accountId).catch(() => null),
  ]);

  const activeQr =
    preferredQr?.status === 'connected'
      ? preferredQr
      : actingQr?.status === 'connected'
        ? actingQr
        : preferredQr || actingQr;

  const shouldTryQr =
    activeQr?.preferredChannel !== 'cloud_api' &&
    (activeQr?.status === 'connected' || Boolean(bridgeCfg?.bridgeUrl));

  let qrError: unknown = null;
  if (shouldTryQr) {
    const qrSenderId =
      activeQr?.userId || preferredAgentId || actingUserId;
    try {
      const result = await sendAgentQrMessageToConversation(
        admin,
        accountId,
        qrSenderId,
        {
          conversationId,
          messageType: 'text',
          contentText: text,
          senderId: qrSenderId,
        },
      );

      const { data: latestMsg } = await admin
        .from('messages')
        .select('*')
        .eq('id', result.messageId)
        .maybeSingle();

      return {
        message: (latestMsg as Message) ?? null,
        text,
        channel: 'agent_qr',
      };
    } catch (err) {
      qrError = err;
      console.warn('[auto-followup] QR send failed, checking Cloud API fallback:', err);
    }
  }

  // Fallback to Workspace Cloud API
  const creds = await loadAccountMetaCredentials(admin, accountId).catch(
    () => null,
  );
  if (!creds) {
    if (qrError instanceof Error) {
      throw qrError;
    }
    throw new SendMessageError(
      'NOT_CONFIGURED',
      'No connected WhatsApp QR or Cloud API found. Please scan your WhatsApp QR first.',
      400,
    );
  }

  const sent = await sendMessageToConversation(admin, accountId, {
    conversationId,
    messageType: 'text',
    contentText: text,
    senderId: actingUserId,
  });

  const { data: latestMsg } = await admin
    .from('messages')
    .select('*')
    .eq('id', sent.messageId)
    .maybeSingle();

  return {
    message: (latestMsg as Message) ?? null,
    text,
    channel: 'cloud_api',
  };
}

export async function processDueAutoFollowups(
  admin: SupabaseClient,
): Promise<number> {
  const { data: fields } = await admin
    .from('custom_fields')
    .select('id, account_id')
    .eq('field_name', AUTO_FOLLOWUP_FIELD_NAME);

  if (!fields || fields.length === 0) return 0;

  const now = Date.now();
  let sentCount = 0;

  for (const field of fields) {
    const accountId = field.account_id as string;
    const { data: values } = await admin
      .from('contact_custom_values')
      .select('id, contact_id, value')
      .eq('custom_field_id', field.id);

    for (const row of values || []) {
      const cfg = parseConfig(row.value as string | null);
      if (!cfg?.enabled || !cfg.nextRunAt) continue;
      if (new Date(cfg.nextRunAt).getTime() > now) continue;

      const { data: conv } = await admin
        .from('conversations')
        .select('id, assigned_agent_id, status, last_inbound_at')
        .eq('account_id', accountId)
        .eq('contact_id', row.contact_id as string)
        .neq('status', 'closed')
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();

      if (!conv?.id) continue;

      // If customer replied after lastSentAt, reschedule from their reply instead of double-messaging
      if (
        cfg.lastSentAt &&
        conv.last_inbound_at &&
        new Date(conv.last_inbound_at as string).getTime() >
          new Date(cfg.lastSentAt).getTime()
      ) {
        const nextIso = new Date(
          new Date(conv.last_inbound_at as string).getTime() +
            cfg.intervalHours * 3600_000,
        ).toISOString();
        await saveAutoFollowupConfig(admin, accountId, row.contact_id as string, {
          ...cfg,
          nextRunAt: nextIso,
        });
        continue;
      }

      const { data: acct } = await admin
        .from('accounts')
        .select('owner_user_id')
        .eq('id', accountId)
        .maybeSingle();

      const actingUserId =
        (conv.assigned_agent_id as string | null) ||
        (acct?.owner_user_id as string | undefined);
      if (!actingUserId) continue;

      try {
        await generateAndSendConversationFollowup({
          admin,
          accountId,
          conversationId: conv.id as string,
          actingUserId,
        });
        const nowIso = new Date().toISOString();
        const nextIso = new Date(
          Date.now() + cfg.intervalHours * 3600_000,
        ).toISOString();
        await saveAutoFollowupConfig(admin, accountId, row.contact_id as string, {
          ...cfg,
          lastSentAt: nowIso,
          nextRunAt: nextIso,
        });
        sentCount++;
      } catch (err) {
        console.warn('[auto-followup cron] skipped conversation:', conv.id, err);
      }
    }
  }

  return sentCount;
}
