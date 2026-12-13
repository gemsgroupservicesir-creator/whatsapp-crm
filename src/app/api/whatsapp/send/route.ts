import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit'
import {
  sendMessageToConversation,
  validateSendMessageParams,
  SendMessageError,
} from '@/lib/whatsapp/send-message'
import {
  loadAgentQrSession,
  loadBridgeConfig,
  sendAgentQrMessageToConversation,
} from '@/lib/whatsapp/agent-qr'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export const maxDuration = 60

// The dashboard's outbound-send endpoint. It owns auth, per-user rate
// limiting, and the two ways the UI targets a thread — an existing
// `conversation_id` (inbox) or a `contact_id` (Contact detail →
// find-or-create the conversation). The actual Meta plumbing (validate
// → send → persist → pause flows) lives in the shared
// `sendMessageToConversation` core, which the public `/api/v1/messages`
// endpoint reuses. This route is a thin adapter: resolve the
// conversation, delegate, then map `SendMessageError` back onto the
// dashboard's internal `{ error }` shape.
export async function POST(request: Request) {
  try {
    // Requires the 'agent' role, matching both `canSendMessages` and the
    // `messages_modify` RLS policy (migration 017).
    //
    // Resolving `account_id` off the profile — which any 'viewer' has —
    // was previously the only gate. RLS did block the message INSERT, but
    // the send core calls Meta BEFORE it persists, so a viewer's request
    // still delivered a real WhatsApp message to the customer and merely
    // failed to record it (surfacing as "sent to Meta but failed to save
    // to DB"). RLS can't un-send that, so the role check belongs here.
    const { supabase, accountId, userId, role } = await requireRole('agent')

    // Per-user rate limit. Bucket key is scoped to this route so
    // `/broadcast` has an independent budget.
    const limit = checkRateLimit(`send:${userId}`, RATE_LIMITS.send)
    if (!limit.success) {
      return rateLimitResponse(limit)
    }

    const body = await request.json()
    const {
      // `conversation_id` targets an existing thread (inbox). `contact_id`
      // lets a caller initiate from a contact that may have no conversation
      // yet (Contact detail → Send template) — we find-or-create one below.
      conversation_id: conversationIdInput,
      contact_id,
      message_type,
      content_text,
      media_url,
      filename,
      template_name,
      template_language,
      template_params,
      template_message_params,
      interactive_payload,
      reply_to_message_id,
      sender_mode,
    } = body

    if ((!conversationIdInput && !contact_id) || !message_type) {
      return NextResponse.json(
        {
          error:
            t('send.idsRequired'),
        },
        { status: 400 }
      )
    }

    // Validate the message shape up front — before the contact_id path
    // finds-or-creates a conversation — so an invalid payload 400s
    // without leaving an orphan empty conversation behind.
    try {
      validateSendMessageParams({
        messageType: message_type,
        contentText: content_text,
        mediaUrl: media_url,
        templateName: template_name,
        interactivePayload: interactive_payload,
      })
    } catch (err) {
      if (err instanceof SendMessageError) {
        return NextResponse.json({ error: err.message }, { status: err.status })
      }
      throw err
    }

    // Resolve the target conversation. With `conversation_id` we load the
    // existing thread; with `contact_id` we find-or-create one for the
    // contact so a business-initiated template send (Contact detail view)
    // reuses the shared send core below.
    let conversationId: string | null = null

    if (conversationIdInput) {
      const { data, error: convError } = await supabase
        .from('conversations')
        .select('id, assigned_agent_id')
        .eq('id', conversationIdInput)
        .eq('account_id', accountId)
        .single()

      if (convError || !data) {
        return NextResponse.json(
          { error: t('common.conversationNotFound') },
          { status: 404 }
        )
      }
      if (
        role === 'agent' &&
        data.assigned_agent_id &&
        data.assigned_agent_id !== userId
      ) {
        return NextResponse.json(
          { error: 'Permission denied: this conversation is assigned to another agent' },
          { status: 403 }
        )
      }
      conversationId = data.id
    } else {
      // contact_id path: verify the contact is in this account first so a
      // caller can't open a conversation against someone else's contact.
      const { data: contactRow, error: contactErr } = await supabase
        .from('contacts')
        .select('id')
        .eq('id', contact_id)
        .eq('account_id', accountId)
        .maybeSingle()

      if (contactErr || !contactRow) {
        return NextResponse.json(
          { error: t('send.contactNotFound') },
          { status: 404 }
        )
      }

      const resolved = await findOrCreateConversation(
        supabase,
        accountId,
        userId,
        contact_id,
        role === 'agent',
      )
      if (resolved === 'forbidden') {
        return NextResponse.json(
          { error: 'Permission denied: this conversation is assigned to another agent' },
          { status: 403 }
        )
      }
      if (!resolved) {
        return NextResponse.json(
          { error: t('send.openConversationFailed') },
          { status: 500 }
        )
      }
      conversationId = resolved
    }

    if (!conversationId) {
      return NextResponse.json(
        { error: t('common.conversationNotFound') },
        { status: 404 }
      )
    }

    // Route to either the agent's scanned WhatsApp QR session or the workspace
    // Meta Cloud API. Explicit `sender_mode` always wins; when omitted, an agent
    // with an active scanned QR session defaults to their own WhatsApp unless
    // they explicitly chose `cloud_api`.
    let useAgentQr = sender_mode === 'agent_qr'
    if (sender_mode === undefined) {
      const [qrSession, bridgeCfg] = await Promise.all([
        loadAgentQrSession(supabase, accountId, userId).catch(() => null),
        loadBridgeConfig(supabase, accountId).catch(() => null),
      ])
      if (
        (qrSession?.status === 'connected' && qrSession.preferredChannel !== 'cloud_api') ||
        (bridgeCfg?.bridgeUrl && qrSession?.preferredChannel !== 'cloud_api')
      ) {
        useAgentQr = true
      }
    }

    const sendPayload = {
      conversationId,
      messageType: message_type,
      contentText: content_text,
      mediaUrl: media_url,
      filename,
      templateName: template_name,
      templateLanguage: template_language,
      templateParams: template_params,
      templateMessageParams: template_message_params,
      interactivePayload: interactive_payload,
      replyToMessageId: reply_to_message_id,
      senderId: userId,
    }

    try {
      const result = useAgentQr
        ? await sendAgentQrMessageToConversation(
            supabaseAdmin(),
            accountId,
            userId,
            sendPayload
          )
        : await sendMessageToConversation(supabase, accountId, sendPayload)

      return NextResponse.json({
        success: true,
        message_id: result.messageId,
        whatsapp_message_id: result.whatsappMessageId,
        channel: useAgentQr ? 'agent_qr' : 'cloud_api',
      })
    } catch (err) {
      if (err instanceof SendMessageError) {
        return NextResponse.json(
          { error: err.message },
          { status: err.status }
        )
      }
      console.error('Error in WhatsApp send execution:', err)
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Failed to send WhatsApp message'
      return NextResponse.json(
        { error: message },
        { status: useAgentQr ? 502 : 500 }
      )
    }
  } catch (error) {
    // requireRole throws Unauthorized/Forbidden; toErrorResponse maps
    // those to 401/403 and collapses anything else to a generic 500.
    console.error('Error in WhatsApp send POST:', error)
    return toErrorResponse(error)
  }
}

