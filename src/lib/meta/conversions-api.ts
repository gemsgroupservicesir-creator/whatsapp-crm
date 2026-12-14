import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';

export const META_CAPI_FIELD_NAME = '__meta_capi_config__';
const META_GRAPH_VERSION = 'v21.0';

export interface MetaCapiConfig {
  enabled: boolean;
  datasetId: string;
  accessToken: string;
  testEventCode?: string;
  sendOnLeadCreated: boolean;
  sendOnStatusChange: boolean;
  defaultCurrency: string;
  defaultConversionValue: number;
  updatedAt?: string;
}

export interface StoredMetaCapiConfig {
  enabled: boolean;
  datasetId: string;
  encryptedAccessToken: string;
  testEventCode?: string;
  sendOnLeadCreated: boolean;
  sendOnStatusChange: boolean;
  defaultCurrency: string;
  defaultConversionValue: number;
  updatedAt?: string;
}

export interface MetaConversionEventInput {
  eventName: string;
  eventId?: string;
  eventTime?: number;
  email?: string | null;
  phone?: string | null;
  fullName?: string | null;
  city?: string | null;
  leadgenId?: string | null;
  ctwaClid?: string | null;
  value?: number;
  currency?: string;
  customData?: Record<string, unknown>;
  testEventCode?: string;
}

export interface MetaConversionResult {
  success: boolean;
  skipped?: boolean;
  eventsReceived?: number;
  fbtraceId?: string;
  eventId?: string;
  eventName?: string;
  error?: string;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function normalizeEmailForCapi(email?: string | null): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  return normalized.includes('@') ? normalized : null;
}

export function normalizePhoneForCapi(phone?: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 ? digits : null;
}

export function splitNameForCapi(fullName?: string | null): { fn: string | null; ln: string | null } {
  if (!fullName) return { fn: null, ln: null };
  const parts = fullName.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { fn: null, ln: null };
  return {
    fn: parts[0] || null,
    ln: parts.length > 1 ? parts.slice(1).join(' ') : null,
  };
}

export function normalizeCityForCapi(city?: string | null): string | null {
  if (!city) return null;
  const cleaned = city.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return cleaned || null;
}

export function mapLeadStatusToCapiEvent(
  leadStatus: string
): { eventName: string; includeValue: boolean } | null {
  const status = leadStatus.trim().toLowerCase();
  switch (status) {
    case 'new':
      return { eventName: 'Lead', includeValue: false };
    case 'contacted':
      return { eventName: 'Contact', includeValue: false };
    case 'qualified':
    case 'interested':
    case 'counseling_done':
      return { eventName: 'QualifiedLead', includeValue: false };
    case 'enrolled':
    case 'converted':
    case 'admitted':
      return { eventName: 'Purchase', includeValue: true };
    default:
      return null;
  }
}

export function buildMetaConversionPayload(
  config: Pick<MetaCapiConfig, 'testEventCode' | 'defaultCurrency' | 'defaultConversionValue'>,
  input: MetaConversionEventInput
): Record<string, unknown> {
  const email = normalizeEmailForCapi(input.email);
  const phone = normalizePhoneForCapi(input.phone);
  const { fn, ln } = splitNameForCapi(input.fullName);
  const city = normalizeCityForCapi(input.city);
  const leadId = input.leadgenId?.trim() || null;
  const ctwaClid = input.ctwaClid?.trim() || null;

  const userData: Record<string, unknown> = {};
  if (email) userData.em = [sha256Hex(email)];
  if (phone) userData.ph = [sha256Hex(phone)];
  if (fn) userData.fn = [sha256Hex(fn)];
  if (ln) userData.ln = [sha256Hex(ln)];
  if (city) userData.ct = [sha256Hex(city)];
  if (leadId) userData.lead_id = leadId;
  if (ctwaClid) userData.ctwa_clid = ctwaClid;

  const eventId = input.eventId || `capi_${crypto.randomUUID()}`;
  const eventTime = input.eventTime || Math.floor(Date.now() / 1000);
  const currency = (input.currency || config.defaultCurrency || 'INR').toUpperCase();
  const value =
    typeof input.value === 'number'
      ? input.value
      : input.eventName === 'Purchase'
        ? Number(config.defaultConversionValue || 0)
        : undefined;

  const customData: Record<string, unknown> = {
    event_source: 'crm',
    lead_event_source: 'GEMS WhatsApp CRM',
    ...(input.customData || {}),
  };
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    customData.currency = currency;
    customData.value = value;
  }

  const eventObj: Record<string, unknown> = {
    event_name: input.eventName,
    event_time: eventTime,
    event_id: eventId,
    action_source: ctwaClid ? 'business_messaging' : 'system_generated',
    user_data: userData,
    custom_data: customData,
  };

  if (ctwaClid) {
    eventObj.messaging_channel = 'whatsapp';
  }

  const payload: Record<string, unknown> = {
    data: [eventObj],
  };

  const testCode = (input.testEventCode ?? config.testEventCode)?.trim();
  if (testCode) {
    payload.test_event_code = testCode;
  }

  return payload;
}

