import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { toErrorResponse } from '@/lib/auth/account';
import { canEditSettings, type AccountRole } from '@/lib/auth/roles';
import { decrypt } from '@/lib/whatsapp/encryption';

export const dynamic = 'force-dynamic';

const META_GRAPH_VERSION = 'v21.0';
const COEXISTENCE_FIELD_NAME = '__wa_coexistence_status__';

function getAdminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function resolveContext() {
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

/**
 * GET /api/whatsapp/coexistence
 * Returns saved WhatsApp Coexistence status and recent echoed message count.
 */
export async function GET() {
  try {
    const ctx = await resolveContext();
    if ('error' in ctx) return ctx.error;
    if (!canEditSettings(ctx.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const [{ data: waCfg }, { data: coexRow }] = await Promise.all([
      ctx.admin
        .from('whatsapp_config')
        .select('phone_number_id, waba_id, status')
        .eq('account_id', ctx.accountId)
        .maybeSingle(),
      ctx.admin
        .from('custom_fields')
        .select('field_options')
        .eq('account_id', ctx.accountId)
        .eq('field_name', COEXISTENCE_FIELD_NAME)
        .maybeSingle(),
    ]);

    return NextResponse.json({
      configured: Boolean(waCfg?.phone_number_id),
      phoneNumberId: waCfg?.phone_number_id || null,
      wabaId: waCfg?.waba_id || null,
      coexistence: coexRow?.field_options || null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/whatsapp/coexistence
 * One-click link: verifies the saved WhatsApp Business number against Meta Graph API,
 * ensures WABA subscribed_apps is active, and saves Coexistence status.
 */
export async function POST() {
  try {
    const ctx = await resolveContext();
    if ('error' in ctx) return ctx.error;
    if (!canEditSettings(ctx.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { data: waCfg } = await ctx.admin
      .from('whatsapp_config')
      .select('phone_number_id, waba_id, access_token')
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (!waCfg?.phone_number_id || !waCfg?.access_token) {
      return NextResponse.json(
        { error: 'No saved WhatsApp credentials found. Enter your Phone Number ID and Access Token below first.' },
        { status: 400 }
      );
    }

    let accessToken = waCfg.access_token;
    if (accessToken.includes(':')) {
      try {
        accessToken = decrypt(accessToken);
      } catch {
        return NextResponse.json(
          { error: 'Stored WhatsApp access token could not be decrypted. Please re-enter it below.' },
          { status: 400 }
        );
      }
    }

    // 1. Verify phone number on Meta Graph API
    const phoneRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(
        waCfg.phone_number_id
      )}?fields=display_phone_number,verified_name,platform_type&access_token=${encodeURIComponent(
        accessToken
      )}`,
      { cache: 'no-store' }
    );
    const phoneJson = (await phoneRes.json().catch(() => ({}))) as {
      display_phone_number?: string;
      verified_name?: string;
      platform_type?: string;
      error?: { message?: string };
    };

    if (!phoneRes.ok) {
      return NextResponse.json(
        { error: phoneJson.error?.message || `Meta Graph API error (HTTP ${phoneRes.status})` },
        { status: 400 }
      );
    }

    // 2. Ensure WABA subscribed_apps is active
    let subscribed = false;
    let subscribedAppName: string | null = null;
    if (waCfg.waba_id) {
      const subPost = await fetch(
        `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(
          waCfg.waba_id
        )}/subscribed_apps?access_token=${encodeURIComponent(accessToken)}`,
        { method: 'POST', cache: 'no-store' }
      ).catch(() => null);
      if (subPost?.ok) {
        subscribed = true;
      }

      const subGet = await fetch(
        `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(
          waCfg.waba_id
        )}/subscribed_apps?access_token=${encodeURIComponent(accessToken)}`,
        { cache: 'no-store' }
      ).catch(() => null);
      if (subGet?.ok) {
        const subJson = (await subGet.json().catch(() => ({}))) as {
          data?: Array<{ whatsapp_business_api_data?: { name?: string } }>;
        };
        if (Array.isArray(subJson.data) && subJson.data.length > 0) {
          subscribed = true;
          subscribedAppName = subJson.data[0]?.whatsapp_business_api_data?.name || null;
        }
      }
    }

    const statusPayload = {
      linked: true,
      displayPhone: phoneJson.display_phone_number || null,
      verifiedName: phoneJson.verified_name || null,
      platformType: phoneJson.platform_type || 'CLOUD_API',
      wabaSubscribed: subscribed,
      subscribedAppName,
      linkedAt: new Date().toISOString(),
    };

    const { data: existing } = await ctx.admin
      .from('custom_fields')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('field_name', COEXISTENCE_FIELD_NAME)
      .maybeSingle();

    if (existing?.id) {
      await ctx.admin
        .from('custom_fields')
        .update({ field_options: statusPayload })
        .eq('id', existing.id);
    } else {
      await ctx.admin.from('custom_fields').insert({
        account_id: ctx.accountId,
        user_id: ctx.user.id,
        field_name: COEXISTENCE_FIELD_NAME,
        field_type: 'json',
        field_options: statusPayload,
      });
    }

    return NextResponse.json({
      success: true,
      coexistence: statusPayload,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
