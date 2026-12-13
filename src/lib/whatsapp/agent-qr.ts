import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encrypt, decrypt } from '@/lib/whatsapp/encryption';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';
import {
  SendMessageError,
  validateSendMessageParams,
  type SendMessageParams,
  type SendMessageResult,
} from '@/lib/whatsapp/send-message';
import {
  resolveTemplateRow,
  templateBodyParams,
  templateContentText,
  templateHeaderMediaUrl,
} from '@/lib/whatsapp/template-body';
import { interactivePayloadPreviewText } from '@/lib/whatsapp/interactive';
import type { InteractiveMessagePayload } from '@/types';

export type BridgeProvider = 'baileys-bridge' | 'waha' | 'evolution';
export type AgentQrStatus =
  | 'disconnected'
  | 'qr_ready'
  | 'connecting'
  | 'connected'
  | 'error';
export type WhatsAppSenderMode = 'agent_qr' | 'cloud_api';

export interface StoredBridgeConfig {
  bridgeUrl: string;
  encryptedApiKey: string;
  provider: BridgeProvider;
  defaultChannel: WhatsAppSenderMode;
  updatedAt: string;
  updatedBy?: string;
}

export interface BridgeConfig extends StoredBridgeConfig {
  apiKey: string;
}

export interface AgentQrSessionRecord {
  userId: string;
  accountId: string;
  sessionId: string;
  status: AgentQrStatus;
  phoneNumber: string | null;
  pushName: string | null;
  jid: string | null;
  pairingCode?: string | null;
  pairingPhone?: string | null;
  lastPairingAt?: string | null;
  preferredChannel: WhatsAppSenderMode;
  lastQrAt: string | null;
  connectedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface LiveBridgeSessionState {
  sessionId: string;
  status: AgentQrStatus;
  qrDataUrl: string | null;
  qrText: string | null;
  pairingCode: string | null;
  pairingPhone: string | null;
  lastPairingAt: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  jid: string | null;
  lastError: string | null;
  connectedAt: string | null;
  lastQrAt: string | null;
}

export function formatPairingCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = String(raw).replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!clean) return null;
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export interface BridgeHealthResult {
  online: boolean;
  latencyMs: number;
  activeSessions?: number;
  error?: string;
}

export const BRIDGE_CONFIG_FIELD = '__wa_bridge_config__';
export const AGENT_QR_FIELD_PREFIX = '__wa_agent_session_';

const BRIDGE_FETCH_TIMEOUT_MS = 7_000;
const BRIDGE_HEALTH_TIMEOUT_MS = 3_500;

export function agentSessionFieldName(userId: string): string {
  return `${AGENT_QR_FIELD_PREFIX}${userId}__`;
}

export function normalizeBridgeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Deterministic bridge session id scoped to account + user.
 * Uses compact lowercase hex when UUIDs are passed so all providers
 * (Baileys bridge, WAHA, Evolution) accept it safely in URLs & filenames.
 */
export function makeAgentSessionId(accountId: string, userId: string): string {
  const acctSlug = accountId.toLowerCase().replace(/[^a-z0-9]/g, '');
  const userSlug = userId.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `agent_${acctSlug}_${userSlug}`;
}

