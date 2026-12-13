import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { toErrorResponse } from '@/lib/auth/account';
import { loadAiConfig } from '@/lib/ai/config';
import { loadEmailConfig } from '@/lib/email/config';
import { sendEmailWithResend } from '@/lib/email/resend';
import {
  generateNotesFollowUpEmail,
  sendLeadFollowUpEmail,
  type FollowUpEmailContext,
} from '@/lib/email/follow-up';
import {
  buildLeadWelcomeWhatsAppText,
  sendLeadWhatsAppMessage,
} from '@/lib/leads/meta-leads';
import { parseLeadNotes, serializeLeadNotes, type LeadNote } from '@/lib/leads/notes';
import {
  getBridgeSessionStatus,
  loadAgentQrSession,
  loadBridgeConfig,
  makeAgentSessionId,
  saveAgentQrSession,
} from '@/lib/whatsapp/agent-qr';
import { getWorkspaceWhatsAppPhone } from '@/lib/whatsapp/wa-phone';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function getAdminClient() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

async function resolveAgentQrStatus(
  admin: ReturnType<typeof getAdminClient>,
  accountId: string,
  userId: string
) {
  let qrSession = await loadAgentQrSession(admin, accountId, userId).catch(() => null);
  const bridgeCfg = await loadBridgeConfig(admin, accountId).catch(() => null);

  if (qrSession?.status !== 'connected' && bridgeCfg) {
    const live = await getBridgeSessionStatus(
      bridgeCfg,
      makeAgentSessionId(accountId, userId)
    ).catch(() => null);
    if (live?.status === 'connected') {
      qrSession = await saveAgentQrSession(admin, accountId, userId, {
        status: 'connected',
        phoneNumber: live.phoneNumber,
        pushName: live.pushName,
        jid: live.jid,
        connectedAt: live.connectedAt || new Date().toISOString(),
        lastError: null,
      });
    }
  }

  return { qrSession, bridgeCfg };
}

function buildFollowUpWhatsAppMessage(params: {
  lead: Record<string, unknown>;
  counselorName?: string | null;
  latestNoteText?: string;
}): string {
  const { lead, counselorName, latestNoteText } = params;
  const fullName = typeof lead.full_name === 'string' ? lead.full_name : 'Student';
  const college = typeof lead.college === 'string' ? lead.college : null;
  const course = typeof lead.course === 'string' ? lead.course : null;
  const note = latestNoteText?.trim();

  if (note) {
    const program = [course, college].filter(Boolean).join(' at ');
    return `Hi ${fullName}! ${counselorName ? `This is ${counselorName} from GEMS Education.` : 'Following up from GEMS Education.'}${program ? ` Regarding your ${program} inquiry:` : ''} ${note}\n\nFeel free to reply here so we can assist you right away!`;
  }

  const rawData =
    lead.raw_data && typeof lead.raw_data === 'object'
      ? (lead.raw_data as Record<string, unknown>)
      : null;
  if (rawData && typeof rawData.welcome_whatsapp_draft === 'string' && rawData.welcome_whatsapp_draft.trim()) {
    return rawData.welcome_whatsapp_draft.trim();
  }

  return buildLeadWelcomeWhatsAppText({
    fullName,
    college,
    course,
    counselorName,
  });
}

function wrapCustomEmailHtml(params: {
  subject: string;
  bodyText: string;
  counselorName: string;
  counselorPhone: string;
  waLink: string;
}): string {
  const escapedParagraphs = params.bodyText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 14px 0;line-height:1.6;color:#334155;">${p
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/\n/g, '<br/>')}</p>`
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${params.subject}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#1e293b;">
  <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:linear-gradient(135deg,#1e3a8a 0%,#2563eb 100%);color:#fff;padding:24px 28px;">
      <h1 style="margin:0;font-size:20px;font-weight:700;">GEMS Education Admissions</h1>
      <p style="margin:6px 0 0 0;font-size:13px;opacity:0.9;">Counselor Follow-Up</p>
    </div>
    <div style="padding:28px;">
      ${escapedParagraphs}
      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:16px;margin-top:24px;">
        <div style="font-size:11px;text-transform:uppercase;font-weight:700;color:#64748b;letter-spacing:0.05em;">Your Admissions Counselor</div>
        <div style="font-size:15px;font-weight:700;color:#0f172a;margin-top:4px;">${params.counselorName}</div>
        ${params.counselorPhone ? `<div style="font-size:13px;color:#475569;margin-top:2px;">WhatsApp / Phone: ${params.counselorPhone}</div>` : ''}
        ${params.waLink ? `<a href="${params.waLink}" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;padding:10px 18px;font-weight:600;border-radius:6px;margin-top:10px;font-size:13px;">Chat on WhatsApp</a>` : ''}
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * GET /api/agents/followup
 * Returns the calling agent's WhatsApp QR & Email readiness for follow-ups.
 */
