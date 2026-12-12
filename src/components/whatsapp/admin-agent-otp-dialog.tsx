'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  MessageSquare,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export interface AdminOtpAgentTarget {
  userId: string;
  fullName: string;
  email?: string | null;
  role?: string;
  status?: string;
  phoneNumber?: string | null;
  pairingCode?: string | null;
  formattedPairingCode?: string | null;
  pairingPhone?: string | null;
}

interface DeliveryFeedback {
  whatsapp?: {
    attempted?: boolean;
    sent?: boolean;
    to?: string;
    channel?: string;
    reason?: string;
  };
  email?: {
    attempted?: boolean;
    sent?: boolean;
    to?: string | null;
    reason?: string;
  };
}

export function AdminAgentOtpDialog({
  open,
  onOpenChange,
  agent,
  teamAgents = [],
  onLinked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: AdminOtpAgentTarget | null;
  teamAgents?: AdminOtpAgentTarget[];
  onLinked?: () => void;
}) {
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [phoneInput, setPhoneInput] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [sendWhatsApp, setSendWhatsApp] = useState(true);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [sending, setSending] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [copied, setCopied] = useState(false);

  const [liveStatus, setLiveStatus] = useState<string>('disconnected');
  const [liveConnectedPhone, setLiveConnectedPhone] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingPhone, setPairingPhone] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<DeliveryFeedback | null>(null);

  const resolvedAgent = useMemo(() => {
    if (agent && (!selectedUserId || selectedUserId === agent.userId)) {
      return agent;
    }
    return teamAgents.find((m) => m.userId === selectedUserId) ?? agent ?? null;
  }, [agent, selectedUserId, teamAgents]);

  useEffect(() => {
    if (!open) return;
    const initialTarget = agent ?? teamAgents[0] ?? null;
    if (!initialTarget) return;
    setSelectedUserId(initialTarget.userId);
    const defaultPhone =
      initialTarget.phoneNumber ||
      (initialTarget.pairingPhone ? `+${initialTarget.pairingPhone}` : '');
    setPhoneInput(defaultPhone);
    setLiveStatus(initialTarget.status || 'disconnected');
    setLiveConnectedPhone(initialTarget.phoneNumber ?? null);
    setPairingCode(
      initialTarget.formattedPairingCode || initialTarget.pairingCode || null
    );
    setPairingPhone(initialTarget.pairingPhone ?? null);
    setReplaceExisting(initialTarget.status === 'connected');
    setDelivery(null);
    setCopied(false);
  }, [open, agent, teamAgents]);

  const pollTargetStatus = useCallback(async () => {
    if (!resolvedAgent?.userId) return;
    try {
      const res = await fetch('/api/whatsapp/agent-session?team=1', {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(json?.teamSessions)) return;
      const found = json.teamSessions.find(
        (m: AdminOtpAgentTarget) => m.userId === resolvedAgent.userId
      );
      if (!found) return;
      setLiveStatus(found.status || 'disconnected');
      setLiveConnectedPhone(found.phoneNumber ?? null);
      if (found.status === 'connected') {
        setPairingCode(null);
        setPairingPhone(null);
        onLinked?.();
      } else if (found.formattedPairingCode || found.pairingCode) {
        setPairingCode(found.formattedPairingCode || found.pairingCode || null);
        setPairingPhone(found.pairingPhone ?? null);
      }
    } catch {
      // ignore polling hiccup
    }
  }, [resolvedAgent?.userId, onLinked]);

  useEffect(() => {
    if (!open || !resolvedAgent?.userId) return;
    if (liveStatus === 'connected' && !replaceExisting) return;
    if (!pairingCode && liveStatus !== 'qr_ready' && liveStatus !== 'connecting') {
      return;
    }
    const timer = window.setInterval(() => {
      void pollTargetStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, resolvedAgent?.userId, liveStatus, replaceExisting, pairingCode, pollTargetStatus]);

  const handleRequestOtp = async () => {
    if (!resolvedAgent?.userId) {
      toast.error('Please select a team agent first');
      return;
    }
    const trimmed = phoneInput.trim();
    if (!trimmed) {
      toast.error('Enter the agent WhatsApp number with + country code (e.g. +919876543210)');
      return;
    }

    setSending(true);
    try {
      const res = await fetch('/api/whatsapp/agent-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'pairing_code',
          targetUserId: resolvedAgent.userId,
          phoneNumber: trimmed,
          forceRestart: replaceExisting || liveStatus === 'connected',
          sendEmail,
          sendWhatsApp,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Could not generate WhatsApp OTP pairing code');
        return;
      }

      const code = json.formattedPairingCode || json.pairingCode || null;
      setPairingCode(code);
      setPairingPhone(json.pairingPhone || trimmed.replace(/\D/g, ''));
      setLiveStatus(json.session?.status || 'qr_ready');
      setLiveConnectedPhone(null);
      setDelivery(json.delivery || null);
      onLinked?.();

      if (json.delivery?.whatsapp?.sent || json.delivery?.email?.sent) {
        toast.success(
          `WhatsApp OTP (${code}) generated and sent to ${resolvedAgent.fullName}!`
        );
      } else {
        toast.success(
          `WhatsApp OTP (${code}) generated — share it with ${resolvedAgent.fullName} to link on their phone.`
        );
      }
    } catch {
      toast.error('Failed to reach WhatsApp bridge');
    } finally {
      setSending(false);
    }
  };

  const handleUnlink = async () => {
    if (!resolvedAgent?.userId) return;
    setUnlinking(true);
    try {
      const res = await fetch(
        `/api/whatsapp/agent-session?userId=${encodeURIComponent(resolvedAgent.userId)}`,
        { method: 'DELETE' }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Failed to unlink agent WhatsApp');
        return;
      }
      setLiveStatus('disconnected');
      setLiveConnectedPhone(null);
      setPairingCode(null);
      setPairingPhone(null);
      setDelivery(null);
      setReplaceExisting(false);
      onLinked?.();
      toast.success(`Unlinked WhatsApp from ${resolvedAgent.fullName}`);
    } finally {
      setUnlinking(false);
    }
  };

  const copyCode = async () => {
    if (!pairingCode) return;
    await navigator.clipboard.writeText(pairingCode);
    setCopied(true);
    toast.success(`Copied OTP ${pairingCode}`);
    setTimeout(() => setCopied(false), 2000);
  };

  const isConnected = liveStatus === 'connected' && !pairingCode;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            Add Agent WhatsApp via OTP
          </DialogTitle>
          <DialogDescription>
            Generate an 8-character WhatsApp Linked Devices pairing code (OTP) for{' '}
            <strong className="text-foreground">
              {resolvedAgent?.fullName || 'an agent'}
            </strong>
            . No QR camera scan needed.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {teamAgents.length > 1 && (
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Team Agent</Label>
              <select
                value={resolvedAgent?.userId || ''}
                onChange={(e) => {
                  const next = teamAgents.find((m) => m.userId === e.target.value);
                  setSelectedUserId(e.target.value);
                  if (next) {
                    setPhoneInput(
                      next.phoneNumber ||
                        (next.pairingPhone ? `+${next.pairingPhone}` : '')
                    );
                    setLiveStatus(next.status || 'disconnected');
                    setLiveConnectedPhone(next.phoneNumber ?? null);
                    setPairingCode(
                      next.formattedPairingCode || next.pairingCode || null
                    );
                    setPairingPhone(next.pairingPhone ?? null);
                    setReplaceExisting(next.status === 'connected');
                    setDelivery(null);
                  }
                }}
                className="flex h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground"
              >
                {teamAgents.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.fullName} ({m.phoneNumber || m.email || m.role || 'agent'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {isConnected && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    Connected: {liveConnectedPhone || 'Active WhatsApp'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {resolvedAgent?.fullName} can send &amp; receive lead WhatsApp messages in Inbox.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleUnlink()}
                disabled={unlinking}
                className="h-8 border-red-500/30 text-xs text-red-400 hover:bg-red-500/10"
              >
                {unlinking ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogOut className="mr-1.5 h-3.5 w-3.5" />
                )}
                Unlink
              </Button>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="admin-agent-wa-phone" className="text-xs text-muted-foreground">
              Agent WhatsApp Number (with + country code)
            </Label>
            <Input
              id="admin-agent-wa-phone"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="+919876543210 or +9779801234567"
              disabled={sending}
              className="font-mono text-sm"
            />
            <p className="text-[11px] text-muted-foreground">
              WhatsApp will send a Linked Devices notification + OTP pairing request to this exact number.
            </p>
          </div>

          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={sendWhatsApp}
                onChange={(e) => setSendWhatsApp(e.target.checked)}
                className="rounded border-border"
              />
              <MessageSquare className="h-3.5 w-3.5 text-emerald-500" />
              <span>Auto-send OTP message from Admin&apos;s connected WhatsApp (if linked)</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={sendEmail}
                onChange={(e) => setSendEmail(e.target.checked)}
                disabled={!resolvedAgent?.email}
                className="rounded border-border"
              />
              <Mail className="h-3.5 w-3.5 text-blue-500" />
              <span>
                Auto-send OTP via Email
                {resolvedAgent?.email ? ` (${resolvedAgent.email})` : ' (no email on profile)'}
              </span>
            </label>
            {isConnected && (
              <label className="flex cursor-pointer items-center gap-2 pt-1 text-amber-400">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                  className="rounded border-border"
                />
                <span>Replace currently connected WhatsApp ({liveConnectedPhone})</span>
              </label>
            )}
          </div>

          {pairingCode && (
            <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Waiting for {resolvedAgent?.fullName} to enter OTP on +{pairingPhone}
                </div>
                <Badge variant="outline" className="text-[10px]">
                  Pending
                </Badge>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
                <span className="font-mono text-2xl font-bold tracking-[0.18em] text-foreground select-all">
                  {pairingCode}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyCode()}
                  className="h-8 gap-1.5 text-xs"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy OTP
                    </>
                  )}
                </Button>
              </div>

              {delivery && (
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  {delivery.whatsapp && (
                    <p>
                      <strong className="text-foreground">WhatsApp notice:</strong>{' '}
                      {delivery.whatsapp.sent
                        ? `Sent to ${delivery.whatsapp.to} via ${delivery.whatsapp.channel}`
                        : delivery.whatsapp.reason || 'Not sent'}
                    </p>
                  )}
                  {delivery.email && (
                    <p>
                      <strong className="text-foreground">Email notice:</strong>{' '}
                      {delivery.email.sent
                        ? `Sent to ${delivery.email.to}`
                        : delivery.email.reason || 'Not sent'}
                    </p>
                  )}
                </div>
              )}

              <ol className="list-inside list-decimal space-y-1 text-xs text-muted-foreground">
                <li>
                  Agent taps the WhatsApp <strong className="text-foreground">Enter code to link new device</strong> notification (or <strong className="text-foreground">Linked Devices → Link a Device → Link with phone number instead</strong>).
                </li>
                <li>
                  Agent enters <strong className="font-mono text-foreground">{pairingCode}</strong> on their phone.
                </li>
                <li>
                  Status above automatically updates to <strong className="text-emerald-500">Connected</strong> within a few seconds.
                </li>
              </ol>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void pollTargetStatus()}
            className="text-xs"
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Check Status
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void handleRequestOtp()}
              disabled={sending || (isConnected && !replaceExisting)}
              className="gap-1.5"
            >
              {sending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Sending OTP...
                </>
              ) : (
                <>
                  <Smartphone className="h-3.5 w-3.5" />
                  {pairingCode ? 'Resend OTP' : 'Send OTP Code'}
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