function formatHexUuid(hex32: string): string | null {
  if (!/^[a-f0-9]{32}$/i.test(hex32)) return null;
  const h = hex32.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Parses `agent_<acct32hex>_<user32hex>` back into `{ accountId, userId }`.
 */
export function parseAgentSessionId(
  sessionId: string
): { accountId: string; userId: string } | null {
  const match = /^agent_([a-f0-9]{32})_([a-f0-9]{32})$/i.exec(
    (sessionId || '').trim()
  );
  if (!match) return null;
  const accountId = formatHexUuid(match[1]);
  const userId = formatHexUuid(match[2]);
  if (!accountId || !userId) return null;
  return { accountId, userId };
}

/**
 * Extracts a formatted E.164 phone number (`+<digits>`) from a WhatsApp JID
 * such as `919876543210:12@s.whatsapp.net` or raw digits.
 */
export function phoneFromBridgeJid(jidOrPhone: string | null | undefined): string | null {
  if (!jidOrPhone) return null;
  const beforeAt = jidOrPhone.split('@')[0] || '';
  const beforeColon = beforeAt.split(':')[0] || '';
  const digits = sanitizePhoneForMeta(beforeColon);
  if (!digits || !isValidE164(digits)) return null;
  return `+${digits}`;
}

export function timingSafeSecretEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function selectCustomFieldRows(
  admin: SupabaseClient,
  accountId: string,
  fieldName: string
): Promise<Array<{ id?: string; field_options: unknown }>> {
  const { data, error } = await admin
    .from('custom_fields')
    .select('id, field_options, created_at')
    .eq('account_id', accountId)
    .eq('field_name', fieldName)
    .order('created_at', { ascending: false })
    .limit(20);

  if (error) {
    throw new Error(`Database lookup error (${fieldName}): ${error.message}`);
  }

  return Array.isArray(data)
    ? (data as Array<{ id?: string; field_options: unknown }>)
    : [];
}

async function upsertCustomFieldJson(
  admin: SupabaseClient,
  accountId: string,
  ownerOrAgentUserId: string,
  fieldName: string,
  payload: unknown
): Promise<void> {
  const existingRows = await selectCustomFieldRows(admin, accountId, fieldName);

  if (existingRows.length > 0 && existingRows[0]?.id) {
    const { error: updErr } = await admin
      .from('custom_fields')
      .update({ field_options: payload })
      .eq('id', existingRows[0].id);
    if (updErr) {
      throw new Error(`Database update error (${fieldName}): ${updErr.message}`);
    }

    // Best-effort cleanup if concurrent initial writes ever left duplicate rows
    const duplicateIds = existingRows
      .slice(1)
      .map((r) => r.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (duplicateIds.length > 0) {
      await admin.from('custom_fields').delete().in('id', duplicateIds);
    }
    return;
  }

  const { error: insErr } = await admin.from('custom_fields').insert({
    account_id: accountId,
    user_id: ownerOrAgentUserId,
    field_name: fieldName,
    field_type: 'json',
    field_options: payload,
  });

  if (insErr) {
    throw new Error(`Database insert error (${fieldName}): ${insErr.message}`);
  }
}

export async function loadBridgeConfig(
  admin: SupabaseClient,
  accountId: string
): Promise<BridgeConfig | null> {
  try {
    const rows = await selectCustomFieldRows(admin, accountId, BRIDGE_CONFIG_FIELD);
    const first = rows[0];

    if (!first?.field_options || typeof first.field_options !== 'object') {
      return null;
    }

    const raw = first.field_options as Partial<StoredBridgeConfig>;
    if (!raw.bridgeUrl || !raw.encryptedApiKey) {
      return null;
    }

    let apiKey = '';
    try {
      apiKey = decrypt(raw.encryptedApiKey);
    } catch (err) {
      console.warn('[agent-qr] Failed to decrypt bridge API key:', err);
      return null;
    }

    return {
      bridgeUrl: normalizeBridgeUrl(raw.bridgeUrl),
      encryptedApiKey: raw.encryptedApiKey,
      apiKey,
      provider:
        raw.provider === 'waha' || raw.provider === 'evolution'
          ? raw.provider
          : 'baileys-bridge',
      defaultChannel: raw.defaultChannel === 'cloud_api' ? 'cloud_api' : 'agent_qr',
      updatedAt: raw.updatedAt || new Date().toISOString(),
      updatedBy: raw.updatedBy,
    };
  } catch (err) {
    console.warn('[agent-qr] Error loading bridge config:', err);
    return null;
  }
}

export async function saveBridgeConfig(
  admin: SupabaseClient,
  accountId: string,
  userId: string,
  input: {
    bridgeUrl: string;
    apiKey?: string;
    provider?: BridgeProvider;
    defaultChannel?: WhatsAppSenderMode;
  }
): Promise<BridgeConfig> {
  const bridgeUrl = normalizeBridgeUrl(input.bridgeUrl);
  if (!/^https?:\/\/.+/i.test(bridgeUrl)) {
    throw new Error('Bridge URL must start with http:// or https://');
  }

  const existing = await loadBridgeConfig(admin, accountId);
  const resolvedApiKey = input.apiKey?.trim() || existing?.apiKey;
  if (!resolvedApiKey) {
    throw new Error('Bridge API key is required');
  }

  const stored: StoredBridgeConfig = {
    bridgeUrl,
    encryptedApiKey: encrypt(resolvedApiKey),
    provider: input.provider ?? existing?.provider ?? 'baileys-bridge',
    defaultChannel: input.defaultChannel ?? existing?.defaultChannel ?? 'agent_qr',
    updatedAt: new Date().toISOString(),
    updatedBy: userId,
  };

  await upsertCustomFieldJson(admin, accountId, userId, BRIDGE_CONFIG_FIELD, stored);

  return {
    ...stored,
    apiKey: resolvedApiKey,
  };
}

export async function deleteBridgeConfig(
  admin: SupabaseClient,
  accountId: string
): Promise<void> {
  const { error } = await admin
    .from('custom_fields')
    .delete()
    .eq('account_id', accountId)
    .eq('field_name', BRIDGE_CONFIG_FIELD);

  if (error) {
    throw new Error(`Failed to remove bridge config: ${error.message}`);
  }
}

export function defaultAgentSessionRecord(
  accountId: string,
  userId: string
): AgentQrSessionRecord {
  return {
    userId,
    accountId,
    sessionId: makeAgentSessionId(accountId, userId),
    status: 'disconnected',
    phoneNumber: null,
    pushName: null,
    jid: null,
    pairingCode: null,
    pairingPhone: null,
    lastPairingAt: null,
    preferredChannel: 'agent_qr',
    lastQrAt: null,
    connectedAt: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

export async function loadAgentQrSession(
  admin: SupabaseClient,
  accountId: string,
  userId: string
): Promise<AgentQrSessionRecord | null> {
  try {
    const rows = await selectCustomFieldRows(
      admin,
      accountId,
      agentSessionFieldName(userId)
    );
    const first = rows[0];

    if (!first?.field_options || typeof first.field_options !== 'object') {
      return null;
    }

    const raw = first.field_options as Partial<AgentQrSessionRecord>;
    return {
      ...defaultAgentSessionRecord(accountId, userId),
      ...raw,
      userId,
      accountId,
      sessionId: raw.sessionId || makeAgentSessionId(accountId, userId),
    };
  } catch {
    return null;
  }
}

export async function saveAgentQrSession(
  admin: SupabaseClient,
  accountId: string,
  userId: string,
  patch: Partial<AgentQrSessionRecord>
): Promise<AgentQrSessionRecord> {
  const prev =
    (await loadAgentQrSession(admin, accountId, userId)) ??
    defaultAgentSessionRecord(accountId, userId);

  const next: AgentQrSessionRecord = {
    ...prev,
    ...patch,
    userId,
    accountId,
    sessionId: prev.sessionId || makeAgentSessionId(accountId, userId),
    updatedAt: new Date().toISOString(),
  };

  await upsertCustomFieldJson(
    admin,
    accountId,
    userId,
    agentSessionFieldName(userId),
    next
  );
  return next;
}

export async function listAccountAgentQrSessions(
  admin: SupabaseClient,
  accountId: string
): Promise<AgentQrSessionRecord[]> {
  const { data, error } = await admin
    .from('custom_fields')
    .select('user_id, field_name, field_options, created_at')
    .eq('account_id', accountId)
    .like('field_name', `${AGENT_QR_FIELD_PREFIX}%`)
    .order('created_at', { ascending: false });

  if (error || !data) return [];

  const seenUsers = new Set<string>();
  const sessions: AgentQrSessionRecord[] = [];
  for (const row of data) {
    const opts = row.field_options as Partial<AgentQrSessionRecord> | null;
    if (!opts) continue;
    const uid = opts.userId || row.user_id;
    if (seenUsers.has(uid)) continue;
    seenUsers.add(uid);
    sessions.push({
      ...defaultAgentSessionRecord(accountId, uid),
      ...opts,
      userId: uid,
      accountId,
    });
  }
  return sessions;
}

function bridgeHeaders(cfg: BridgeConfig): Record<string, string> {
  const base: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.provider === 'waha') {
    base['X-Api-Key'] = cfg.apiKey;
  } else if (cfg.provider === 'evolution') {
    base['apikey'] = cfg.apiKey;
  } else {
    base['x-bridge-key'] = cfg.apiKey;
  }
  return base;
}

async function fetchBridgeJson<T = Record<string, unknown>>(
  cfg: BridgeConfig,
  path: string,
  init: RequestInit = {},
  timeoutMs: number = BRIDGE_FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data: T; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.bridgeUrl}${path}`, {
      ...init,
      headers: {
        ...bridgeHeaders(cfg),
        ...(init.headers || {}),
      },
      signal: controller.signal,
      cache: 'no-store',
    });
    const text = await res.text();
    let data = {} as T;
    if (text) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = {} as T;
      }
    }
    return { ok: res.ok, status: res.status, data, text };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new SendMessageError(
        'bridge_timeout',
        `WhatsApp QR bridge timed out after ${Math.round(timeoutMs / 1000)}s. Check that the cloud bridge is running in Settings → WhatsApp.`,
        504
      );
    }
    if (err instanceof SendMessageError) throw err;
    throw new SendMessageError(
      'bridge_unreachable',
      'WhatsApp QR bridge is offline or unreachable. Please check your cloud bridge URL in Settings → WhatsApp.',
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBridgeHealth(
  cfg: BridgeConfig
): Promise<BridgeHealthResult> {
  const start = Date.now();
  try {
    const healthPath =
      cfg.provider === 'waha'
        ? '/api/server/status'
        : cfg.provider === 'evolution'
          ? '/'
          : '/health';
    const res = await fetchBridgeJson<{ ok?: boolean; activeSessions?: number }>(
      cfg,
      healthPath,
      { method: 'GET' },
      BRIDGE_HEALTH_TIMEOUT_MS
    );
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return {
        online: false,
        latencyMs,
        error: `Bridge responded with HTTP ${res.status}`,
      };
    }
    return {
      online: true,
      latencyMs,
      activeSessions:
        typeof res.data?.activeSessions === 'number'
          ? res.data.activeSessions
          : undefined,
    };
  } catch (err) {
    return {
      online: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Failed to reach WhatsApp bridge',
    };
  }
}

function mapProviderStatus(raw: unknown): AgentQrStatus {
  const s = String(raw || '').toLowerCase();
  if (s === 'connected' || s === 'open' || s === 'working') return 'connected';
  if (s === 'qr_ready' || s === 'scan_qr_code' || s === 'qrcode' || s === 'qr') {
    return 'qr_ready';
  }
  if (s === 'connecting' || s === 'starting' || s === 'opening') return 'connecting';
  if (s === 'error' || s === 'failed') return 'error';
  return 'disconnected';
}

function normalizeBridgeSessionPayload(
  sessionId: string,
  payload: Record<string, unknown>
): LiveBridgeSessionState {
  const jid =
    typeof payload.jid === 'string'
      ? payload.jid
      : typeof payload.me === 'object' && payload.me && typeof (payload.me as { id?: unknown }).id === 'string'
        ? ((payload.me as { id: string }).id)
        : null;

  const explicitPhone =
    typeof payload.phoneNumber === 'string' ? payload.phoneNumber : null;

  return {
    sessionId,
    status: mapProviderStatus(payload.status ?? payload.state),
    qrDataUrl:
      typeof payload.qrDataUrl === 'string'
        ? payload.qrDataUrl
        : typeof payload.base64 === 'string'
          ? payload.base64
          : null,
    qrText:
      typeof payload.qrText === 'string'
        ? payload.qrText
        : typeof payload.code === 'string'
          ? payload.code
          : null,
    pairingCode:
      typeof payload.pairingCode === 'string' ? payload.pairingCode : null,
    pairingPhone:
      typeof payload.pairingPhone === 'string' ? payload.pairingPhone : null,
    lastPairingAt:
      typeof payload.lastPairingAt === 'string' ? payload.lastPairingAt : null,
    phoneNumber: explicitPhone || phoneFromBridgeJid(jid),
    pushName:
      typeof payload.pushName === 'string'
        ? payload.pushName
        : typeof payload.me === 'object' && payload.me && typeof (payload.me as { pushName?: unknown }).pushName === 'string'
          ? ((payload.me as { pushName: string }).pushName)
          : null,
    jid,
    lastError: typeof payload.lastError === 'string' ? payload.lastError : typeof payload.error === 'string' ? payload.error : null,
    connectedAt: typeof payload.connectedAt === 'string' ? payload.connectedAt : null,
    lastQrAt: typeof payload.lastQrAt === 'string' ? payload.lastQrAt : null,
  };
}

export async function startBridgeSession(
  cfg: BridgeConfig,
  opts: {
    sessionId: string;
    webhookUrl: string;
    accountId: string;
    userId: string;
    agentName?: string;
    forceRestart?: boolean;
  }
): Promise<LiveBridgeSessionState> {
  if (cfg.provider === 'waha') {
    await fetchBridgeJson(cfg, '/api/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        name: opts.sessionId,
        config: {
          webhooks: [
            {
              url: opts.webhookUrl,
              events: ['message', 'message.any', 'session.status'],
              customHeaders: [{ name: 'x-bridge-key', value: cfg.apiKey }],
            },
          ],
        },
      }),
    });
    return getBridgeSessionStatus(cfg, opts.sessionId);
  }

  if (cfg.provider === 'evolution') {
    const created = await fetchBridgeJson<Record<string, unknown>>(
      cfg,
      '/instance/create',
      {
        method: 'POST',
        body: JSON.stringify({
          instanceName: opts.sessionId,
          qrcode: true,
          integration: 'WHATSAPP-BAILEYS',
          webhook: {
            url: opts.webhookUrl,
            headers: { 'x-bridge-key': cfg.apiKey },
            events: ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'QRCODE_UPDATED'],
          },
        }),
      }
    );
    if (created.ok) {
      const qrObj = (created.data?.qrcode ?? created.data) as Record<string, unknown>;
      return normalizeBridgeSessionPayload(opts.sessionId, {
        status: 'qr_ready',
        ...qrObj,
      });
    }
    const connect = await fetchBridgeJson<Record<string, unknown>>(
      cfg,
      `/instance/connect/${encodeURIComponent(opts.sessionId)}`,
      { method: 'GET' }
    );
    return normalizeBridgeSessionPayload(opts.sessionId, {
      status: connect.data?.base64 || connect.data?.code ? 'qr_ready' : 'connecting',
      ...connect.data,
    });
  }

  // Default: bundled baileys-bridge
  const res = await fetchBridgeJson<Record<string, unknown>>(
    cfg,
    '/sessions/start',
    {
      method: 'POST',
      body: JSON.stringify(opts),
    }
  );
  if (!res.ok) {
    throw new Error(
      (res.data?.error as string) || `Bridge failed to start QR session (HTTP ${res.status})`
    );
  }
  return normalizeBridgeSessionPayload(opts.sessionId, res.data);
}

/**
 * Generates an 8-character WhatsApp Linked Devices pairing code (OTP)
 * for an agent's phone number via wa-bridge.
 */
export async function requestBridgePairingCode(
  cfg: BridgeConfig,
  opts: {
    sessionId: string;
    phoneNumber: string;
    webhookUrl: string;
    accountId: string;
    userId: string;
    agentName?: string;
    forceRestart?: boolean;
  }
): Promise<LiveBridgeSessionState> {
  if (cfg.provider !== 'baileys-bridge') {
    throw new Error(
      'Phone OTP pairing code requires the Bundled Baileys Bridge (wa-bridge).'
    );
  }

  const res = await fetchBridgeJson<Record<string, unknown>>(
    cfg,
    '/sessions/pairing-code',
    {
      method: 'POST',
      body: JSON.stringify(opts),
    },
    22_000
  );

  if (!res.ok) {
    throw new Error(
      (res.data?.error as string) ||
        `Bridge failed to generate WhatsApp OTP pairing code (HTTP ${res.status})`
    );
  }

  return normalizeBridgeSessionPayload(opts.sessionId, res.data);
}

export async function getBridgeSessionStatus(
  cfg: BridgeConfig,
  sessionId: string
): Promise<LiveBridgeSessionState> {
  if (cfg.provider === 'waha') {
    const info = await fetchBridgeJson<Record<string, unknown>>(
      cfg,
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'GET' }
    );
    if (!info.ok) {
      return normalizeBridgeSessionPayload(sessionId, { status: 'disconnected' });
    }
    const state = normalizeBridgeSessionPayload(sessionId, info.data);
    if (state.status === 'qr_ready') {
      const qrRes = await fetchBridgeJson<Record<string, unknown>>(
        cfg,
        `/api/${encodeURIComponent(sessionId)}/auth/qr?format=raw`,
        { method: 'GET' }
      );
      if (qrRes.ok && typeof qrRes.data?.value === 'string') {
        state.qrText = qrRes.data.value;
      }
    }
    return state;
  }

  if (cfg.provider === 'evolution') {
    const res = await fetchBridgeJson<Record<string, unknown>>(
      cfg,
      `/instance/connectionState/${encodeURIComponent(sessionId)}`,
      { method: 'GET' }
    );
    const instanceObj = (res.data?.instance ?? res.data) as Record<string, unknown>;
    return normalizeBridgeSessionPayload(sessionId, instanceObj || {});
  }

  const res = await fetchBridgeJson<Record<string, unknown>>(
    cfg,
    `/sessions/${encodeURIComponent(sessionId)}/status`,
    { method: 'GET' }
  );
  if (!res.ok) {
    return normalizeBridgeSessionPayload(sessionId, { status: 'disconnected' });
  }
  return normalizeBridgeSessionPayload(sessionId, res.data);
}

export async function disconnectBridgeSession(
  cfg: BridgeConfig,
  sessionId: string
): Promise<void> {
  if (cfg.provider === 'waha') {
    await fetchBridgeJson(
      cfg,
      `/api/sessions/${encodeURIComponent(sessionId)}/logout`,
      { method: 'POST' }
    );
    return;
  }
  if (cfg.provider === 'evolution') {
    await fetchBridgeJson(
      cfg,
      `/instance/logout/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' }
    );
    return;
  }
  await fetchBridgeJson(
    cfg,
    `/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' }
  );
}

export async function sendViaBridge(
  cfg: BridgeConfig,
  opts: {
    sessionId: string;
    toPhone: string;
    messageType: 'text' | 'image' | 'video' | 'audio' | 'document';
    text?: string;
    mediaUrl?: string;
    filename?: string;
    caption?: string;
  }
): Promise<{ messageId: string; remoteJid?: string }> {
  const digits = sanitizePhoneForMeta(opts.toPhone);
  if (!digits || !isValidE164(digits)) {
    throw new SendMessageError(
      'bad_request',
      'Contact needs a valid international phone number to message via scanned WhatsApp',
      400
    );
  }

  if (cfg.provider === 'waha') {
    const chatId = `${digits}@c.us`;
    const isMedia = opts.messageType !== 'text' && opts.mediaUrl;
    const path = isMedia ? '/api/sendFile' : '/api/sendText';
    const body = isMedia
      ? {
          session: opts.sessionId,
          chatId,
          file: { url: opts.mediaUrl, filename: opts.filename },
          caption: opts.caption || opts.text || '',
        }
      : { session: opts.sessionId, chatId, text: opts.text || '' };
    const res = await fetchBridgeJson<Record<string, unknown>>(cfg, path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new SendMessageError(
        'bridge_error',
        (res.data?.error as string) || `WAHA send failed (HTTP ${res.status})`,
        502
      );
    }
    return {
      messageId:
        (typeof res.data?.id === 'string' && res.data.id) ||
        `waha_${crypto.randomUUID()}`,
      remoteJid: chatId,
    };
  }

  if (cfg.provider === 'evolution') {
    const isMedia = opts.messageType !== 'text' && opts.mediaUrl;
    const path = isMedia
      ? `/message/sendMedia/${encodeURIComponent(opts.sessionId)}`
      : `/message/sendText/${encodeURIComponent(opts.sessionId)}`;
    const body = isMedia
      ? {
          number: digits,
          mediatype: opts.messageType,
          media: opts.mediaUrl,
          caption: opts.caption || opts.text || '',
          fileName: opts.filename,
        }
      : { number: digits, text: opts.text || '' };
    const res = await fetchBridgeJson<Record<string, unknown>>(cfg, path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new SendMessageError(
        'bridge_error',
        (res.data?.message as string) || `Evolution send failed (HTTP ${res.status})`,
        502
      );
    }
    const keyObj = res.data?.key as { id?: string } | undefined;
    return {
      messageId: keyObj?.id || `evo_${crypto.randomUUID()}`,
    };
  }

  const res = await fetchBridgeJson<Record<string, unknown>>(
    cfg,
    '/messages/send',
    {
      method: 'POST',
      body: JSON.stringify({
        sessionId: opts.sessionId,
        toPhone: digits,
        messageType: opts.messageType,
        text: opts.text,
        mediaUrl: opts.mediaUrl,
        filename: opts.filename,
        caption: opts.caption,
      }),
    }
  );

  if (!res.ok) {
    const bridgeErr = typeof res.data?.error === 'string' ? res.data.error : '';
    const errMsg =
      bridgeErr ||
      (res.status === 530 || res.status === 502 || res.status === 503
        ? `WhatsApp QR bridge is offline or unreachable (HTTP ${res.status}). Deploy or reconnect the cloud bridge in Settings → WhatsApp.`
        : `WhatsApp bridge send failed (HTTP ${res.status})`);
    const status = res.status === 409 || res.status === 404 ? 400 : 502;
    throw new SendMessageError('bridge_error', errMsg, status);
  }

  return {
    messageId:
      (typeof res.data?.messageId === 'string' && res.data.messageId) ||
      `qr_${crypto.randomUUID()}`,
    remoteJid:
      typeof res.data?.remoteJid === 'string' ? res.data.remoteJid : undefined,
  };
}

function formatInteractiveAsPlainText(payload: InteractiveMessagePayload): string {
  const parts: string[] = [];
  if (typeof payload.header === 'string' && payload.header.trim()) {
    parts.push(`*${payload.header.trim()}*`);
  }
  parts.push(payload.body);
  if (payload.kind === 'buttons' && payload.buttons?.length) {
    parts.push('');
    payload.buttons.forEach((b, idx) => {
      parts.push(`${idx + 1}. ${b.title}`);
    });
  } else if (payload.kind === 'list' && payload.sections?.length) {
    let idx = 1;
    for (const sec of payload.sections) {
      if (sec.title) parts.push(`\n*${sec.title}*`);
      for (const row of sec.rows) {
        parts.push(
          `${idx}. ${row.title}${row.description ? ` - ${row.description}` : ''}`
        );
        idx++;
      }
    }
  }
  if (payload.footer) {
    parts.push(`\n_${payload.footer}_`);
  }
  return parts.join('\n').trim();
}

/**
 * Sends a CRM message using the calling agent's own scanned WhatsApp Web session
 * and persists the outbound bubble + conversation update in Supabase.
 */
export async function sendAgentQrMessageToConversation(
  admin: SupabaseClient,
  accountId: string,
  agentUserId: string,
  params: SendMessageParams
): Promise<SendMessageResult> {
  const {
    conversationId,
    messageType,
    contentText,
    mediaUrl,
    filename,
    templateName,
    templateLanguage,
    senderId,
    templateParams,
    templateMessageParams,
    interactivePayload,
    replyToMessageId,
  } = params;

  if (!conversationId) {
    throw new SendMessageError('bad_request', 'conversation_id is required', 400);
  }

  validateSendMessageParams({
    messageType,
    contentText,
    mediaUrl,
    templateName,
    interactivePayload,
  });

  const cfg = await loadBridgeConfig(admin, accountId);
  if (!cfg) {
    throw new SendMessageError(
      'bridge_not_configured',
      'WhatsApp QR Bridge is not configured yet. Ask your workspace admin to configure Settings → WhatsApp.',
      400
    );
  }

  const sessionId = makeAgentSessionId(accountId, agentUserId);
  const storedSession = await loadAgentQrSession(admin, accountId, agentUserId);
  if (storedSession?.status !== 'connected') {
    const live = await getBridgeSessionStatus(cfg, sessionId).catch(() => null);
    if (!live || live.status !== 'connected') {
      throw new SendMessageError(
        'agent_whatsapp_not_connected',
        'Your personal WhatsApp is not connected yet. Click "Scan My WhatsApp" in Inbox to link your phone.',
        400
      );
    }
    await saveAgentQrSession(admin, accountId, agentUserId, {
      status: live.status,
      phoneNumber: live.phoneNumber,
      pushName: live.pushName,
      jid: live.jid,
      connectedAt: live.connectedAt || new Date().toISOString(),
      lastError: null,
    });
  }

  const { data: conversation, error: convError } = await admin
    .from('conversations')
    .select('*, contact:contacts(*)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .single();

  if (convError || !conversation) {
    throw new SendMessageError('not_found', 'Conversation not found', 404);
  }

  const contact = conversation.contact as { id: string; phone?: string | null } | null;
  const digits = sanitizePhoneForMeta(contact?.phone || '');
  if (!digits || !isValidE164(digits)) {
    throw new SendMessageError(
      'bad_request',
      contact?.phone
        ? 'Invalid contact phone number format'
        : 'Contact has no phone number for scanned WhatsApp sending',
      400
    );
  }

  let resolvedText = contentText ?? '';
  let resolvedMediaUrl = mediaUrl || null;
  let bridgeMessageType: 'text' | 'image' | 'video' | 'audio' | 'document' = 'text';

  if (messageType === 'template' && templateName) {
    const resolved = await resolveTemplateRow(
      admin,
      accountId,
      templateName,
      templateLanguage
    );
    resolvedText =
      templateContentText(
        resolved.row,
        templateBodyParams(templateParams, templateMessageParams),
        contentText
      ) ?? '';
    const headerMedia = templateHeaderMediaUrl(resolved.row, templateMessageParams);
    if (headerMedia && !resolvedMediaUrl) {
      resolvedMediaUrl = headerMedia;
    }
    if (!resolvedText && !resolvedMediaUrl) {
      throw new SendMessageError(
        'bad_request',
        'Template message body is empty',
        400
      );
    }
    bridgeMessageType = resolvedMediaUrl ? 'image' : 'text';
  } else if (messageType === 'interactive' && interactivePayload) {
    resolvedText = formatInteractiveAsPlainText(interactivePayload);
    bridgeMessageType = 'text';
  } else if (
    messageType === 'image' ||
    messageType === 'video' ||
    messageType === 'audio' ||
    messageType === 'document'
  ) {
    bridgeMessageType = messageType;
  }

  const sent = await sendViaBridge(cfg, {
    sessionId,
    toPhone: digits,
    messageType: bridgeMessageType,
    text: resolvedText,
    mediaUrl: resolvedMediaUrl || undefined,
    filename: filename || undefined,
    caption:
      bridgeMessageType === 'document'
        ? (contentText ?? filename ?? undefined)
        : bridgeMessageType === 'audio'
          ? undefined
          : resolvedText,
  });

  const persistedText =
    messageType === 'interactive'
      ? interactivePayload!.body
      : resolvedText || null;

  const { data: messageRecord, error: msgError } = await admin
    .from('messages')
    .insert({
      conversation_id: conversationId,
      sender_type: 'agent',
      sender_id: senderId ?? agentUserId,
      content_type: messageType,
      content_text: persistedText,
      media_url: resolvedMediaUrl,
      template_name: templateName || null,
      interactive_payload:
        messageType === 'interactive' ? interactivePayload : null,
      message_id: sent.messageId,
      status: 'sent',
      reply_to_message_id: replyToMessageId || null,
    })
    .select()
    .single();

  if (msgError) {
    console.error('[agent-qr] Failed to persist sent message:', msgError);
    throw new SendMessageError(
      'db_error',
      `Message sent via your WhatsApp but failed to save to DB: ${msgError.message}`,
      500
    );
  }

  const lastMessageText =
    messageType === 'interactive'
      ? interactivePayloadPreviewText(interactivePayload!)
      : persistedText || `[${messageType}]`;

  const convUpdate: Record<string, unknown> = {
    last_message_text: lastMessageText,
    last_message_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (!conversation.assigned_agent_id) {
    convUpdate.assigned_agent_id = agentUserId;
  }

  await admin.from('conversations').update(convUpdate).eq('id', conversationId);

  try {
    await admin
      .from('flow_runs')
      .update({
        status: 'paused_by_agent',
        ended_at: new Date().toISOString(),
        end_reason: 'agent_replied',
      })
      .eq('account_id', accountId)
      .eq('contact_id', contact!.id)
      .eq('status', 'active');
  } catch {
    // Best-effort pause of active automated flows
  }

  return {
    messageId: messageRecord.id,
    whatsappMessageId: sent.messageId,
  };
}
