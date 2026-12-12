import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { canManageMembers } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { loadEmailConfig } from '@/lib/email/config';
import { sendEmailWithResend } from '@/lib/email/resend';
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils';
import {
  checkBridgeHealth,
  defaultAgentSessionRecord,
  disconnectBridgeSession,
  formatPairingCode,
  getBridgeSessionStatus,
  listAccountAgentQrSessions,
  loadAgentQrSession,
  loadBridgeConfig,
  makeAgentSessionId,
  requestBridgePairingCode,
  saveAgentQrSession,
  sendViaBridge,
  startBridgeSession,
  type AgentQrSessionRecord,
  type BridgeConfig,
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sessionChanged(
  prev: AgentQrSessionRecord | null,
  nextStatus: AgentQrSessionRecord['status'],
  phoneNumber: string | null,
  pushName: string | null,
  jid: string | null,
  lastError: string | null,
  pairingCode: string | null,
  pairingPhone: string | null
): boolean {
  if (!prev) return true;
  return (
    prev.status !== nextStatus ||
    prev.phoneNumber !== phoneNumber ||
    prev.pushName !== pushName ||
    prev.jid !== jid ||
    prev.lastError !== lastError ||
    (prev.pairingCode ?? null) !== pairingCode ||
    (prev.pairingPhone ?? null) !== pairingPhone
  );
}

interface OtpDeliveryResult {
  whatsapp: {
    attempted: boolean;
    sent: boolean;
    to: string;
    channel?: string;
    reason?: string;
  };
  email: {
    attempted: boolean;
    sent: boolean;
    to: string | null;
    reason?: string;
  };
}

async function deliverPairingOtpToAgent(params: {
  admin: ReturnType<typeof supabaseAdmin>;
  cfg: BridgeConfig;
  accountId: string;
  adminUserId: string;
  targetUserId: string;
  agentName: string;
  agentEmail: string | null;
  phoneDigits: string;
  pairingCode: string;
  sendEmail: boolean;
  sendWhatsApp: boolean;
}): Promise<OtpDeliveryResult> {
  const formattedCode = formatPairingCode(params.pairingCode) || params.pairingCode;
  const e164Target = `+${params.phoneDigits}`;

  const result: OtpDeliveryResult = {
    whatsapp: {
      attempted: false,
      sent: false,
      to: e164Target,
    },
    email: {
      attempted: false,
      sent: false,
      to: params.agentEmail,
    },
  };

  if (params.sendWhatsApp && params.targetUserId !== params.adminUserId) {
    try {
      const adminSession = await loadAgentQrSession(
        params.admin,
        params.accountId,
        params.adminUserId
      );
      const adminDigits = adminSession?.phoneNumber?.replace(/\D/g, '') || '';
      if (
        adminSession?.status === 'connected' &&
        adminDigits &&
        adminDigits !== params.phoneDigits
      ) {
        result.whatsapp.attempted = true;
        const msgText = [
          `Hi ${params.agentName},`,
          ``,
          `Your WhatsApp CRM link code (OTP) is: *${formattedCode}*`,
          ``,
          `To connect your WhatsApp (${e164Target}) to CRM:`,
          `1. Tap the WhatsApp Linked Devices notification OR open WhatsApp -> Linked Devices -> Link a Device`,
          `2. Choose "Link with phone number instead"`,
          `3. Enter code: *${formattedCode}*`,
        ].join('\n');

        await sendViaBridge(params.cfg, {
          sessionId: adminSession.sessionId,
          toPhone: params.phoneDigits,
          messageType: 'text',
          text: msgText,
        });
        result.whatsapp.sent = true;
        result.whatsapp.channel = `admin_whatsapp (+${adminDigits})`;
      } else {
        result.whatsapp.reason =
          'Connect your own admin WhatsApp first to auto-send via WhatsApp, or share/copy the code below.';
      }
    } catch (err) {
      result.whatsapp.attempted = true;
      result.whatsapp.reason =
        err instanceof Error ? err.message : 'WhatsApp delivery failed';
    }
  } else if (params.sendWhatsApp) {
    result.whatsapp.reason = 'Self-linking: enter the code shown below on your phone.';
  }

  if (params.sendEmail && params.agentEmail) {
    try {
      const emailCfg = await loadEmailConfig(params.admin, params.accountId);
      if (emailCfg) {
        result.email.attempted = true;
        const safeName = escapeHtml(params.agentName);
        const safeCode = escapeHtml(formattedCode);
        const safePhone = escapeHtml(e164Target);
        const sendRes = await sendEmailWithResend({
          apiKey: emailCfg.apiKey,
          from: emailCfg.fromEmail,
          replyTo: emailCfg.replyToEmail,
          to: params.agentEmail,
          subject: `Your CRM WhatsApp Link Code (OTP): ${formattedCode}`,
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #0f172a;">
              <h2 style="margin: 0 0 12px;">Connect Your WhatsApp to CRM</h2>
              <p style="margin: 0 0 16px; color: #475569;">Hi ${safeName},</p>
              <p style="margin: 0 0 16px; color: #475569;">
                Your admin generated a one-time WhatsApp Linked Devices pairing code for <strong>${safePhone}</strong>:
              </p>
              <div style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 10px; padding: 18px; text-align: center; margin: 20px 0;">
                <span style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 28px; font-weight: 700; letter-spacing: 0.16em; color: #059669;">
                  ${safeCode}
                </span>
              </div>
              <ol style="margin: 0 0 16px; padding-left: 20px; color: #334155; line-height: 1.6;">
                <li>Open <strong>WhatsApp</strong> on your phone (${safePhone}).</li>
                <li>Tap the <strong>Link a Device</strong> notification, OR go to <strong>Settings / Menu &rarr; Linked Devices &rarr; Link a Device</strong>.</li>
                <li>Tap <strong>Link with phone number instead</strong> and enter the code above.</li>
              </ol>
              <p style="margin: 0; font-size: 12px; color: #64748b;">
                This code expires shortly. Ask your admin if you need a fresh code.
              </p>
            </div>
          `,
          text: [
            `Hi ${params.agentName},`,
            ``,
            `Your CRM WhatsApp Link Code (OTP) for ${e164Target} is: ${formattedCode}`,
            ``,
            `1. Open WhatsApp on your phone`,
            `2. Go to Linked Devices -> Link a Device -> Link with phone number instead`,
            `3. Enter code: ${formattedCode}`,
          ].join('\n'),
        });
        result.email.sent = sendRes.success;
        if (!sendRes.success) result.email.reason = sendRes.error;
      } else {
        result.email.reason = 'Workspace email is not configured in Settings -> Email.';
      }
    } catch (err) {
      result.email.attempted = true;
      result.email.reason =
        err instanceof Error ? err.message : 'Email delivery failed';
    }
  } else if (params.sendEmail && !params.agentEmail) {
    result.email.reason = 'No email address saved on agent profile.';
  }

  return result;
}

/**
 * GET /api/whatsapp/agent-session
 * Returns the signed-in agent's WhatsApp Web session state, fresh QR/pairing code if linking.
 * If `?team=1` is passed by an admin/owner, also returns all workspace agents' statuses.
 */
export async function GET(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const admin = supabaseAdmin();
    const cfg = await loadBridgeConfig(admin, accountId);

    const url = new URL(request.url);
    const includeTeam =
      url.searchParams.get('team') === '1' && canManageMembers(role);

    const stored =
      (await loadAgentQrSession(admin, accountId, userId)) ??
      defaultAgentSessionRecord(accountId, userId);

    const sessionId = stored.sessionId || makeAgentSessionId(accountId, userId);
    const [health, live] = cfg
      ? await Promise.all([
          checkBridgeHealth(cfg),
          getBridgeSessionStatus(cfg, sessionId).catch(() => null),
        ])
      : [{ online: false, latencyMs: 0, error: undefined }, null];

    let teamSessions:
      | Array<{
          userId: string;
          fullName: string;
          email: string | null;
          role: string;
          status: string;
          phoneNumber: string | null;
          pushName: string | null;
          connectedAt: string | null;
          pairingCode: string | null;
          formattedPairingCode: string | null;
          pairingPhone: string | null;
          lastPairingAt: string | null;
          lastError: string | null;
        }>
      | undefined;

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

      // Refresh live status on the bridge for any pending (qr_ready / connecting) sessions
      if (cfg && health.online) {
        const syncTargets = (profiles || []).filter((p) => {
          const s = byUser.get(p.user_id);
          return s && (s.status === 'qr_ready' || s.status === 'connecting');
        });
        await Promise.all(
          syncTargets.map(async (p) => {
            const s = byUser.get(p.user_id)!;
            const liveMember = await getBridgeSessionStatus(cfg, s.sessionId).catch(
              () => null
            );
            if (!liveMember) return;
            const nextPhone =
              liveMember.phoneNumber ??
              (liveMember.status === 'connected' ? s.phoneNumber : null);
            const nextName =
              liveMember.pushName ??
              (liveMember.status === 'connected' ? s.pushName : null);
            const nextJid =
              liveMember.jid ??
              (liveMember.status === 'connected' ? s.jid : null);
            const clearPairing =
              liveMember.status === 'connected' ||
              liveMember.status === 'disconnected';
            const nextPairingCode = clearPairing
              ? null
              : liveMember.pairingCode ?? s.pairingCode ?? null;
            const nextPairingPhone = clearPairing
              ? null
              : liveMember.pairingPhone ?? s.pairingPhone ?? null;

            if (
              sessionChanged(
                s,
                liveMember.status,
                nextPhone,
                nextName,
                nextJid,
                liveMember.lastError,
                nextPairingCode,
                nextPairingPhone
              )
            ) {
              const savedMember = await saveAgentQrSession(
                admin,
                accountId,
                p.user_id,
                {
                  status: liveMember.status,
                  phoneNumber: nextPhone,
                  pushName: nextName,
                  jid: nextJid,
                  pairingCode: nextPairingCode,
                  pairingPhone: nextPairingPhone,
                  lastPairingAt: clearPairing ? null : s.lastPairingAt ?? null,
                  lastError: liveMember.lastError,
                  connectedAt:
                    liveMember.status === 'connected'
                      ? liveMember.connectedAt ||
                        s.connectedAt ||
                        new Date().toISOString()
                      : liveMember.status === 'disconnected'
                        ? null
                        : s.connectedAt,
                }
              );
              byUser.set(p.user_id, savedMember);
            }
          })
        );
      }

      teamSessions = (profiles || []).map((p) => {
        const s = byUser.get(p.user_id);
        const rawCode = s?.status === 'qr_ready' ? s.pairingCode ?? null : null;
        return {
          userId: p.user_id,
          fullName: p.full_name || p.email || 'Agent',
          email: p.email ?? null,
          role: p.account_role || 'agent',
          status: s?.status || 'disconnected',
          phoneNumber: s?.phoneNumber ?? null,
          pushName: s?.pushName ?? null,
          connectedAt: s?.connectedAt ?? null,
          pairingCode: rawCode,
          formattedPairingCode: formatPairingCode(rawCode),
          pairingPhone: s?.status === 'qr_ready' ? s?.pairingPhone ?? null : null,
          lastPairingAt: s?.lastPairingAt ?? null,
          lastError: s?.lastError ?? null,
        };
      });
    }

    if (!cfg) {
      return NextResponse.json({
        bridgeConfigured: false,
        bridgeOnline: false,
        session: stored,
        qrDataUrl: null,
        pairingCode: null,
        formattedPairingCode: null,
        ...(teamSessions ? { teamSessions } : {}),
      });
    }

    if (!health.online) {
      return NextResponse.json({
        bridgeConfigured: true,
        bridgeOnline: false,
        bridgeError: health.error || 'Bridge offline',
        session: stored,
        qrDataUrl: null,
        pairingCode: null,
        formattedPairingCode: null,
        ...(teamSessions ? { teamSessions } : {}),
      });
    }

    let currentSession = stored;
    if (live) {
      const nextPhone =
        live.phoneNumber ??
        (live.status === 'connected' ? stored.phoneNumber : null);
      const nextName =
        live.pushName ?? (live.status === 'connected' ? stored.pushName : null);
      const nextJid =
        live.jid ?? (live.status === 'connected' ? stored.jid : null);
      const clearPairing =
        live.status === 'connected' || live.status === 'disconnected';
      const nextPairingCode = clearPairing
        ? null
        : live.pairingCode ?? stored.pairingCode ?? null;
      const nextPairingPhone = clearPairing
        ? null
        : live.pairingPhone ?? stored.pairingPhone ?? null;

      if (
        sessionChanged(
          stored,
          live.status,
          nextPhone,
          nextName,
          nextJid,
          live.lastError,
          nextPairingCode,
          nextPairingPhone
        )
      ) {
        currentSession = await saveAgentQrSession(admin, accountId, userId, {
          status: live.status,
          phoneNumber: nextPhone,
          pushName: nextName,
          jid: nextJid,
          pairingCode: nextPairingCode,
          pairingPhone: nextPairingPhone,
          lastPairingAt: clearPairing ? null : stored.lastPairingAt ?? null,
          lastError: live.lastError,
          connectedAt:
            live.status === 'connected'
              ? live.connectedAt || stored.connectedAt || new Date().toISOString()
              : live.status === 'disconnected'
                ? null
                : stored.connectedAt,
          lastQrAt:
            live.status === 'qr_ready'
              ? live.lastQrAt || new Date().toISOString()
              : stored.lastQrAt,
        });
      }
    }

    const activePairingCode =
      currentSession.status === 'qr_ready'
        ? currentSession.pairingCode ?? live?.pairingCode ?? null
        : null;

    return NextResponse.json({
      bridgeConfigured: true,
      bridgeOnline: true,
      provider: cfg.provider,
      session: currentSession,
      qrDataUrl: live?.qrDataUrl ?? null,
      qrText: live?.qrText ?? null,
      pairingCode: activePairingCode,
      formattedPairingCode: formatPairingCode(activePairingCode),
      pairingPhone:
        currentSession.status === 'qr_ready'
          ? currentSession.pairingPhone ?? live?.pairingPhone ?? null
          : null,
      ...(teamSessions ? { teamSessions } : {}),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * POST /api/whatsapp/agent-session
 * Supports:
 * - action: 'start' — QR linking for caller (or targetUserId when admin)
 * - action: 'pairing_code' — 8-character WhatsApp OTP linking by phone number (for self or admin-initiated for any agent)
 * - action: 'set_channel' — updates preferred channel ('agent_qr' | 'cloud_api')
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const body = await request.json().catch(() => ({}));
    const action = typeof body?.action === 'string' ? body.action : 'start';
    const targetUserId =
      typeof body?.targetUserId === 'string' && body.targetUserId.trim()
        ? body.targetUserId.trim()
        : userId;

    if (targetUserId !== userId && !canManageMembers(role)) {
      return NextResponse.json(
        { error: 'Only workspace admins or owners can link WhatsApp for another agent.' },
        { status: 403 }
      );
    }

    const admin = supabaseAdmin();

    if (action === 'set_channel') {
      const preferredChannel =
        body?.preferredChannel === 'cloud_api' ? 'cloud_api' : 'agent_qr';
      const updated = await saveAgentQrSession(admin, accountId, targetUserId, {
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

    const { data: targetProfile } = await admin
      .from('profiles')
      .select('user_id, full_name, email')
      .eq('account_id', accountId)
      .eq('user_id', targetUserId)
      .maybeSingle();

    if (!targetProfile) {
      return NextResponse.json(
        { error: 'Agent profile not found in this workspace.' },
        { status: 404 }
      );
    }

    const sessionId = makeAgentSessionId(accountId, targetUserId);
    const agentName = targetProfile.full_name || targetProfile.email || 'Agent';

    if (action === 'pairing_code') {
      const normalizedDigits = parseInternationalPhone(
        typeof body?.phoneNumber === 'string' ? body.phoneNumber : ''
      );
      if (!normalizedDigits) {
        return NextResponse.json(
          {
            error:
              'Enter the WhatsApp number in international format with + country code (e.g. +919876543210).',
          },
          { status: 400 }
        );
      }

      let live;
      try {
        live = await requestBridgePairingCode(cfg, {
          sessionId,
          phoneNumber: normalizedDigits,
          webhookUrl: resolveWebhookUrl(request),
          accountId,
          userId: targetUserId,
          agentName,
          forceRestart: Boolean(body?.forceRestart),
        });
      } catch (bridgeErr) {
        const msg =
          bridgeErr instanceof Error
            ? bridgeErr.message
            : 'WhatsApp OTP request failed';
        const status = /already has WhatsApp connected/i.test(msg)
          ? 409
          : /rate-limit/i.test(msg)
            ? 429
            : /Bundled Baileys Bridge/i.test(msg)
              ? 400
              : 502;
        return NextResponse.json({ error: msg }, { status });
      }

      if (!live.pairingCode) {
        return NextResponse.json(
          { error: 'Bridge did not return a pairing code. Please try again.' },
          { status: 502 }
        );
      }

      const nowIso = new Date().toISOString();
      const saved = await saveAgentQrSession(admin, accountId, targetUserId, {
        status: live.status,
        pairingCode: live.pairingCode,
        pairingPhone: normalizedDigits,
        lastPairingAt: nowIso,
        lastQrAt: live.lastQrAt || nowIso,
        phoneNumber: null,
        pushName: null,
        jid: null,
        connectedAt: null,
        lastError: null,
      });

      const delivery = await deliverPairingOtpToAgent({
        admin,
        cfg,
        accountId,
        adminUserId: userId,
        targetUserId,
        agentName,
        agentEmail: targetProfile.email ?? null,
        phoneDigits: normalizedDigits,
        pairingCode: live.pairingCode,
        sendEmail: body?.sendEmail !== false,
        sendWhatsApp: body?.sendWhatsApp !== false,
      });

      return NextResponse.json({
        success: true,
        bridgeConfigured: true,
        bridgeOnline: true,
        session: saved,
        pairingCode: live.pairingCode,
        formattedPairingCode: formatPairingCode(live.pairingCode),
        pairingPhone: normalizedDigits,
        qrDataUrl: live.qrDataUrl,
        qrText: live.qrText,
        delivery,
      });
    }

    // Default: start / refresh QR session
    let live;
    try {
      live = await startBridgeSession(cfg, {
        sessionId,
        webhookUrl: resolveWebhookUrl(request),
        accountId,
        userId: targetUserId,
        agentName,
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

    const shouldClearPairing =
      Boolean(body?.forceRestart) ||
      live.status === 'connected' ||
      live.status === 'disconnected';

    const saved = await saveAgentQrSession(admin, accountId, targetUserId, {
      status: live.status,
      phoneNumber: live.phoneNumber,
      pushName: live.pushName,
      jid: live.jid,
      pairingCode: shouldClearPairing ? null : live.pairingCode ?? undefined,
      pairingPhone: shouldClearPairing ? null : live.pairingPhone ?? undefined,
      lastPairingAt: shouldClearPairing ? null : undefined,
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
      pairingCode: shouldClearPairing ? null : live.pairingCode,
      formattedPairingCode: shouldClearPairing
        ? null
        : formatPairingCode(live.pairingCode),
    });
  } catch (error) {
    console.error('[agent-session] POST error:', error);
    return toErrorResponse(error);
  }
}

/**
 * DELETE /api/whatsapp/agent-session
 * Logs out & removes the caller's (or optional `?userId=...` when admin) linked WhatsApp Web session.
 */
export async function DELETE(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const url = new URL(request.url);
    const paramUserId = url.searchParams.get('userId')?.trim() || '';
    const targetUserId = paramUserId || userId;

    if (targetUserId !== userId && !canManageMembers(role)) {
      return NextResponse.json(
        { error: 'Only workspace admins or owners can unlink another agent session.' },
        { status: 403 }
      );
    }

    const admin = supabaseAdmin();
    const cfg = await loadBridgeConfig(admin, accountId);
    const stored = await loadAgentQrSession(admin, accountId, targetUserId);
    const sessionId =
      stored?.sessionId || makeAgentSessionId(accountId, targetUserId);

    if (cfg) {
      await disconnectBridgeSession(cfg, sessionId).catch((err) => {
        console.warn('[agent-session] bridge disconnect warning:', err);
      });
    }

    const reset = await saveAgentQrSession(admin, accountId, targetUserId, {
      status: 'disconnected',
      phoneNumber: null,
      pushName: null,
      jid: null,
      pairingCode: null,
      pairingPhone: null,
      lastPairingAt: null,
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