export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = getAdminClient();
    const { data: profile } = await admin
      .from('profiles')
      .select('account_id, account_role, full_name, email')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile?.account_id) {
      return NextResponse.json({ error: 'No active workspace found' }, { status: 400 });
    }

    const accountId = profile.account_id;
    const [{ qrSession, bridgeCfg }, emailConfig] = await Promise.all([
      resolveAgentQrStatus(admin, accountId, user.id),
      loadEmailConfig(admin, accountId).catch(() => null),
    ]);

    return NextResponse.json({
      role: profile.account_role,
      counselorName: profile.full_name || profile.email || 'Agent',
      whatsapp: {
        qrConnected: qrSession?.status === 'connected',
        phoneNumber: qrSession?.phoneNumber || null,
        pushName: qrSession?.pushName || null,
        bridgeConfigured: Boolean(bridgeCfg),
      },
      email: {
        configured: Boolean(emailConfig?.apiKey),
        autoEmailEnabled: Boolean(emailConfig?.autoEmailEnabled),
        fromEmail: emailConfig?.fromEmail || null,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/agents/followup
 * Generates preview or dispatches Email + WhatsApp follow-ups for an agent's assigned leads.
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = getAdminClient();
    const { data: profile } = await admin
      .from('profiles')
      .select('account_id, account_role, full_name, email')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile?.account_id) {
      return NextResponse.json({ error: 'No active workspace found' }, { status: 400 });
    }

    const accountId = profile.account_id;
    const isAgent = profile.account_role === 'agent';
    const body = await request.json().catch(() => ({}));
    const action = body.action === 'preview' || body.previewOnly === true ? 'preview' : 'send';

    // Preview mode (single lead)
    if (action === 'preview') {
      const leadId = String(body.leadId || '').trim();
      if (!leadId) {
        return NextResponse.json({ error: 'leadId is required' }, { status: 400 });
      }

      const { data: lead, error: leadErr } = await admin
        .from('meta_lead_logs')
        .select('*')
        .eq('id', leadId)
        .eq('account_id', accountId)
        .maybeSingle();

      if (leadErr || !lead) {
        return NextResponse.json({ error: 'Lead record not found' }, { status: 404 });
      }

      if (isAgent && lead.assigned_to !== user.id) {
        return NextResponse.json(
          { error: 'Permission denied: you can only preview follow-ups for leads assigned to you' },
          { status: 403 }
        );
      }

      const [{ qrSession }, aiConfig, waPhone] = await Promise.all([
        resolveAgentQrStatus(admin, accountId, user.id),
        loadAiConfig(admin, accountId).catch(() => null),
        getWorkspaceWhatsAppPhone(admin, accountId),
      ]);

      const counselorName = profile.full_name || 'Senior Admissions Counselor';
      const counselorPhone = qrSession?.phoneNumber || waPhone.displayPhone;
      const counselorEmail = profile.email || undefined;

      let emailPreview: {
        available: boolean;
        subject: string;
        html: string;
        text: string;
        source: 'ai' | 'fallback';
        recipient: string | null;
      } = {
        available: false,
        subject: '',
        html: '',
        text: '',
        source: 'fallback',
        recipient: lead.email || null,
      };

      if (lead.email && String(lead.email).includes('@')) {
        const context: FollowUpEmailContext = {
          studentName: lead.full_name,
          studentEmail: lead.email,
          studentPhone: lead.phone,
          college: lead.college,
          course: lead.course,
          city: lead.city,
          campaignName: lead.campaign_name,
          counselorName,
          counselorPhone,
          counselorEmail,
          notes: parseLeadNotes(lead.notes),
          latestNoteText: typeof body.latestNoteText === 'string' ? body.latestNoteText : undefined,
          customSubject: typeof body.customSubject === 'string' ? body.customSubject : undefined,
        };
        const generated = await generateNotesFollowUpEmail(context, aiConfig);
        emailPreview = {
          available: true,
          subject: generated.subject,
          html: generated.html,
          text: generated.text,
          source: generated.source,
          recipient: lead.email,
        };
      }

      const whatsappText = buildFollowUpWhatsAppMessage({
        lead,
        counselorName,
        latestNoteText: typeof body.latestNoteText === 'string' ? body.latestNoteText : undefined,
      });

      return NextResponse.json({
        success: true,
        email: emailPreview,
        whatsapp: {
          available: Boolean(lead.phone),
          text: whatsappText,
          phone: lead.phone || null,
          channel: qrSession?.status === 'connected' ? 'agent_qr' : 'cloud_api',
          connectedPhone: qrSession?.phoneNumber || null,
        },
      });
    }

    // Send mode (single or bulk assigned leads)
    const rawIds: string[] = Array.isArray(body.leadIds)
      ? body.leadIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : body.leadId
        ? [String(body.leadId).trim()]
        : [];

    if (rawIds.length === 0) {
      return NextResponse.json({ error: 'At least one leadId is required' }, { status: 400 });
    }

    const sendEmail = body.sendEmail !== false;
    const sendWhatsApp = body.sendWhatsApp !== false;
    if (!sendEmail && !sendWhatsApp) {
      return NextResponse.json({ error: 'Select Email and/or WhatsApp to send' }, { status: 400 });
    }

    const { data: leads, error: leadsErr } = await admin
      .from('meta_lead_logs')
      .select('*')
      .eq('account_id', accountId)
      .in('id', rawIds.slice(0, 50));

    if (leadsErr) {
      return NextResponse.json({ error: leadsErr.message }, { status: 500 });
    }

    if (!leads || leads.length === 0) {
      return NextResponse.json({ error: 'No matching leads found' }, { status: 404 });
    }

    if (isAgent) {
      const unauthorized = leads.find((l) => l.assigned_to !== user.id);
      if (unauthorized) {
        return NextResponse.json(
          { error: 'Permission denied: you can only send follow-ups to leads assigned to you' },
          { status: 403 }
        );
      }
    }

    const { qrSession, bridgeCfg } = await resolveAgentQrStatus(admin, accountId, user.id);
    const whatsappChannel: 'agent_qr' | 'cloud_api' =
      qrSession?.status === 'connected' ? 'agent_qr' : 'cloud_api';

    if (sendWhatsApp && isAgent && whatsappChannel !== 'agent_qr' && bridgeCfg) {
      return NextResponse.json(
        {
          error:
            'Your personal WhatsApp is not connected yet. Scan your WhatsApp QR first to send WhatsApp follow-ups.',
        },
        { status: 400 }
      );
    }

    const customSubject = typeof body.customSubject === 'string' && body.customSubject.trim()
      ? body.customSubject.trim()
      : undefined;
    const customEmailText = typeof body.customEmailText === 'string' && body.customEmailText.trim()
      ? body.customEmailText.trim()
      : undefined;
    const customWhatsappText = typeof body.whatsappText === 'string' && body.whatsappText.trim()
      ? body.whatsappText.trim()
      : undefined;
    const latestNoteText = typeof body.latestNoteText === 'string' && body.latestNoteText.trim()
      ? body.latestNoteText.trim()
      : undefined;

    const emailConfig = sendEmail && customEmailText ? await loadEmailConfig(admin, accountId) : null;
    const waPhone = sendEmail && customEmailText ? await getWorkspaceWhatsAppPhone(admin, accountId) : null;
    const counselorName = profile.full_name || 'Senior Admissions Counselor';

    let emailSentCount = 0;
    let whatsappSentCount = 0;
    let failedCount = 0;

    const results: Array<{
      leadId: string;
      fullName: string;
      emailSent: boolean;
      emailError?: string;
      whatsappSent: boolean;
      whatsappError?: string;
    }> = [];

    for (const lead of leads) {
      let emailSent = false;
      let emailError: string | undefined;
      let whatsappSent = false;
      let whatsappError: string | undefined;

      if (sendEmail) {
        if (!lead.email || !String(lead.email).includes('@')) {
          emailError = 'No valid email address on lead';
        } else if (customEmailText && leads.length === 1) {
          if (!emailConfig?.apiKey) {
            emailError = 'Email (Resend API key) is not configured in Settings';
          } else {
            const subject = customSubject || `Admissions Follow-Up — ${lead.college || lead.course || 'GEMS Education'}`;
            const html = wrapCustomEmailHtml({
              subject,
              bodyText: customEmailText,
              counselorName,
              counselorPhone: qrSession?.phoneNumber || waPhone?.displayPhone || '',
              waLink: waPhone?.waLink || '',
            });
            const res = await sendEmailWithResend({
              apiKey: emailConfig.apiKey,
              from: emailConfig.fromEmail,
              to: lead.email,
              subject,
              html,
              text: customEmailText,
              replyTo: emailConfig.replyToEmail || profile.email || undefined,
            });
            if (res.success) {
              emailSent = true;
              emailSentCount++;
              const currentNotes = parseLeadNotes(lead.notes);
              const now = new Date().toISOString();
              const note: LeadNote = {
                id: crypto.randomUUID(),
                text: `📧 Agent follow-up email sent to ${lead.email} ("${subject}").`,
                author_name: counselorName,
                author_type: 'counselor',
                created_at: now,
              };
              const rawData =
                lead.raw_data && typeof lead.raw_data === 'object'
                  ? (lead.raw_data as Record<string, unknown>)
                  : {};
              await admin
                .from('meta_lead_logs')
                .update({
                  notes: serializeLeadNotes([...currentNotes, note]),
                  raw_data: {
                    ...rawData,
                    email_delivery: {
                      sent: true,
                      sent_at: now,
                      message_id: res.id,
                      to: lead.email,
                      subject,
                    },
                  },
                  updated_at: now,
                })
                .eq('id', lead.id);
            } else {
              emailError = res.error || 'Failed to send email';
            }
          }
        } else {
          const emailRes = await sendLeadFollowUpEmail({
            admin,
            accountId,
            leadId: lead.id,
            currentUserId: user.id,
            latestNoteText,
            customSubject,
          });
          if (emailRes.success) {
            emailSent = true;
            emailSentCount++;
          } else {
            emailError = emailRes.error || 'Failed to send email';
          }
        }
      }

      if (sendWhatsApp) {
        if (!lead.phone) {
          whatsappError = 'No phone number on lead';
        } else {
          const msgText =
            leads.length === 1 && customWhatsappText
              ? customWhatsappText
              : buildFollowUpWhatsAppMessage({
                  lead,
                  counselorName,
                  latestNoteText,
                });

          const waRes = await sendLeadWhatsAppMessage({
            admin,
            accountId,
            leadId: lead.id,
            senderUserId: user.id,
            channel: whatsappChannel,
            messageText: msgText,
          });

          if (waRes.success) {
            whatsappSent = true;
            whatsappSentCount++;
          } else {
            whatsappError = waRes.error || 'Failed to send WhatsApp';
          }
        }
      }

      if ((sendEmail && !emailSent) || (sendWhatsApp && !whatsappSent)) {
        failedCount++;
      }

      results.push({
        leadId: lead.id,
        fullName: lead.full_name || 'Student',
        emailSent,
        emailError,
        whatsappSent,
        whatsappError,
      });
    }

    return NextResponse.json({
      success: true,
      total: leads.length,
      emailSentCount,
      whatsappSentCount,
      failedCount,
      results,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