type SendSupabase = Awaited<ReturnType<typeof createClient>>

/**
 * Return the contact's conversation id in this account, creating one if
 * it doesn't exist yet. Mirrors the webhook's find-or-create so an
 * inbound-then-outbound (or outbound-first) sequence converges on a single
 * thread per contact. Runs under the caller's RLS — the conversations_insert
 * policy requires account agent membership, which the caller already is.
 */
async function findOrCreateConversation(
  supabase: SendSupabase,
  accountId: string,
  userId: string,
  contactId: string,
  restrictToOwnAgent = false,
): Promise<string | 'forbidden' | null> {
  const findExisting = async () => {
    const { data } = await supabase
      .from('conversations')
      .select('id, assigned_agent_id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .maybeSingle()
    return data ?? null
  }

  const existing = await findExisting()
  if (existing) {
    if (
      restrictToOwnAgent &&
      existing.assigned_agent_id &&
      existing.assigned_agent_id !== userId
    ) {
      return 'forbidden'
    }
    return existing.id
  }

  const { data: created, error } = await supabase
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: userId,
      contact_id: contactId,
      assigned_agent_id: userId,
    })
    .select('id')
    .single()

  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await findExisting()
      if (raced) {
        if (
          restrictToOwnAgent &&
          raced.assigned_agent_id &&
          raced.assigned_agent_id !== userId
        ) {
          return 'forbidden'
        }
        return raced.id
      }
    }
    console.error('Error creating conversation for contact send:', error.message)
    return null
  }

  return created.id
}
