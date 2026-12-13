'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Mail,
  MessageSquare,
  Send,
  Sparkles,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  Search,
  CheckSquare,
  Square,
  Smartphone,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

interface LeadRow {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
  college: string | null;
  course: string | null;
  city: string | null;
  campaign_name: string | null;
  whatsapp_sent: boolean;
  ai_followup_status: string | null;
  error_message: string | null;
  assigned_to: string | null;
  created_at: string;
  raw_data?: {
    email_delivery?: {
      sent?: boolean;
      subject?: string;
    };
    welcome_whatsapp_draft?: string;
    welcome_email_draft?: {
      subject?: string;
      text?: string;
    };
  } | null;
}

interface ReadinessState {
  role: string;
  counselorName: string;
  whatsapp: {
    qrConnected: boolean;
    phoneNumber: string | null;
    pushName: string | null;
    bridgeConfigured: boolean;
  };
  email: {
    configured: boolean;
    autoEmailEnabled: boolean;
    fromEmail: string | null;
  };
}

export function AgentFollowUpPanel() {
  const [readiness, setReadiness] = useState<ReadinessState | null>(null);
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'wa_pending' | 'email_pending'>('all');
  const [scope, setScope] = useState<'my' | 'all'>('my');

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null);

  const [sendEmail, setSendEmail] = useState(true);
  const [sendWhatsApp, setSendWhatsApp] = useState(true);
  const [latestNoteText, setLatestNoteText] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailText, setEmailText] = useState('');
  const [whatsappText, setWhatsappText] = useState('');

  const [generating, setGenerating] = useState(false);
  const [sending, setSending] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [readyRes, leadsRes] = await Promise.all([
        fetch('/api/agents/followup'),
        fetch(`/api/leads?tab=${scope}`),
      ]);
      const readyData = await readyRes.json().catch(() => null);
      const leadsData = await leadsRes.json().catch(() => null);

      if (readyRes.ok && readyData) {
        setReadiness(readyData);
      }
      if (leadsRes.ok && Array.isArray(leadsData?.leads)) {
        setLeads(leadsData.leads);
        if (!activeLeadId && leadsData.leads.length > 0) {
          setActiveLeadId(leadsData.leads[0].id);
        }
      }
    } catch {
      toast.error('Failed to load agent follow-up workspace');
    } finally {
      setLoading(false);
    }
  }, [scope, activeLeadId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (filterMode === 'wa_pending' && l.whatsapp_sent) return false;
      if (filterMode === 'email_pending' && l.raw_data?.email_delivery?.sent) return false;
      if (!q) return true;
      return (
        (l.full_name || '').toLowerCase().includes(q) ||
        (l.phone || '').toLowerCase().includes(q) ||
        (l.email || '').toLowerCase().includes(q) ||
        (l.college || '').toLowerCase().includes(q) ||
        (l.course || '').toLowerCase().includes(q)
      );
    });
  }, [leads, search, filterMode]);

  const activeLead = useMemo(
    () => leads.find((l) => l.id === activeLeadId) || null,
    [leads, activeLeadId]
  );

  // Pre-fill saved welcome drafts when switching active lead
  useEffect(() => {
    if (!activeLead) return;
    setEmailSubject(activeLead.raw_data?.welcome_email_draft?.subject || '');
    setEmailText(activeLead.raw_data?.welcome_email_draft?.text || '');
    setWhatsappText(activeLead.raw_data?.welcome_whatsapp_draft || '');
  }, [activeLead]);

  const isBulkMode = selectedIds.length > 1;
  const targetIds = selectedIds.length > 0 ? selectedIds : activeLeadId ? [activeLeadId] : [];

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === filteredLeads.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredLeads.map((l) => l.id));
    }
  };

  const handleGeneratePreview = async () => {
    const previewLeadId = activeLeadId || targetIds[0];
    if (!previewLeadId) {
      toast.error('Select a lead first');
      return;
    }

    setGenerating(true);
    try {
      const res = await fetch('/api/agents/followup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          leadId: previewLeadId,
          latestNoteText: latestNoteText.trim() || undefined,
          customSubject: emailSubject.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Failed to generate follow-up preview');
        return;
      }
      if (data.email) {
        setEmailSubject(data.email.subject || '');
        setEmailText(data.email.text || '');
      }
      if (data.whatsapp) {
        setWhatsappText(data.whatsapp.text || '');
      }
      toast.success('AI follow-up Email & WhatsApp draft generated');
    } catch {
      toast.error('Failed to generate follow-up draft');
    } finally {
      setGenerating(false);
    }
  };

  const handleSendFollowUp = async () => {
    if (targetIds.length === 0) {
      toast.error('Select at least one lead to follow up');
      return;
    }
    if (!sendEmail && !sendWhatsApp) {
      toast.error('Enable Email and/or WhatsApp channel');
      return;
    }

    setSending(true);
    try {
      const res = await fetch('/api/agents/followup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send',
          leadIds: targetIds,
          sendEmail,
          sendWhatsApp,
          latestNoteText: latestNoteText.trim() || undefined,
          customSubject: !isBulkMode ? emailSubject.trim() || undefined : undefined,
          customEmailText: !isBulkMode ? emailText.trim() || undefined : undefined,
          whatsappText: !isBulkMode ? whatsappText.trim() || undefined : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Failed to send follow-up');
        return;
      }

      toast.success(
        `Follow-up complete: ${data.emailSentCount || 0} email(s) sent, ${data.whatsappSentCount || 0} WhatsApp message(s) sent.`
      );
      setSelectedIds([]);
      await loadData();
    } catch {
      toast.error('Failed to send follow-up');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Readiness Banner */}
      <div className="grid gap-3 md:grid-cols-2">
        <Card>
          <CardContent className="flex items-center justify-between py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600">
                <Smartphone className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-medium">Agent WhatsApp Sender</p>
                <p className="text-xs text-muted-foreground">
                  {readiness?.whatsapp.qrConnected
                    ? `Connected: ${readiness.whatsapp.phoneNumber || 'WhatsApp QR'}`
                    : readiness?.role === 'agent'
                      ? 'Scan your WhatsApp QR in Inbox to send from your number'
                      : 'Using Cloud API / connected QR'}
                </p>
              </div>
            </div>
            {readiness?.whatsapp.qrConnected ? (
              <Badge className="bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/15">
                Connected
              </Badge>
            ) : (
              <Link href="/inbox">
                <Button variant="outline" size="sm">Connect QR</Button>
              </Link>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600">
                <Mail className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-medium">Email Follow-Up (Resend)</p>
                <p className="text-xs text-muted-foreground">
                  {readiness?.email.configured
                    ? `From: ${readiness.email.fromEmail || 'Configured'}`
                    : 'Email API key not configured yet'}
                </p>
              </div>
            </div>
            {readiness?.email.configured ? (
              <Badge className="bg-blue-500/15 text-blue-700 hover:bg-blue-500/15">
                Ready
              </Badge>
            ) : (
              <Link href="/settings">
                <Button variant="outline" size="sm">Setup Email</Button>
              </Link>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Main 2-column Follow-Up Workspace */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Leads Queue */}
        <Card className="lg:col-span-5">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Assigned Leads</CardTitle>
                <CardDescription>
                  Select one or multiple leads to send Email & WhatsApp follow-ups
                </CardDescription>
              </div>
              <Button variant="ghost" size="icon" onClick={() => void loadData()} disabled={loading}>
                <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
              </Button>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[160px]">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search lead, phone, course..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              {readiness?.role !== 'agent' && (
                <Button
                  variant={scope === 'my' ? 'secondary' : 'outline'}
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => setScope((s) => (s === 'my' ? 'all' : 'my'))}
                >
                  {scope === 'my' ? 'My Leads' : 'All Leads'}
                </Button>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1">
                {(
                  [
                    ['all', 'All'],
                    ['wa_pending', 'WA Pending'],
                    ['email_pending', 'Email Pending'],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    variant={filterMode === key ? 'secondary' : 'ghost'}
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => setFilterMode(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={toggleSelectAll}
              >
                {selectedIds.length === filteredLeads.length && filteredLeads.length > 0
                  ? 'Clear All'
                  : 'Select All'}
              </Button>
            </div>
          </CardHeader>

          <CardContent className="max-h-[540px] space-y-2 overflow-y-auto pt-0">
            {filteredLeads.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {loading ? 'Loading leads...' : 'No assigned leads match your filter.'}
              </p>
            ) : (
              filteredLeads.map((lead) => {
                const isSelected = selectedIds.includes(lead.id);
                const isActive = activeLeadId === lead.id;
                const emailDelivered = Boolean(lead.raw_data?.email_delivery?.sent);
                return (
                  <div
                    key={lead.id}
                    onClick={() => setActiveLeadId(lead.id)}
                    className={cn(
                      'flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors',
                      isActive ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                    )}
                  >
                    <button
                      type="button"
                      className="mt-0.5 text-muted-foreground hover:text-primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelect(lead.id);
                      }}
                    >
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4 text-primary" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-medium">{lead.full_name || 'Student'}</p>
                        <div className="flex shrink-0 items-center gap-1">
                          {lead.whatsapp_sent ? (
                            <Badge variant="outline" className="border-emerald-500/40 text-emerald-700 text-[10px]">
                              <CheckCircle2 className="mr-1 h-2.5 w-2.5" /> WA
                            </Badge>
                          ) : lead.ai_followup_status === 'failed' ? (
                            <Badge variant="outline" className="border-destructive/40 text-destructive text-[10px]">
                              <AlertCircle className="mr-1 h-2.5 w-2.5" /> WA
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-muted-foreground text-[10px]">
                              <Clock className="mr-1 h-2.5 w-2.5" /> WA
                            </Badge>
                          )}
                          {emailDelivered ? (
                            <Badge variant="outline" className="border-blue-500/40 text-blue-700 text-[10px]">
                              <Mail className="mr-1 h-2.5 w-2.5" /> Sent
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-muted-foreground text-[10px]">
                              <Mail className="mr-1 h-2.5 w-2.5" /> Pending
                            </Badge>
                          )}
                        </div>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {[lead.course, lead.college].filter(Boolean).join(' • ') || 'Admissions Inquiry'}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {lead.phone} {lead.email ? `• ${lead.email}` : ''}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Right: Follow-Up Composer */}
        <Card className="lg:col-span-7">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  {isBulkMode
                    ? `Bulk Follow-Up (${selectedIds.length} leads selected)`
                    : activeLead
                      ? `Follow-Up: ${activeLead.full_name}`
                      : 'Email & WhatsApp Follow-Up'}
                </CardTitle>
                <CardDescription>
                  {isBulkMode
                    ? 'Each selected lead will receive a personalized follow-up on the enabled channels.'
                    : activeLead
                      ? `${activeLead.phone}${activeLead.email ? ` • ${activeLead.email}` : ''}`
                      : 'Select a lead on the left to compose or generate a follow-up.'}
                </CardDescription>
              </div>
              {!isBulkMode && activeLead && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleGeneratePreview}
                  disabled={generating}
                >
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                  {generating ? 'Generating...' : 'Generate AI Follow-Up'}
                </Button>
              )}
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {/* Channel Toggles */}
            <div className="flex flex-wrap gap-4 rounded-lg border bg-muted/30 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Switch checked={sendWhatsApp} onCheckedChange={setSendWhatsApp} />
                <MessageSquare className="h-4 w-4 text-emerald-600" />
                <span>Send WhatsApp</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Switch checked={sendEmail} onCheckedChange={setSendEmail} />
                <Mail className="h-4 w-4 text-blue-600" />
                <span>Send Email</span>
              </label>
            </div>

            {/* Optional Counseling Context */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                Counseling Note / Follow-Up Context (optional)
              </label>
              <Input
                value={latestNoteText}
                onChange={(e) => setLatestNoteText(e.target.value)}
                placeholder="e.g., Discussed 30% merit scholarship & campus hostel options; share fee breakdown"
              />
            </div>

            {/* WhatsApp Message Box */}
            {sendWhatsApp && !isBulkMode && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  WhatsApp Message
                </label>
                <Textarea
                  rows={4}
                  value={whatsappText}
                  onChange={(e) => setWhatsappText(e.target.value)}
                  placeholder="Click 'Generate AI Follow-Up' or type a personalized WhatsApp follow-up message..."
                />
              </div>
            )}

            {/* Email Subject & Body */}
            {sendEmail && !isBulkMode && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    Email Subject
                  </label>
                  <Input
                    value={emailSubject}
                    onChange={(e) => setEmailSubject(e.target.value)}
                    placeholder="Subject line for follow-up email..."
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    Email Body
                  </label>
                  <Textarea
                    rows={6}
                    value={emailText}
                    onChange={(e) => setEmailText(e.target.value)}
                    placeholder="Click 'Generate AI Follow-Up' or write your personalized email body..."
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                onClick={handleSendFollowUp}
                disabled={sending || targetIds.length === 0 || (!sendEmail && !sendWhatsApp)}
              >
                <Send className="mr-1.5 h-4 w-4" />
                {sending
                  ? 'Sending...'
                  : isBulkMode
                    ? `Send Follow-Up to ${targetIds.length} Leads`
                    : 'Send Follow-Up'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
