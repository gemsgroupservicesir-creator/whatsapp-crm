import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import {
  checkBridgeHealth,
  defaultAgentSessionRecord,
  disconnectBridgeSession,
  getBridgeSessionStatus,
  listAccountAgentQrSessions,
  loadAgentQrSession,
  loadBridgeConfig,
  makeAgentSessionId,
  saveAgentQrSession,
  startBridgeSession,
  type AgentQrSessionRecord,
} from '@/lib/whatsapp/agent-qr';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function resolveWebhookUrl(request: Request): string {
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  if (siteUrl && !siteUrl.includes('localhost')) {
    return `${siteUrl}/api/whatsapp/bridge/webhook`;
  }
  return `${new URL(request.url).origin}/api/whatsapp/bridge/webhook`;
}

function sessionChanged(
  prev: AgentQrSessionRecord | null,
  nextStatus: AgentQrSessionRecord['status'],
  phoneNumber: string | null,
  pushName: string | null,
  jid: string | null,
  lastError: string | null
): boolean {
  if (!prev) return true;
  return (
    prev.status !== nextStatus ||
    prev.phoneNumber !== phoneNumber ||
    prev.pushName !== pushName ||
    prev.jid !== jid ||
    prev.lastError !== lastError
  );
}

/**
 * GET /api/whatsapp/agent-session
 * Returns the signed-in agent's WhatsApp Web QR session state & fresh QR if scanning.
 * If `?team=1` is passed by an admin/owner, also returns all workspace agents' statuses.
 */
