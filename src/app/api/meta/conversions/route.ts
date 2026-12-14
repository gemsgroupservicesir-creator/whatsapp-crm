import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { toErrorResponse } from '@/lib/auth/account';
import { canEditSettings, type AccountRole } from '@/lib/auth/roles';
import {
  dispatchMetaConversionWithConfig,
  loadMetaCapiConfig,
  saveMetaCapiConfig,
  sendMetaConversionEvent,
} from '@/lib/meta/conversions-api';

export const dynamic = 'force-dynamic';

function getAdminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function resolveAdminContext() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const admin = getAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('account_id, account_role')
    .eq('user_id', user.id)
    .maybeSingle();

  if (!profile?.account_id) {
    return { error: NextResponse.json({ error: 'No active workspace found' }, { status: 400 }) };
  }

  return {
    user,
    admin,
    accountId: profile.account_id as string,
    role: ((profile.account_role as AccountRole) || 'agent'),
  };
}

export async function GET() {
  try {
    const ctx = await resolveAdminContext();
    if ('error' in ctx) return ctx.error;

    if (!canEditSettings(ctx.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const cfg = await loadMetaCapiConfig(ctx.admin, ctx.accountId);
    return NextResponse.json({
      configured: Boolean(cfg?.datasetId && cfg?.accessToken),
      config: cfg
        ? {
            enabled: cfg.enabled,
            datasetId: cfg.datasetId,
            hasAccessToken: Boolean(cfg.accessToken),
            testEventCode: cfg.testEventCode || '',
            sendOnLeadCreated: cfg.sendOnLeadCreated,
            sendOnStatusChange: cfg.sendOnStatusChange,
            defaultCurrency: cfg.defaultCurrency,
            defaultConversionValue: cfg.defaultConversionValue,
            updatedAt: cfg.updatedAt,
          }
        : null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await resolveAdminContext();
    if ('error' in ctx) return ctx.error;

    if (!canEditSettings(ctx.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const action = typeof body.action === 'string' ? body.action : 'save';

    if (action === 'test') {
      const existing = await loadMetaCapiConfig(ctx.admin, ctx.accountId);
      const datasetId = String(body.datasetId || existing?.datasetId || '').trim();
      const accessToken = String(body.accessToken || existing?.accessToken || '').trim();
      const testEventCode = String(body.testEventCode ?? existing?.testEventCode ?? '').trim();

      if (!datasetId || !accessToken) {
        return NextResponse.json(
          { error: 'Dataset / Pixel ID and Access Token are required to send a test event.' },
          { status: 400 }
        );
      }

      const result = await dispatchMetaConversionWithConfig(
        {
          enabled: true,
          datasetId,
          accessToken,
          testEventCode: testEventCode || undefined,
          sendOnLeadCreated: true,
          sendOnStatusChange: true,
          defaultCurrency: String(body.defaultCurrency || existing?.defaultCurrency || 'INR'),
          defaultConversionValue: Number(body.defaultConversionValue ?? existing?.defaultConversionValue ?? 0),
        },
        {
          eventName: 'Lead',
          email: ctx.user.email || 'test@gems.edu.np',
          fullName: 'Test Lead',
          testEventCode: testEventCode || undefined,
        }
      );

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || 'Meta Conversions API test failed', result },
          { status: 400 }
        );
      }

      return NextResponse.json({
        success: true,
        result,
        message: `Test event sent to Meta Dataset ${datasetId} (events_received: ${result.eventsReceived}).`,
      });
    }

    if (action === 'send_lead') {
      const leadId = String(body.leadId || '').trim();
      const eventName = String(body.eventName || 'Lead').trim();
      if (!leadId) {
        return NextResponse.json({ error: 'leadId is required' }, { status: 400 });
      }

      const { data: lead } = await ctx.admin
        .from('meta_lead_logs')
        .select('*')
        .eq('id', leadId)
        .eq('account_id', ctx.accountId)
        .maybeSingle();

      if (!lead) {
        return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
      }

      const rawData =
        lead.raw_data && typeof lead.raw_data === 'object'
          ? (lead.raw_data as Record<string, unknown>)
          : {};

      const result = await sendMetaConversionEvent(ctx.admin, ctx.accountId, {
        eventName,
        email: lead.email,
        phone: lead.phone,
        fullName: lead.full_name,
        city: lead.city,
        leadgenId: lead.leadgen_id,
        ctwaClid: typeof rawData.ctwa_clid === 'string' ? rawData.ctwa_clid : null,
        customData: {
          college: lead.college || undefined,
          course: lead.course || undefined,
          campaign_name: lead.campaign_name || undefined,
        },
      });

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || (result.skipped ? 'Conversions API is disabled' : 'Failed to send CAPI event') },
          { status: 400 }
        );
      }

      return NextResponse.json({ success: true, result });
    }

    // Default: save configuration
    const datasetId = String(body.datasetId || '').trim();
    if (!datasetId) {
      return NextResponse.json({ error: 'Meta Pixel / Dataset ID is required' }, { status: 400 });
    }

    const saved = await saveMetaCapiConfig(ctx.admin, ctx.accountId, ctx.user.id, {
      enabled: body.enabled !== false,
      datasetId,
      accessToken: typeof body.accessToken === 'string' ? body.accessToken : undefined,
      testEventCode: typeof body.testEventCode === 'string' ? body.testEventCode : undefined,
      sendOnLeadCreated: body.sendOnLeadCreated !== false,
      sendOnStatusChange: body.sendOnStatusChange !== false,
      defaultCurrency: typeof body.defaultCurrency === 'string' ? body.defaultCurrency : 'INR',
      defaultConversionValue: Number(body.defaultConversionValue ?? 0),
    });

    return NextResponse.json({
      success: true,
      config: {
        enabled: saved.enabled,
        datasetId: saved.datasetId,
        hasAccessToken: Boolean(saved.accessToken),
        testEventCode: saved.testEventCode || '',
        sendOnLeadCreated: saved.sendOnLeadCreated,
        sendOnStatusChange: saved.sendOnStatusChange,
        defaultCurrency: saved.defaultCurrency,
        defaultConversionValue: saved.defaultConversionValue,
        updatedAt: saved.updatedAt,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
