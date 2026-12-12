import { NextResponse } from 'next/server';
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import {
  checkBridgeHealth,
  deleteBridgeConfig,
  loadBridgeConfig,
  saveBridgeConfig,
  type BridgeProvider,
  type WhatsAppSenderMode,
} from '@/lib/whatsapp/agent-qr';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function resolveWebhookUrl(request: Request): string {
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  if (siteUrl && !siteUrl.includes('localhost')) {
    return `${siteUrl}/api/whatsapp/bridge/webhook`;
  }
  const origin = new URL(request.url).origin;
  return `${origin}/api/whatsapp/bridge/webhook`;
}

export async function GET(request: Request) {
  try {
    const { accountId, role } = await getCurrentAccount();
    const isAdmin = role === 'owner' || role === 'admin';
    const admin = supabaseAdmin();
    const cfg = await loadBridgeConfig(admin, accountId);

    const webhookUrl = resolveWebhookUrl(request);

    if (!cfg) {
      return NextResponse.json({
        configured: false,
        bridgeOnline: false,
        provider: 'baileys-bridge',
        defaultChannel: 'agent_qr',
        webhookUrl,
        ...(isAdmin ? { bridgeUrl: '', hasApiKey: false } : {}),
      });
    }

    const health = await checkBridgeHealth(cfg);

    return NextResponse.json({
      configured: true,
      bridgeOnline: health.online,
      health,
      provider: cfg.provider,
      defaultChannel: cfg.defaultChannel,
      updatedAt: cfg.updatedAt,
      webhookUrl,
      ...(isAdmin
        ? {
            bridgeUrl: cfg.bridgeUrl,
            hasApiKey: true,
          }
        : {}),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const body = await request.json().catch(() => null);

    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const bridgeUrl = typeof body.bridgeUrl === 'string' ? body.bridgeUrl.trim() : '';
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined;
    const provider: BridgeProvider =
      body.provider === 'waha' || body.provider === 'evolution'
        ? body.provider
        : 'baileys-bridge';
    const defaultChannel: WhatsAppSenderMode =
      body.defaultChannel === 'cloud_api' ? 'cloud_api' : 'agent_qr';

    if (!bridgeUrl) {
      return NextResponse.json(
        { error: 'Bridge URL is required' },
        { status: 400 }
      );
    }

    const admin = supabaseAdmin();
    const saved = await saveBridgeConfig(admin, accountId, userId, {
      bridgeUrl,
      apiKey,
      provider,
      defaultChannel,
    });

    const health = await checkBridgeHealth(saved);
    return NextResponse.json({
      success: true,
      configured: true,
      bridgeOnline: health.online,
      health,
      provider: saved.provider,
      defaultChannel: saved.defaultChannel,
      bridgeUrl: saved.bridgeUrl,
      hasApiKey: true,
      webhookUrl: resolveWebhookUrl(request),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to save bridge settings';
    if (message.includes('Bridge')) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return toErrorResponse(error);
  }
}

export async function DELETE() {
  try {
    const { accountId } = await requireRole('admin');
    const admin = supabaseAdmin();
    await deleteBridgeConfig(admin, accountId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