export async function GET(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const admin = supabaseAdmin();
    const cfg = await loadBridgeConfig(admin, accountId);

    const url = new URL(request.url);
    const includeTeam =
      url.searchParams.get('team') === '1' &&
      (role === 'owner' || role === 'admin');

    const stored =
      (await loadAgentQrSession(admin, accountId, userId)) ??
      defaultAgentSessionRecord(accountId, userId);

    let teamSessions: Array<{
      userId: string;
      fullName: string;
      email: string | null;
      role: string;
      status: string;
      phoneNumber: string | null;
      pushName: string | null;
      connectedAt: string | null;
    }> | undefined;

    if (includeTeam) {
      const [{ data: profiles }, allSessions] = await Promise.all([
        admin
          .from('profiles')
          .select('user_id, full_name, email, account_role')
          .eq('account_id', accountId)
          .order('full_name', { ascending: true }),
        listAccountAgentQrSessions(admin, accountId),
      ]);
      const byUser = new Map(allSessions.map((s) => [s.userId, s]));
      teamSessions = (profiles || []).map((p) => {
        const s = byUser.get(p.user_id);
        return {
          userId: p.user_id,
          fullName: p.full_name || p.email || 'Agent',
          email: p.email ?? null,
          role: p.account_role || 'agent',
          status: s?.status || 'disconnected',
          phoneNumber: s?.phoneNumber ?? null,
          pushName: s?.pushName ?? null,
          connectedAt: s?.connectedAt ?? null,
        };
      });
    }

    if (!cfg) {
      return NextResponse.json({
        bridgeConfigured: false,
        bridgeOnline: false,
        session: stored,
        qrDataUrl: null,
        ...(teamSessions ? { teamSessions } : {}),
      });
    }

    const sessionId = stored.sessionId || makeAgentSessionId(accountId, userId);
    const [health, live] = await Promise.all([
      checkBridgeHealth(cfg),
      getBridgeSessionStatus(cfg, sessionId).catch(() => null),
    ]);

    if (!health.online) {
      return NextResponse.json({
        bridgeConfigured: true,
        bridgeOnline: false,
        bridgeError: health.error || 'Bridge offline',
        session: stored,
        qrDataUrl: null,
        ...(teamSessions ? { teamSessions } : {}),
      });
    }

    let currentSession = stored;
    if (live) {
      const nextPhone = live.phoneNumber ?? (live.status === 'connected' ? stored.phoneNumber : null);
      const nextName = live.pushName ?? (live.status === 'connected' ? stored.pushName : null);
      const nextJid = live.jid ?? (live.status === 'connected' ? stored.jid : null);

      if (
        sessionChanged(
          stored,
          live.status,
          nextPhone,
          nextName,
          nextJid,
          live.lastError
        )
      ) {
        currentSession = await saveAgentQrSession(admin, accountId, userId, {
          status: live.status,
          phoneNumber: nextPhone,
          pushName: nextName,
          jid: nextJid,
          lastError: live.lastError,
          connectedAt:
            live.status === 'connected'
              ? live.connectedAt || stored.connectedAt || new Date().toISOString()
              : live.status === 'disconnected'
                ? null
                : stored.connectedAt,
          lastQrAt: live.status === 'qr_ready' ? live.lastQrAt || new Date().toISOString() : stored.lastQrAt,
        });
      }
    }

    return NextResponse.json({
      bridgeConfigured: true,
      bridgeOnline: true,
      provider: cfg.provider,
      session: currentSession,
      qrDataUrl: live?.qrDataUrl ?? null,
      qrText: live?.qrText ?? null,
      ...(teamSessions ? { teamSessions } : {}),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * POST /api/whatsapp/agent-session
 * Starts/refreshes QR generation for the current agent OR updates preferred channel.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const body = await request.json().catch(() => ({}));
    const action = typeof body?.action === 'string' ? body.action : 'start';
    const admin = supabaseAdmin();

    if (action === 'set_channel') {
      const preferredChannel =
        body?.preferredChannel === 'cloud_api' ? 'cloud_api' : 'agent_qr';
      const updated = await saveAgentQrSession(admin, accountId, userId, {
        preferredChannel,
      });
      return NextResponse.json({
        success: true,
        session: updated,
      });
    }

    const cfg = await loadBridgeConfig(admin, accountId);
    if (!cfg) {
      return NextResponse.json(
        {
          error:
            'WhatsApp QR Bridge is not configured yet. Please ask your admin to configure Settings → WhatsApp.',
        },
        { status: 400 }
      );
    }

    const { data: profile } = await admin
      .from('profiles')
      .select('full_name, email')
      .eq('user_id', userId)
      .maybeSingle();

    const sessionId = makeAgentSessionId(accountId, userId);
    let live;
    try {
      live = await startBridgeSession(cfg, {
        sessionId,
        webhookUrl: resolveWebhookUrl(request),
        accountId,
        userId,
        agentName: profile?.full_name || profile?.email || 'Agent',
        forceRestart: Boolean(body?.forceRestart),
      });
    } catch (bridgeErr) {
      const msg =
        bridgeErr instanceof Error
          ? bridgeErr.message
          : 'WhatsApp QR Bridge is unreachable right now';
      return NextResponse.json(
        { error: `WhatsApp QR Bridge error: ${msg}` },
        { status: 502 }
      );
    }

    const saved = await saveAgentQrSession(admin, accountId, userId, {
      status: live.status,
      phoneNumber: live.phoneNumber,
      pushName: live.pushName,
      jid: live.jid,
      lastError: live.lastError,
      lastQrAt:
        live.status === 'qr_ready'
          ? live.lastQrAt || new Date().toISOString()
          : undefined,
      connectedAt:
        live.status === 'connected'
          ? live.connectedAt || new Date().toISOString()
          : undefined,
    });

    return NextResponse.json({
      success: true,
      bridgeConfigured: true,
      bridgeOnline: true,
      session: saved,
      qrDataUrl: live.qrDataUrl,
      qrText: live.qrText,
    });
  } catch (error) {
    console.error('[agent-session] POST error:', error);
    return toErrorResponse(error);
  }
}

/**
 * DELETE /api/whatsapp/agent-session
 * Logs out & removes this agent's linked WhatsApp Web session.
 */
export async function DELETE() {
  try {
    const { accountId, userId } = await requireRole('agent');
    const admin = supabaseAdmin();
    const cfg = await loadBridgeConfig(admin, accountId);
    const stored = await loadAgentQrSession(admin, accountId, userId);
    const sessionId = stored?.sessionId || makeAgentSessionId(accountId, userId);

    if (cfg) {
      await disconnectBridgeSession(cfg, sessionId).catch((err) => {
        console.warn('[agent-session] bridge disconnect warning:', err);
      });
    }

    const reset = await saveAgentQrSession(admin, accountId, userId, {
      status: 'disconnected',
      phoneNumber: null,
      pushName: null,
      jid: null,
      connectedAt: null,
      lastQrAt: null,
      lastError: null,
    });

    return NextResponse.json({
      success: true,
      session: reset,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