export async function loadMetaCapiConfig(
  admin: SupabaseClient,
  accountId: string
): Promise<MetaCapiConfig | null> {
  const { data } = await admin
    .from('custom_fields')
    .select('field_options')
    .eq('account_id', accountId)
    .eq('field_name', META_CAPI_FIELD_NAME)
    .maybeSingle();

  const raw = data?.field_options as Partial<StoredMetaCapiConfig> | null;
  if (!raw || typeof raw !== 'object' || !raw.datasetId || !raw.encryptedAccessToken) {
    return null;
  }

  let accessToken = '';
  try {
    accessToken = decrypt(raw.encryptedAccessToken);
  } catch {
    return null;
  }

  return {
    enabled: raw.enabled !== false,
    datasetId: String(raw.datasetId).trim(),
    accessToken,
    testEventCode: typeof raw.testEventCode === 'string' ? raw.testEventCode.trim() : undefined,
    sendOnLeadCreated: raw.sendOnLeadCreated !== false,
    sendOnStatusChange: raw.sendOnStatusChange !== false,
    defaultCurrency: typeof raw.defaultCurrency === 'string' && raw.defaultCurrency ? raw.defaultCurrency : 'INR',
    defaultConversionValue:
      typeof raw.defaultConversionValue === 'number' && Number.isFinite(raw.defaultConversionValue)
        ? raw.defaultConversionValue
        : 0,
    updatedAt: raw.updatedAt,
  };
}

export async function saveMetaCapiConfig(
  admin: SupabaseClient,
  accountId: string,
  userId: string,
  input: {
    enabled: boolean;
    datasetId: string;
    accessToken?: string;
    testEventCode?: string;
    sendOnLeadCreated: boolean;
    sendOnStatusChange: boolean;
    defaultCurrency: string;
    defaultConversionValue: number;
  }
): Promise<MetaCapiConfig> {
  const { data: existing } = await admin
    .from('custom_fields')
    .select('id, field_options')
    .eq('account_id', accountId)
    .eq('field_name', META_CAPI_FIELD_NAME)
    .maybeSingle();

  const prev = existing?.field_options as Partial<StoredMetaCapiConfig> | null;
  const trimmedToken = input.accessToken?.trim();
  const encryptedAccessToken = trimmedToken
    ? encrypt(trimmedToken)
    : prev?.encryptedAccessToken || '';

  if (!encryptedAccessToken) {
    throw new Error('Conversions API Access Token is required');
  }

  const stored: StoredMetaCapiConfig = {
    enabled: Boolean(input.enabled),
    datasetId: input.datasetId.trim(),
    encryptedAccessToken,
    testEventCode: input.testEventCode?.trim() || undefined,
    sendOnLeadCreated: Boolean(input.sendOnLeadCreated),
    sendOnStatusChange: Boolean(input.sendOnStatusChange),
    defaultCurrency: (input.defaultCurrency || 'INR').trim().toUpperCase(),
    defaultConversionValue: Number.isFinite(input.defaultConversionValue)
      ? Math.max(0, input.defaultConversionValue)
      : 0,
    updatedAt: new Date().toISOString(),
  };

  if (existing?.id) {
    const { error } = await admin
      .from('custom_fields')
      .update({ field_options: stored })
      .eq('id', existing.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await admin.from('custom_fields').insert({
      account_id: accountId,
      user_id: userId,
      field_name: META_CAPI_FIELD_NAME,
      field_type: 'json',
      field_options: stored,
    });
    if (error) throw new Error(error.message);
  }

  return {
    ...stored,
    accessToken: trimmedToken || decrypt(encryptedAccessToken),
  };
}

export async function dispatchMetaConversionWithConfig(
  config: MetaCapiConfig,
  input: MetaConversionEventInput
): Promise<MetaConversionResult> {
  const payload = buildMetaConversionPayload(config, input);
  const eventObj = (payload.data as Array<Record<string, unknown>>)[0];
  const eventId = String(eventObj.event_id);

  try {
    const url = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(
      config.datasetId
    )}/events?access_token=${encodeURIComponent(config.accessToken)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const json = (await res.json().catch(() => ({}))) as {
      events_received?: number;
      fbtrace_id?: string;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        success: false,
        eventId,
        eventName: input.eventName,
        error: json.error?.message || `Meta CAPI error (HTTP ${res.status})`,
      };
    }

    return {
      success: true,
      eventsReceived: json.events_received ?? 1,
      fbtraceId: json.fbtrace_id,
      eventId,
      eventName: input.eventName,
    };
  } catch (err) {
    return {
      success: false,
      eventId,
      eventName: input.eventName,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendMetaConversionEvent(
  admin: SupabaseClient,
  accountId: string,
  input: MetaConversionEventInput
): Promise<MetaConversionResult> {
  const config = await loadMetaCapiConfig(admin, accountId).catch(() => null);
  if (!config || !config.enabled || !config.datasetId || !config.accessToken) {
    return { success: false, skipped: true, eventName: input.eventName };
  }
  return dispatchMetaConversionWithConfig(config, input);
}
