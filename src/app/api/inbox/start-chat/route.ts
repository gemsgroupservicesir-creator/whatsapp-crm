import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { findOrCreateContact } from '@/lib/api/v1/contacts';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { CONVERSATION_SELECT, normalizeConversation } from '@/lib/inbox/conversations';
import {
  isValidE164,
  parseInternationalPhone,
  sanitizePhoneForMeta,
} from '@/lib/whatsapp/phone-utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function toPlusE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = parseInternationalPhone(raw);
  if (parsed) return `+${parsed}`;
  const digits = sanitizePhoneForMeta(raw);
  if (digits && isValidE164(digits)) return `+${digits}`;
  return null;
}

/**
 * GET /api/inbox/start-chat?q=...
 * Lists CRM Leads (meta_lead_logs) and Contacts so any agent can search
 * and open a direct Inbox WhatsApp thread with a lead.
 */
export async function GET(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const admin = supabaseAdmin();
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const isAgentOnly = role === 'agent';

    let leadsQuery = admin
      .from('meta_lead_logs')
      .select('id, full_name, phone, email, course, college, status, assigned_to, contact_id, conversation_id, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(80);

    if (isAgentOnly) {
      // Agents strictly see ONLY leads allocated to them.
      leadsQuery = leadsQuery.eq('assigned_to', userId);
    }

    let convQuery = admin
      .from('conversations')
      .select('id, contact_id, assigned_agent_id, contact:contacts(phone)')
      .eq('account_id', accountId)
      .limit(200);

    if (isAgentOnly) {
      convQuery = convQuery.eq('assigned_agent_id', userId);
    }

    const [{ data: leads }, { data: conversations }] = await Promise.all([
      leadsQuery,
      convQuery,
    ]);

    let contacts: Array<{
      id: string;
      name: string | null;
      phone: string | null;
      email: string | null;
      company: string | null;
      created_at: string;
    }> | null = [];

    if (isAgentOnly) {
      const allowedContactIds = Array.from(
        new Set(
          [
            ...(leads || []).map((l) => l.contact_id),
            ...(conversations || []).map((c) => c.contact_id),
          ].filter((id): id is string => Boolean(id))
        )
      );
      if (allowedContactIds.length > 0) {
        const { data: scopedContacts } = await admin
          .from('contacts')
          .select('id, name, phone, email, company, created_at')
          .eq('account_id', accountId)
          .in('id', allowedContactIds)
          .order('updated_at', { ascending: false })
          .limit(80);
        contacts = scopedContacts;
      }
    } else {
      const { data: allContacts } = await admin
        .from('contacts')
        .select('id, name, phone, email, company, created_at')
        .eq('account_id', accountId)
        .order('updated_at', { ascending: false })
        .limit(80);
      contacts = allContacts;
    }

    const convByContactId = new Map<string, string>();
    const convByDigits = new Map<string, string>();
    for (const c of conversations || []) {
      convByContactId.set(c.contact_id, c.id);
      const cPhone = (c.contact as { phone?: string | null } | null)?.phone;
      const digits = sanitizePhoneForMeta(cPhone || '');
      if (digits) convByDigits.set(digits, c.id);
    }

    const leadItems = (leads || [])
      .map((l) => {
        const digits = sanitizePhoneForMeta(l.phone || '');
        const existingConversationId =
          (l.conversation_id as string | null | undefined) ||
          (l.contact_id ? convByContactId.get(l.contact_id as string) : undefined) ||
          (digits ? convByDigits.get(digits) : undefined) ||
          null;
        return {
          kind: 'lead' as const,
          id: l.id,
          name: l.full_name || l.phone || 'Lead',
          phone: toPlusE164(l.phone) || l.phone || '',
          subtitle: [l.course, l.college].filter(Boolean).join(' • ') || l.email || 'CRM Lead',
          status: l.status,
          existingConversationId,
        };
      })
      .filter((item) => {
        if (!item.phone) return false;
        if (!q) return true;
        return (
          item.name.toLowerCase().includes(q) ||
          item.phone.toLowerCase().includes(q) ||
          item.subtitle.toLowerCase().includes(q)
        );
      });

    const leadPhones = new Set(
      leadItems.map((l) => sanitizePhoneForMeta(l.phone)).filter(Boolean)
    );

    const contactItems = (contacts || [])
      .map((c) => {
        const digits = sanitizePhoneForMeta(c.phone || '');
        return {
          kind: 'contact' as const,
          id: c.id,
          name: c.name || c.phone || 'Contact',
          phone: c.phone || '',
          subtitle: c.company || c.email || 'Saved Contact',
          status: 'contact',
          existingConversationId:
            convByContactId.get(c.id) ?? (digits ? (convByDigits.get(digits) ?? null) : null),
        };
      })
      .filter((item) => {
        const digits = sanitizePhoneForMeta(item.phone);
        if (!item.phone || (digits && leadPhones.has(digits))) return false;
        if (!q) return true;
        return (
          item.name.toLowerCase().includes(q) ||
          item.phone.toLowerCase().includes(q) ||
          item.subtitle.toLowerCase().includes(q)
        );
      });

    return NextResponse.json({
      items: [...leadItems, ...contactItems].slice(0, 60),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * POST /api/inbox/start-chat
 * Finds or creates contact + conversation for a lead, contact, or phone number,
 * and returns the normalized Conversation ready to open inside Inbox.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('agent');
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const admin = supabaseAdmin();
    let contactId: string | null = null;
    let verifiedAssignedLeadId: string | null = null;
    let verifiedLeadNeedsConvLink = false;
    let desiredAssigneeId: string = userId;

    if (typeof body.contactId === 'string' && body.contactId.trim()) {
      const cid = body.contactId.trim();
      const { data: contactRow } = await admin
        .from('contacts')
        .select('id')
        .eq('id', cid)
        .eq('account_id', accountId)
        .maybeSingle();

      if (!contactRow) {
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
      }

      if (role === 'agent') {
        const [{ data: ownedConv }, { data: ownedLead }] = await Promise.all([
          admin
            .from('conversations')
            .select('id')
            .eq('account_id', accountId)
            .eq('contact_id', cid)
            .eq('assigned_agent_id', userId)
            .maybeSingle(),
          admin
            .from('meta_lead_logs')
            .select('id')
            .eq('account_id', accountId)
            .eq('contact_id', cid)
            .eq('assigned_to', userId)
            .limit(1)
            .maybeSingle(),
        ]);
        if (!ownedConv && !ownedLead) {
          return NextResponse.json(
            { error: 'Permission denied: you can only message contacts allocated to you' },
            { status: 403 }
          );
        }
      }
      contactId = contactRow.id;
    } else if (typeof body.leadId === 'string' && body.leadId.trim()) {
      const { data: leadRow } = await admin
        .from('meta_lead_logs')
        .select('id, full_name, phone, email, assigned_to, contact_id, conversation_id')
        .eq('id', body.leadId.trim())
        .eq('account_id', accountId)
        .maybeSingle();

      if (!leadRow) {
        return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
      }
      if (role === 'agent' && leadRow.assigned_to !== userId) {
        return NextResponse.json(
          { error: 'Permission denied: you can only message leads assigned to you' },
          { status: 403 }
        );
      }

      const e164 = toPlusE164(leadRow.phone);
      if (!e164) {
        return NextResponse.json(
          {
            error:
              'Lead phone number is missing a country code (expected format like +919876543210)',
          },
          { status: 400 }
        );
      }
      const contactRes = await findOrCreateContact(admin, accountId, userId, {
        phone: e164,
        name: leadRow.full_name || e164,
        email: leadRow.email || undefined,
      });
      contactId = contactRes.id;
      verifiedAssignedLeadId = leadRow.id;
      verifiedLeadNeedsConvLink = !leadRow.conversation_id || !leadRow.contact_id;
      if (leadRow.assigned_to) {
        desiredAssigneeId = leadRow.assigned_to;
      }
    } else if (typeof body.phone === 'string' && body.phone.trim()) {
      const e164 = toPlusE164(body.phone);
      if (!e164) {
        return NextResponse.json(
          {
            error:
              'Enter a valid international phone number including country code (e.g. +919876543210)',
          },
          { status: 400 }
        );
      }
      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim()
          : e164;
      const contactRes = await findOrCreateContact(admin, accountId, userId, {
        phone: e164,
        name,
      });
      contactId = contactRes.id;

      if (role === 'agent') {
        const { data: matchingLead } = await admin
          .from('meta_lead_logs')
          .select('id, assigned_to')
          .eq('account_id', accountId)
          .or(`contact_id.eq.${contactId},phone.eq.${e164}`)
          .limit(1)
          .maybeSingle();

        if (matchingLead?.assigned_to && matchingLead.assigned_to !== userId) {
          return NextResponse.json(
            { error: 'Permission denied: this lead belongs to another agent' },
            { status: 403 }
          );
        }
      }
    } else {
      return NextResponse.json(
        { error: 'leadId, contactId, or phone is required' },
        { status: 400 }
      );
    }

    // Find or create conversation for this contact
    const loadConv = async () => {
      const { data } = await admin
        .from('conversations')
        .select(CONVERSATION_SELECT)
        .eq('account_id', accountId)
        .eq('contact_id', contactId!)
        .maybeSingle();
      return data;
    };

    let convRow = await loadConv();
    if (!convRow) {
      const { error: insErr } = await admin.from('conversations').insert({
        account_id: accountId,
        user_id: userId,
        contact_id: contactId,
        status: 'open',
        assigned_agent_id: desiredAssigneeId,
        unread_count: 0,
      });

      if (insErr && !isUniqueViolation(insErr)) {
        return NextResponse.json(
          { error: `Failed to start conversation: ${insErr.message}` },
          { status: 500 }
        );
      }
      convRow = await loadConv();
    } else if (role === 'agent') {
      if (convRow.assigned_agent_id && convRow.assigned_agent_id !== userId) {
        return NextResponse.json(
          { error: 'Permission denied: this conversation is assigned to another agent' },
          { status: 403 }
        );
      }
      if (!convRow.assigned_agent_id) {
        await admin
          .from('conversations')
          .update({ assigned_agent_id: userId })
          .eq('id', convRow.id);
        convRow = await loadConv();
      }
    } else if (!convRow.assigned_agent_id) {
      await admin
        .from('conversations')
        .update({ assigned_agent_id: desiredAssigneeId })
        .eq('id', convRow.id);
      convRow = await loadConv();
    }

    if (!convRow) {
      return NextResponse.json(
        { error: 'Could not load conversation' },
        { status: 500 }
      );
    }

    if (verifiedAssignedLeadId && verifiedLeadNeedsConvLink) {
      await admin
        .from('meta_lead_logs')
        .update({
          contact_id: contactId,
          conversation_id: convRow.id,
        })
        .eq('id', verifiedAssignedLeadId);
    }

    return NextResponse.json({
      conversation: normalizeConversation(convRow),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
