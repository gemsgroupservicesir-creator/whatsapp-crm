import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import {
  generateAndSendConversationFollowup,
  saveAutoFollowupConfig,
} from '@/lib/inbox/auto-followup';
import { SendMessageError } from '@/lib/whatsapp/send-message';
import type { AutoFollowupConfig } from '@/types';

type Params = { params: Promise<{ conversationId: string }> };

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/inbox/followup/[conversationId]
 *
 * Body:
 *   - { action: 'toggle', enabled: boolean, intervalHours?: number }
 *   - { action: 'send_now' }
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const { conversationId } = await params;
    const body = await request.json().catch(() => ({}));
    const admin = supabaseAdmin();

    const { data: conv, error: convErr } = await admin
      .from('conversations')
      .select('id, contact_id, assigned_agent_id')
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle();

    if (convErr || !conv) {
      return NextResponse.json(
        { error: 'Conversation not found' },
        { status: 404 },
      );
    }

    const isAdminOrOwner = role === 'owner' || role === 'admin';
    if (!isAdminOrOwner && conv.assigned_agent_id !== userId) {
      return NextResponse.json(
        { error: 'Forbidden: you can only manage your assigned chats' },
        { status: 403 },
      );
    }

    if (body.action === 'send_now') {
      const sent = await generateAndSendConversationFollowup({
        admin,
        accountId,
        conversationId,
        actingUserId: userId,
      });

      const intervalHours =
        typeof body.intervalHours === 'number' && body.intervalHours > 0
          ? body.intervalHours
          : 24;
      const nowIso = new Date().toISOString();
      const nextIso = new Date(
        Date.now() + intervalHours * 3600_000,
      ).toISOString();

      let updatedConfig: AutoFollowupConfig | null = null;
      if (body.keepEnabled) {
        updatedConfig = await saveAutoFollowupConfig(
          admin,
          accountId,
          conv.contact_id as string,
          {
            enabled: true,
            intervalHours,
            lastSentAt: nowIso,
            nextRunAt: nextIso,
          },
          userId,
        );
      }

      return NextResponse.json({
        success: true,
        message: sent.message,
        text: sent.text,
        channel: sent.channel,
        auto_followup: updatedConfig,
      });
    }

    // Default: toggle auto follow-up settings
    const enabled = Boolean(body.enabled);
    const intervalHours =
      typeof body.intervalHours === 'number' && body.intervalHours > 0
        ? body.intervalHours
        : 24;

    const nextRunAt = enabled
      ? new Date(Date.now() + intervalHours * 3600_000).toISOString()
      : null;

    const config = await saveAutoFollowupConfig(
      admin,
      accountId,
      conv.contact_id as string,
      {
        enabled,
        intervalHours,
        nextRunAt,
        lastSentAt: null,
      },
      userId,
    );

    return NextResponse.json({
      success: true,
      auto_followup: config,
    });
  } catch (err) {
    if (err instanceof SendMessageError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.status },
      );
    }
    if (err instanceof Error && err.name !== 'UnauthorizedError' && err.name !== 'ForbiddenError') {
      console.error('[inbox/followup] error:', err);
      return NextResponse.json(
        { error: err.message || 'Failed to process follow-up' },
        { status: 400 },
      );
    }
    return toErrorResponse(err);
  }
}
