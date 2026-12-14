import { describe, it, expect, vi } from 'vitest';
import {
  buildMetaConversionPayload,
  dispatchMetaConversionWithConfig,
  mapLeadStatusToCapiEvent,
  sha256Hex,
} from './conversions-api';

describe('Meta Conversions API (CAPI)', () => {
  it('normalizes and SHA-256 hashes PII fields and includes lead_id / ctwa_clid', () => {
    const payload = buildMetaConversionPayload(
      {
        testEventCode: 'TEST999',
        defaultCurrency: 'INR',
        defaultConversionValue: 5000,
      },
      {
        eventName: 'Purchase',
        eventId: 'evt-1',
        eventTime: 1700000000,
        email: '  Student@Example.COM ',
        phone: '+977 980-123-4567',
        fullName: 'Aarav Kumar Sharma',
        city: 'Kathmandu',
        leadgenId: 'lead-123',
        ctwaClid: 'ctwa-abc',
      }
    );

    const event = (payload.data as Array<Record<string, unknown>>)[0];
    expect(payload.test_event_code).toBe('TEST999');
    expect(event.event_name).toBe('Purchase');
    expect(event.action_source).toBe('business_messaging');
    expect(event.messaging_channel).toBe('whatsapp');

    const userData = event.user_data as Record<string, unknown>;
    expect(userData.em).toEqual([sha256Hex('student@example.com')]);
    expect(userData.ph).toEqual([sha256Hex('9779801234567')]);
    expect(userData.fn).toEqual([sha256Hex('aarav')]);
    expect(userData.ln).toEqual([sha256Hex('kumar sharma')]);
    expect(userData.ct).toEqual([sha256Hex('kathmandu')]);
    expect(userData.lead_id).toBe('lead-123');
    expect(userData.ctwa_clid).toBe('ctwa-abc');

    const customData = event.custom_data as Record<string, unknown>;
    expect(customData.currency).toBe('INR');
    expect(customData.value).toBe(5000);
  });

  it('uses system_generated action_source when ctwa_clid is absent', () => {
    const payload = buildMetaConversionPayload(
      { defaultCurrency: 'INR', defaultConversionValue: 0 },
      {
        eventName: 'Lead',
        email: 'a@b.com',
      }
    );
    const event = (payload.data as Array<Record<string, unknown>>)[0];
    expect(event.action_source).toBe('system_generated');
    expect(event.messaging_channel).toBeUndefined();
  });

  it('maps CRM lead_status values to Meta CAPI event names', () => {
    expect(mapLeadStatusToCapiEvent('new')).toEqual({ eventName: 'Lead', includeValue: false });
    expect(mapLeadStatusToCapiEvent('contacted')).toEqual({ eventName: 'Contact', includeValue: false });
    expect(mapLeadStatusToCapiEvent('qualified')).toEqual({ eventName: 'QualifiedLead', includeValue: false });
    expect(mapLeadStatusToCapiEvent('enrolled')).toEqual({ eventName: 'Purchase', includeValue: true });
    expect(mapLeadStatusToCapiEvent('lost')).toBeNull();
  });

  it('dispatches event to Meta Graph API v21.0 and handles responses', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ events_received: 1, fbtrace_id: 'trace-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await dispatchMetaConversionWithConfig(
      {
        enabled: true,
        datasetId: '1234567890',
        accessToken: 'tok-abc',
        sendOnLeadCreated: true,
        sendOnStatusChange: true,
        defaultCurrency: 'INR',
        defaultConversionValue: 0,
      },
      { eventName: 'Lead', email: 'lead@test.com' }
    );

    expect(res.success).toBe(true);
    expect(res.eventsReceived).toBe(1);
    expect(res.fbtraceId).toBe('trace-1');
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('https://graph.facebook.com/v21.0/1234567890/events'),
      expect.objectContaining({ method: 'POST' })
    );

    fetchSpy.mockRestore();
  });
});
