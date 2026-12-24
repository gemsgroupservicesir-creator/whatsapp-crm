import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';
import { listAccountAgentQrSessions } from '@/lib/whatsapp/agent-qr';
import { loadAutoFollowupMap } from '@/lib/inbox/auto-followup';
import type { Conversation, ConversationAssignedAgent } from '@/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/inbox/conversations
 *
 * Server-enforced Inbox listing & single-thread hydration (mirrors /api/leads):
 * - Owners & Admins ("Gems Education") see ALL workspace conversations, with
 *   the assigned counselor & WhatsApp number attached, plus team filter options.
 * - Agents / Viewers STRICTLY see ONLY conversations where
 *   `assigned_agent_id === userId`. Other agents' WhatsApp messages, admin's
 *   personal chats, and unassigned conversations are never returned.
 */
export async function GET(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('viewer');
    const admin = supabaseAdmin();
    const url = new URL(request.url);
    const singleId = url.searchParams.get('id')?.trim() || '';
    const agentFilter = url.searchParams.get('agentId')?.trim() || '';
    const isAdminOrOwner = role === 'owner' || role === 'admin';

    const [{ data: teamProfiles }, qrSessions] = await Promise.all([
      admin
        .from('profiles')
        .select('user_id, full_name, email, account_role')
        .eq('account_id', accountId)
        .order('full_name', { ascending: true }),
      listAccountAgentQrSessions(admin, accountId).catch(() => []),
    ]);

    const qrByUser = new Map(
      qrSessions.map((s) => [s.userId, s.status === 'connected' ? s.phoneNumber : null]),
    );

    const agents: ConversationAssignedAgent[] = (teamProfiles || []).map((p) => ({
      userId: p.user_id,
      fullName: p.full_name || p.email || 'Agent',
      email: p.email ?? null,
      role: p.account_role || 'agent',
      whatsappPhone: qrByUser.get(p.user_id) ?? null,
    }));

    const agentMap = new Map(agents.map((a) => [a.userId, a]));

    const attachAgent = (raw: unknown): Conversation => {
      const normalized = normalizeConversation(raw as Conversation);
      const assignee = normalized.assigned_agent_id
        ? (agentMap.get(normalized.assigned_agent_id) ?? null)
        : null;
      return {
        ...normalized,
        assigned_agent: isAdminOrOwner
          ? assignee
          : normalized.assigned_agent_id === userId
            ? (agentMap.get(userId) ?? null)
            : null,
      };
    };

    // Single conversation hydration (used by Realtime handler in Inbox)
    if (singleId) {
      let singleQuery = admin
        .from('conversations')
        .select(CONVERSATION_SELECT)
        .eq('account_id', accountId)
        .eq('id', singleId);

      if (!isAdminOrOwner) {
        singleQuery = singleQuery.eq('assigned_agent_id', userId);
      }

      const { data: row, error } = await singleQuery.maybeSingle();
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      if (!row) {
        return NextResponse.json({ conversation: null }, { status: 404 });
      }
      const conv = attachAgent(row);
      const followupMap = conv.contact_id
        ? await loadAutoFollowupMap(admin, accountId, [conv.contact_id]).catch(() => new Map())
        : new Map();
      return NextResponse.json({
        conversation: {
          ...conv,
          auto_followup: followupMap.get(conv.contact_id) ?? null,
        },
        currentUserId: userId,
        userRole: role,
      });
    }

    let query = admin
      .from('conversations')
      .select(CONVERSATION_SELECT)
      .eq('account_id', accountId)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(500);

    if (!isAdminOrOwner) {
      query = query.eq('assigned_agent_id', userId);
    } else if (agentFilter === 'unassigned') {
      query = query.is('assigned_agent_id', null);
    } else if (agentFilter && agentFilter !== 'all') {
      query = query.eq('assigned_agent_id', agentFilter);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const baseConversations = (data || []).map(attachAgent);
    const contactIds = Array.from(
      new Set(baseConversations.map((c) => c.contact_id).filter(Boolean)),
    );
    const followupMap = await loadAutoFollowupMap(
      admin,
      accountId,
      contactIds,
    ).catch(() => new Map());

    const conversations = baseConversations.map((c) => ({
      ...c,
      auto_followup: followupMap.get(c.contact_id) ?? null,
    }));

    return NextResponse.json({
      conversations,
      agents: isAdminOrOwner
        ? agents
        : agents.filter((a) => a.userId === userId),
      currentUserId: userId,
      userRole: role,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
