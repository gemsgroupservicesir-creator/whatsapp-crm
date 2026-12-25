import crypto from 'crypto';
import { after, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply';
import { findOrCreateContact } from '@/lib/api/v1/contacts';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { reopenClosedConversation } from '@/lib/conversations/reopen';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';
import {
  loadBridgeConfig,
  parseAgentSessionId,
  phoneFromBridgeJid,
  saveAgentQrSession,
  timingSafeSecretEquals,
  type AgentQrStatus,
} from '@/lib/whatsapp/agent-qr';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CHAT_MEDIA_BUCKET = 'chat-media';

type BridgeContentType = 'text' | 'image' | 'video' | 'audio' | 'document';

interface NormalizedBridgeMessageEvent {
  event: 'message.upsert' | 'message.status' | 'session.status' | 'ignored';
  sessionId: string;
  status?: AgentQrStatus;
  messageId?: string;
  deliveryStatus?: 'sent' | 'delivered' | 'read';
  phoneNumber?: string | null;
  pushName?: string | null;
  jid?: string | null;
  pairingCode?: string | null;
  pairingPhone?: string | null;
  lastError?: string | null;
  message?: {
    messageId: string;
    fromMe: boolean;
    remotePhone: string;
    remoteName?: string | null;
    messageType: BridgeContentType;
    contentText?: string | null;
    mediaBase64?: string | null;
    mediaMimeType?: string | null;
    filename?: string | null;
    timestampIso: string;
  };
}

function normalizeIncomingPayload(
  raw: Record<string, unknown>
): NormalizedBridgeMessageEvent {
  // 1. Native wa-bridge format
  if (raw.event === 'session.status' && typeof raw.sessionId === 'string') {
    return {
      event: 'session.status',
      sessionId: raw.sessionId,
      status: (raw.status as AgentQrStatus) || 'disconnected',
      phoneNumber: typeof raw.phoneNumber === 'string' ? raw.phoneNumber : null,
      pushName: typeof raw.pushName === 'string' ? raw.pushName : null,
      jid: typeof raw.jid === 'string' ? raw.jid : null,
      pairingCode: typeof raw.pairingCode === 'string' ? raw.pairingCode : null,
      pairingPhone: typeof raw.pairingPhone === 'string' ? raw.pairingPhone : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    };
  }

  if (
    raw.event === 'message.status' &&
    typeof raw.sessionId === 'string' &&
    typeof raw.messageId === 'string'
  ) {
    const s = raw.status;
    if (s === 'sent' || s === 'delivered' || s === 'read') {
      return {
        event: 'message.status',
        sessionId: raw.sessionId,
        messageId: raw.messageId,
        deliveryStatus: s,
      };
    }
    return { event: 'ignored', sessionId: raw.sessionId };
  }

  if (raw.event === 'message.upsert' && typeof raw.sessionId === 'string') {
    const remotePhoneRaw =
      (typeof raw.remotePhone === 'string' && raw.remotePhone) ||
      phoneFromBridgeJid(typeof raw.remoteJid === 'string' ? raw.remoteJid : '') ||
      '';
    const messageType: BridgeContentType =
      raw.messageType === 'image' ||
      raw.messageType === 'video' ||
      raw.messageType === 'audio' ||
      raw.messageType === 'document'
        ? raw.messageType
        : 'text';

    return {
      event: 'message.upsert',
      sessionId: raw.sessionId,
      message: {
        messageId:
          (typeof raw.messageId === 'string' && raw.messageId) ||
          `qr_${crypto.randomUUID()}`,
        fromMe: Boolean(raw.fromMe),
        remotePhone: sanitizePhoneForMeta(remotePhoneRaw),
        remoteName: typeof raw.remoteName === 'string' ? raw.remoteName : null,
        messageType,
        contentText: typeof raw.contentText === 'string' ? raw.contentText : null,
        mediaBase64: typeof raw.mediaBase64 === 'string' ? raw.mediaBase64 : null,
        mediaMimeType:
          typeof raw.mediaMimeType === 'string' ? raw.mediaMimeType : null,
        filename: typeof raw.filename === 'string' ? raw.filename : null,
        timestampIso:
          typeof raw.timestamp === 'string'
            ? raw.timestamp
            : new Date().toISOString(),
      },
    };
  }

  // 2. WAHA format fallback (`{ event: "message"|"message.any"|"session.status", session, payload }`)
  if (typeof raw.session === 'string' && typeof raw.event === 'string') {
    const payload = (raw.payload || {}) as Record<string, unknown>;
    if (raw.event === 'session.status') {
      const s = String(payload.status || '').toUpperCase();
      const mapped: AgentQrStatus =
        s === 'WORKING'
          ? 'connected'
          : s === 'SCAN_QR_CODE'
            ? 'qr_ready'
            : s === 'STARTING'
              ? 'connecting'
              : s === 'FAILED'
                ? 'error'
                : 'disconnected';
      return {
        event: 'session.status',
        sessionId: raw.session,
        status: mapped,
      };
    }

    if (raw.event === 'message' || raw.event === 'message.any') {
      const fromMe = Boolean(payload.fromMe);
      const chatJid = String(
        (fromMe ? payload.to : payload.from) || payload.from || ''
      );
      if (chatJid.includes('@g.us') || chatJid.includes('status@broadcast')) {
        return { event: 'ignored', sessionId: raw.session };
      }
      const digits = sanitizePhoneForMeta(chatJid.split('@')[0] || '');
      const body = typeof payload.body === 'string' ? payload.body : null;
      return {
        event: 'message.upsert',
        sessionId: raw.session,
        message: {
          messageId: String(payload.id || `waha_${crypto.randomUUID()}`),
          fromMe,
          remotePhone: digits,
          remoteName:
            typeof (payload._data as { notifyName?: unknown } | undefined)?.notifyName === 'string'
              ? ((payload._data as { notifyName: string }).notifyName)
              : null,
          messageType: 'text',
          contentText: body,
          timestampIso: new Date().toISOString(),
        },
      };
    }
  }

  return {
    event: 'ignored',
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
  };
}

async function uploadBridgeMedia(
  admin: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  base64Data: string,
  mimeType: string | null | undefined,
  filename: string | null | undefined
): Promise<string | null> {
  try {
    const buffer = Buffer.from(base64Data, 'base64');
    if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) return null;

    const cleanMime = (mimeType || 'application/octet-stream').split(';')[0].trim();
    const extMap: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'video/mp4': 'mp4',
      'audio/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'application/pdf': 'pdf',
    };
    const ext =
      extMap[cleanMime] ||
      (filename?.includes('.') ? filename.split('.').pop() : null) ||
      'bin';
    const path = `${accountId}/qr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;

    const { error: uploadErr } = await admin.storage
      .from(CHAT_MEDIA_BUCKET)
      .upload(path, buffer, {
        contentType: cleanMime,
        upsert: false,
      });

    if (uploadErr) return null;

    const { data: pub } = admin.storage
      .from(CHAT_MEDIA_BUCKET)
      .getPublicUrl(path);
    return pub?.publicUrl ?? null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const normalized = normalizeIncomingPayload(rawBody as Record<string, unknown>);
    if (!normalized.sessionId) {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const parsed = parseAgentSessionId(normalized.sessionId);
    if (!parsed) {
      return NextResponse.json({ ok: true, ignored: 'unknown_session_format' });
    }

    const { accountId, userId: agentUserId } = parsed;
    const admin = supabaseAdmin();

    const cfg = await loadBridgeConfig(admin, accountId);
    if (!cfg) {
      return NextResponse.json({ error: 'Bridge not configured' }, { status: 403 });
    }

    const providedKey =
      request.headers.get('x-bridge-key') ||
      request.headers.get('apikey') ||
      request.headers.get('x-api-key') ||
      (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();

    if (!timingSafeSecretEquals(providedKey, cfg.apiKey)) {
      return NextResponse.json({ error: 'Invalid bridge credentials' }, { status: 401 });
    }

    if (normalized.event === 'ignored') {
      return NextResponse.json({ ok: true, ignored: true });
    }

    if (normalized.event === 'session.status') {
      const shouldClearPairing =
        normalized.status === 'connected' || normalized.status === 'disconnected';
      await saveAgentQrSession(admin, accountId, agentUserId, {
        status: normalized.status || 'disconnected',
        phoneNumber:
          normalized.status === 'disconnected'
            ? null
            : (normalized.phoneNumber ?? undefined),
        pushName:
          normalized.status === 'disconnected'
            ? null
            : (normalized.pushName ?? undefined),
        jid:
          normalized.status === 'disconnected'
            ? null
            : (normalized.jid ?? undefined),
        pairingCode: shouldClearPairing
          ? null
          : (normalized.pairingCode ?? undefined),
        pairingPhone: shouldClearPairing
          ? null
          : (normalized.pairingPhone ?? undefined),
        lastError: normalized.lastError ?? null,
        connectedAt:
          normalized.status === 'connected' ? new Date().toISOString() : undefined,
      });
      return NextResponse.json({ ok: true, event: 'session.status' });
    }

    if (normalized.event === 'message.status' && normalized.messageId && normalized.deliveryStatus) {
      await admin
        .from('messages')
        .update({ status: normalized.deliveryStatus })
        .eq('message_id', normalized.messageId);
      return NextResponse.json({ ok: true, event: 'message.status' });
    }

    // message.upsert
    const msg = normalized.message;
    if (!msg || !msg.remotePhone || !isValidE164(msg.remotePhone)) {
      return NextResponse.json({ ok: true, skipped: 'invalid_phone' });
    }

    const e164Phone = `+${msg.remotePhone}`;
    const contactRes = await findOrCreateContact(admin, accountId, agentUserId, {
      phone: e164Phone,
      name: !msg.fromMe && msg.remoteName ? msg.remoteName : undefined,
    });

    // Update contact name if blank/phone-only and customer sent pushName
    if (!msg.fromMe && msg.remoteName && !contactRes.created) {
      const { data: currentContact } = await admin
        .from('contacts')
        .select('id, name, phone')
        .eq('id', contactRes.id)
        .maybeSingle();
      if (
        currentContact &&
        (!currentContact.name ||
          currentContact.name === currentContact.phone ||
          currentContact.name === msg.remotePhone)
      ) {
        await admin
          .from('contacts')
          .update({ name: msg.remoteName })
          .eq('id', currentContact.id);
      }
    }

    // Look up latest lead for this contact to validate ownership/linking
    const { data: matchingLead } = await admin
      .from('meta_lead_logs')
      .select('id, assigned_to, conversation_id')
      .eq('account_id', accountId)
      .eq('contact_id', contactRes.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    // Resolve or create conversation
    let conversation: {
      id: string;
      status: string;
      unread_count: number;
      assigned_agent_id: string | null;
    } | null = null;

    const { data: existingConv } = await admin
      .from('conversations')
      .select('id, status, unread_count, assigned_agent_id')
      .eq('account_id', accountId)
      .eq('contact_id', contactRes.id)
      .maybeSingle();

    if (existingConv) {
      if (
        existingConv.assigned_agent_id &&
        existingConv.assigned_agent_id !== agentUserId &&
        matchingLead?.assigned_to !== agentUserId
      ) {
        const { data: senderProfile } = await admin
          .from('profiles')
          .select('account_role')
          .eq('account_id', accountId)
          .eq('user_id', agentUserId)
          .maybeSingle();
        const isAdminSender =
          senderProfile?.account_role === 'owner' ||
          senderProfile?.account_role === 'admin';
        if (!isAdminSender) {
          return NextResponse.json({
            ok: true,
            skipped: 'owned_by_other_agent',
            conversationId: existingConv.id,
          });
        }
      }
      conversation = existingConv;
    } else {
      const { data: newConv, error: convInsErr } = await admin
        .from('conversations')
        .insert({
          account_id: accountId,
          user_id: agentUserId,
          contact_id: contactRes.id,
          status: 'open',
          assigned_agent_id: agentUserId,
          unread_count: 0,
        })
        .select('id, status, unread_count, assigned_agent_id')
        .single();

      if (convInsErr) {
        if (isUniqueViolation(convInsErr)) {
          const { data: raced } = await admin
            .from('conversations')
            .select('id, status, unread_count, assigned_agent_id')
            .eq('account_id', accountId)
            .eq('contact_id', contactRes.id)
            .maybeSingle();
          conversation = raced;
        }
      } else {
        conversation = newConv;
      }
    }

    if (!conversation) {
      return NextResponse.json(
        { error: 'Failed to resolve conversation' },
        { status: 500 }
      );
    }

    // Deduplicate echoes of messages sent directly via Inbox or replayed webhooks
    const { data: existingMsg } = await admin
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('message_id', msg.messageId)
      .maybeSingle();

    if (existingMsg?.id) {
      return NextResponse.json({ ok: true, deduplicated: true });
    }

    if (!msg.fromMe) {
      await reopenClosedConversation(admin, conversation);
    }

    let mediaUrl: string | null = null;
    if (msg.mediaBase64) {
      mediaUrl = await uploadBridgeMedia(
        admin,
        accountId,
        msg.mediaBase64,
        msg.mediaMimeType,
        msg.filename
      );
    }

    const persistedText =
      msg.contentText ||
      (msg.messageType === 'document' && msg.filename
        ? msg.filename
        : msg.messageType !== 'text'
          ? `[${msg.messageType}]`
          : null);

    const { error: msgInsertErr } = await admin.from('messages').insert({
      conversation_id: conversation.id,
      sender_type: msg.fromMe ? 'agent' : 'customer',
      sender_id: msg.fromMe ? agentUserId : null,
      content_type: msg.messageType,
      content_text: persistedText,
      media_url: mediaUrl,
      message_id: msg.messageId,
      status: msg.fromMe ? 'sent' : 'delivered',
      created_at: msg.timestampIso,
    });

    if (msgInsertErr) {
      console.error('[bridge/webhook] Failed inserting message:', msgInsertErr);
      return NextResponse.json(
        { error: msgInsertErr.message },
        { status: 500 }
      );
    }

    const convPatch: Record<string, unknown> = {
      last_message_text: persistedText || `[${msg.messageType}]`,
      last_message_at: msg.timestampIso,
      updated_at: new Date().toISOString(),
    };
    if (!msg.fromMe) {
      convPatch.unread_count = (conversation.unread_count || 0) + 1;
      convPatch.last_inbound_at = msg.timestampIso;
    } else {
      convPatch.last_reply_at = msg.timestampIso;
      convPatch.unread_count = 0;
    }

    if (!conversation.assigned_agent_id) {
      convPatch.assigned_agent_id = matchingLead?.assigned_to || agentUserId;
    } else if (matchingLead?.assigned_to === agentUserId) {
      convPatch.assigned_agent_id = agentUserId;
    }

    await admin
      .from('conversations')
      .update(convPatch)
      .eq('id', conversation.id);

    if (matchingLead && !matchingLead.conversation_id) {
      await admin
        .from('meta_lead_logs')
        .update({ conversation_id: conversation.id })
        .eq('id', matchingLead.id);
    }

    if (!msg.fromMe && persistedText) {
      const convId = conversation.id;
      const contactId = contactRes.id;
      const runAiReply = () =>
        dispatchInboundToAiReply({
          accountId,
          conversationId: convId,
          contactId,
          configOwnerUserId: agentUserId,
          inboundMessageId: msg.messageId,
          channel: 'agent_qr',
          agentUserId,
        });
      try {
        after(runAiReply);
      } catch {
        void runAiReply();
      }
    }

    return NextResponse.json({
      ok: true,
      conversationId: conversation.id,
      contactId: contactRes.id,
    });
  } catch (error) {
    console.error('[bridge/webhook] Unexpected error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
