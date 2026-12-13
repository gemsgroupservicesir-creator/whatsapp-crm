'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  Server,
  Smartphone,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { AgentQrConnectDialog } from '@/components/whatsapp/agent-qr-connect-dialog';
import {
  AdminAgentOtpDialog,
  type AdminOtpAgentTarget,
} from '@/components/whatsapp/admin-agent-otp-dialog';

interface TeamSessionSummary extends AdminOtpAgentTarget {
  userId: string;
  fullName: string;
  email: string | null;
  role: string;
  status: string;
  phoneNumber: string | null;
  pushName: string | null;
  connectedAt: string | null;
  pairingCode?: string | null;
  formattedPairingCode?: string | null;
  pairingPhone?: string | null;
}

export function WhatsAppBridgeAdminCard({ canEdit }: { canEdit: boolean }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [bridgeOnline, setBridgeOnline] = useState(false);
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [provider, setProvider] = useState<'baileys-bridge' | 'waha' | 'evolution'>('baileys-bridge');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [teamSessions, setTeamSessions] = useState<TeamSessionSummary[]>([]);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [otpModalOpen, setOtpModalOpen] = useState(false);
  const [otpTarget, setOtpTarget] = useState<TeamSessionSummary | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [cfgRes, teamRes] = await Promise.all([
        fetch('/api/whatsapp/bridge/config', { cache: 'no-store' }),
        fetch('/api/whatsapp/agent-session?team=1', { cache: 'no-store' }),
      ]);
      const cfgJson = await cfgRes.json().catch(() => null);
      if (cfgRes.ok && cfgJson) {
        setConfigured(Boolean(cfgJson.configured));
        setBridgeOnline(Boolean(cfgJson.bridgeOnline));
        if (typeof cfgJson.bridgeUrl === 'string') setBridgeUrl(cfgJson.bridgeUrl);
        if (typeof cfgJson.webhookUrl === 'string') setWebhookUrl(cfgJson.webhookUrl);
        if (cfgJson.provider) setProvider(cfgJson.provider);
        setHasApiKey(Boolean(cfgJson.hasApiKey));
      }
      const teamJson = await teamRes.json().catch(() => null);
      if (teamRes.ok && Array.isArray(teamJson?.teamSessions)) {
        setTeamSessions(teamJson.teamSessions);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const hasPendingTeamOtp = teamSessions.some(
    (m) => m.status === 'qr_ready' || m.status === 'connecting'
  );
  useEffect(() => {
    if (!hasPendingTeamOtp) return;
    const id = window.setInterval(() => {
      void loadAll(true);
    }, 4000);
    return () => window.clearInterval(id);
  }, [hasPendingTeamOtp, loadAll]);

  const handleSave = async () => {
    if (!bridgeUrl.trim()) {
      toast.error('Please enter the WhatsApp Bridge URL (e.g. from Railway/Render/Cloudflare Tunnel)');
      return;
    }
    if (!hasApiKey && !apiKey.trim()) {
      toast.error('Bridge API Key is required');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/whatsapp/bridge/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bridgeUrl: bridgeUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          provider,
          defaultChannel: 'agent_qr',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Failed to save QR bridge config');
        return;
      }
      setConfigured(true);
      setBridgeOnline(Boolean(json.bridgeOnline));
      setHasApiKey(true);
      setApiKey('');
      if (json.bridgeOnline) {
        toast.success(`Bridge saved & online (${json.health?.latencyMs ?? 0}ms)`);
      } else {
        toast.warning(
          `Saved, but bridge is unreachable: ${json.health?.error || 'offline'}`
        );
      }
      void loadAll();
    } finally {
      setSaving(false);
    }
  };

  const copyWebhook = async () => {
    if (!webhookUrl) return;
    await navigator.clipboard.writeText(webhookUrl);
    setCopiedWebhook(true);
    setTimeout(() => setCopiedWebhook(false), 2000);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-foreground">
              <QrCode className="h-5 w-5 text-primary" />
              Multi-Agent WhatsApp Web (QR Scan Bridge)
            </CardTitle>
            <CardDescription className="mt-1">
              Allow every team agent to scan their existing personal or business WhatsApp via QR and send directly inside Inbox (independent of Meta Cloud API limits).
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {loading ? (
              <Badge variant="outline" className="gap-1 text-xs">
                <Loader2 className="h-3 w-3 animate-spin" />
                Checking
              </Badge>
            ) : bridgeOnline ? (
              <Badge className="gap-1 bg-emerald-600 text-xs text-white hover:bg-emerald-600">
                <Wifi className="h-3 w-3" />
                Bridge Online
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="gap-1 border-amber-500/40 bg-amber-500/10 text-xs text-amber-400"
              >
                <WifiOff className="h-3 w-3" />
                {configured ? 'Bridge Offline' : 'Not Configured'}
              </Badge>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setQrModalOpen(true)}
              className="h-8 text-xs"
            >
              <QrCode className="mr-1.5 h-3.5 w-3.5" />
              Scan My QR
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="wa-bridge-url" className="text-muted-foreground">
              Bridge Server URL
            </Label>
            <Input
              id="wa-bridge-url"
              value={bridgeUrl}
              onChange={(e) => setBridgeUrl(e.target.value)}
              disabled={!canEdit || saving}
              placeholder="https://your-bridge.trycloudflare.com"
              className="bg-muted border-border font-mono text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wa-bridge-key" className="text-muted-foreground">
              Bridge API Key
            </Label>
            <Input
              id="wa-bridge-key"
              name="wa_bridge_api_key"
              type="password"
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              disabled={!canEdit || saving}
              placeholder={hasApiKey ? '•••••••••••• (saved, leave blank to keep)' : 'WA_BRIDGE_API_KEY'}
              className="bg-muted border-border font-mono text-xs"
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="wa-bridge-provider" className="text-muted-foreground">
              Bridge Protocol
            </Label>
            <select
              id="wa-bridge-provider"
              value={provider}
              disabled={!canEdit || saving}
              onChange={(e) =>
                setProvider(e.target.value as 'baileys-bridge' | 'waha' | 'evolution')
              }
              className="flex h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground"
            >
              <option value="baileys-bridge">Bundled Baileys Bridge (wa-bridge)</option>
              <option value="waha">WAHA HTTP API</option>
              <option value="evolution">Evolution API</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-muted-foreground">Inbound Bridge Webhook URL</Label>
            <div className="flex gap-2">
              <Input
                readOnly
                value={webhookUrl}
                className="bg-muted border-border font-mono text-xs text-muted-foreground"
              />
              <Button type="button" size="sm" variant="outline" onClick={() => void copyWebhook()}>
                {copiedWebhook ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
          </div>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void handleSave()} disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Saving &amp; Testing...
                </>
              ) : (
                <>
                  <Server className="mr-1.5 h-3.5 w-3.5" />
                  Save &amp; Test Bridge
                </>
              )}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Refresh Status
            </Button>
          </div>
        )}

        {/* Team agent WhatsApp connection overview (QR + Admin OTP) */}
        {teamSessions.length > 0 && (
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Team Agent WhatsApp Numbers
              </p>
              {canEdit && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!bridgeOnline}
                  onClick={() => {
                    const firstDisconnected =
                      teamSessions.find((m) => m.status !== 'connected') ??
                      teamSessions[0];
                    setOtpTarget(firstDisconnected || null);
                    setOtpModalOpen(true);
                  }}
                  className="h-7 gap-1.5 text-xs"
                >
                  <KeyRound className="h-3.5 w-3.5 text-primary" />
                  Add Agent WhatsApp (OTP)
                </Button>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {teamSessions.map((member) => {
                const isLive = member.status === 'connected';
                const hasOtpPending =
                  member.status === 'qr_ready' &&
                  Boolean(member.formattedPairingCode || member.pairingCode);
                return (
                  <div
                    key={member.userId}
                    className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {member.fullName}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {member.phoneNumber ||
                          (member.pairingPhone ? `+${member.pairingPhone}` : null) ||
                          member.email ||
                          member.role}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {hasOtpPending ? (
                        <Badge
                          variant="outline"
                          className="border-amber-500/40 bg-amber-500/10 font-mono text-[10px] text-amber-400"
                        >
                          OTP: {member.formattedPairingCode || member.pairingCode}
                        </Badge>
                      ) : (
                        <Badge
                          variant={isLive ? 'default' : 'outline'}
                          className={
                            isLive
                              ? 'gap-1 bg-emerald-600 text-[10px] text-white hover:bg-emerald-600'
                              : 'text-[10px] text-muted-foreground'
                          }
                        >
                          <Smartphone className="h-3 w-3" />
                          {isLive ? 'Connected' : member.status.replace('_', ' ')}
                        </Badge>
                      )}
                      {canEdit && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={!bridgeOnline}
                          onClick={() => {
                            setOtpTarget(member);
                            setOtpModalOpen(true);
                          }}
                          className="h-7 gap-1 px-2 text-[11px]"
                          title={`Send WhatsApp OTP to link ${member.fullName}`}
                        >
                          <KeyRound className="h-3 w-3 text-primary" />
                          {isLive ? 'Change' : 'OTP'}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>

      <AgentQrConnectDialog
        open={qrModalOpen}
        onOpenChange={setQrModalOpen}
        onSessionChange={() => void loadAll(true)}
      />

      <AdminAgentOtpDialog
        open={otpModalOpen}
        onOpenChange={setOtpModalOpen}
        agent={otpTarget}
        teamAgents={teamSessions}
        onLinked={() => void loadAll(true)}
      />
    </Card>
  );
}
