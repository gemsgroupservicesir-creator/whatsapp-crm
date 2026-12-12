'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  CheckCircle2,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  Smartphone,
  Wifi,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export type AgentQrChannel = 'agent_qr' | 'cloud_api';

export interface AgentSessionPayload {
  bridgeConfigured: boolean;
  bridgeOnline: boolean;
  bridgeError?: string;
  provider?: string;
  qrDataUrl: string | null;
  qrText?: string | null;
  session: {
    userId: string;
    accountId: string;
    sessionId: string;
    status: 'disconnected' | 'qr_ready' | 'connecting' | 'connected' | 'error';
    phoneNumber: string | null;
    pushName: string | null;
    preferredChannel: AgentQrChannel;
    connectedAt: string | null;
    lastQrAt: string | null;
    lastError: string | null;
  } | null;
}

interface UseAgentQrOptions {
  active: boolean;
  onSessionChange?: (payload: AgentSessionPayload) => void;
}

function useAgentQrState({ active, onSessionChange }: UseAgentQrOptions) {
  const [data, setData] = useState<AgentSessionPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [updatingChannel, setUpdatingChannel] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/agent-session', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (res.ok && json) {
        setData(json);
        onSessionChange?.(json);
      }
    } catch {
      // transient polling failure
    }
  }, [onSessionChange]);

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    void fetchStatus().finally(() => setLoading(false));
  }, [active, fetchStatus]);

  const status = data?.session?.status;
  useEffect(() => {
    if (!active) return;
    if (status !== 'qr_ready' && status !== 'connecting') return;
    const id = window.setInterval(() => {
      void fetchStatus();
    }, 2500);
    return () => window.clearInterval(id);
  }, [active, status, fetchStatus]);

  const startQr = async (forceRestart = false) => {
    setStarting(true);
    try {
      const res = await fetch('/api/whatsapp/agent-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', forceRestart }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Could not start WhatsApp QR session');
        return;
      }
      setData(json);
      onSessionChange?.(json);
      if (json?.session?.status === 'connected') {
        toast.success(`WhatsApp connected (${json.session.phoneNumber || 'ready'})`);
      } else if (json?.qrDataUrl) {
        toast.success('QR code ready — scan with WhatsApp Linked Devices');
      }
    } catch {
      toast.error('Failed to connect to WhatsApp QR bridge');
    } finally {
      setStarting(false);
    }
  };

  const setPreferredChannel = async (preferredChannel: AgentQrChannel) => {
    setUpdatingChannel(true);
    try {
      const res = await fetch('/api/whatsapp/agent-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_channel', preferredChannel }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Failed to update default channel');
        return;
      }
      setData((prev) => {
        if (!prev) return prev;
        const next: AgentSessionPayload = { ...prev, session: json.session };
        onSessionChange?.(next);
        return next;
      });
      toast.success(
        preferredChannel === 'agent_qr'
          ? 'Default set to your scanned WhatsApp'
          : 'Default set to workspace Cloud API'
      );
    } finally {
      setUpdatingChannel(false);
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      const res = await fetch('/api/whatsapp/agent-session', { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Failed to disconnect WhatsApp');
        return;
      }
      setData((prev) => {
        if (!prev) return prev;
        const next: AgentSessionPayload = {
          ...prev,
          qrDataUrl: null,
          session: json.session,
        };
        onSessionChange?.(next);
        return next;
      });
      toast.success('WhatsApp unlinked from your CRM profile');
    } finally {
      setDisconnecting(false);
    }
  };

  return {
    data,
    loading,
    starting,
    disconnecting,
    updatingChannel,
    fetchStatus,
    startQr,
    setPreferredChannel,
    disconnect,
  };
}

function AgentQrContent({
  state,
}: {
  state: ReturnType<typeof useAgentQrState>;
}) {
  const {
    data,
    loading,
    starting,
    disconnecting,
    updatingChannel,
    fetchStatus,
    startQr,
    setPreferredChannel,
    disconnect,
  } = state;

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Checking your WhatsApp connection...
      </div>
    );
  }

  if (data && !data.bridgeConfigured) {
    return (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div className="space-y-1">
            <p className="font-medium text-amber-300">
              WhatsApp QR Bridge not configured yet
            </p>
            <p className="text-xs text-muted-foreground">
              Ask your workspace admin to configure the Multi-Agent QR Bridge URL in{' '}
              <span className="font-medium text-foreground">Settings → WhatsApp</span>, or start{' '}
              <code className="rounded bg-muted px-1 py-0.5">wa-bridge</code> with tunnel.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (data && !data.bridgeOnline) {
    return (
      <div className="space-y-3 rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm">
        <div className="flex items-start gap-2.5">
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <div className="space-y-1">
            <p className="font-medium text-red-300">WhatsApp QR Bridge is offline</p>
            <p className="text-xs text-muted-foreground">
              {data.bridgeError || 'Make sure your wa-bridge worker/tunnel is running and reachable.'}
            </p>
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={() => void fetchStatus()}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          Retry Connection
        </Button>
      </div>
    );
  }

  const sess = data?.session;
  const status = sess?.status || 'disconnected';
  const qrDataUrl = data?.qrDataUrl;
  const preferredChannel = sess?.preferredChannel || 'agent_qr';

  if (status === 'connected') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {sess?.phoneNumber || 'WhatsApp Connected'}
                </p>
                <Badge className="bg-emerald-600 text-[10px] text-white hover:bg-emerald-600">
                  Live
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {sess?.pushName ? `Account: ${sess.pushName} • ` : ''}
                Messages sent from Inbox go directly from your WhatsApp phone.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void disconnect()}
            disabled={disconnecting}
            className="border-red-500/30 text-red-400 hover:bg-red-500/10 hover:text-red-300"
          >
            {disconnecting ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="mr-1.5 h-3.5 w-3.5" />
            )}
            Unlink WhatsApp
          </Button>
        </div>

        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="mb-2 text-xs font-medium text-foreground">
            Default Inbox Sending Channel
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={preferredChannel === 'agent_qr' ? 'default' : 'outline'}
              disabled={updatingChannel}
              onClick={() => void setPreferredChannel('agent_qr')}
              className="h-8 text-xs"
            >
              <Smartphone className="mr-1.5 h-3.5 w-3.5" />
              My Scanned WhatsApp ({sess?.phoneNumber || 'QR'})
            </Button>
            <Button
              size="sm"
              variant={preferredChannel === 'cloud_api' ? 'default' : 'outline'}
              disabled={updatingChannel}
              onClick={() => void setPreferredChannel('cloud_api')}
              className="h-8 text-xs"
            >
              <Wifi className="mr-1.5 h-3.5 w-3.5" />
              Workspace Cloud API
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const isRestartBanner =
    status === 'connecting' &&
    Boolean(sess?.lastError && /restart required/i.test(sess.lastError));

  return (
    <div className="space-y-4">
      {sess?.lastError && !isRestartBanner && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          {sess.lastError}
        </div>
      )}

      {qrDataUrl ? (
        <div className="flex flex-col items-center gap-4 rounded-xl border border-border bg-muted/30 p-5 sm:flex-row sm:items-start">
          <div className="shrink-0 rounded-xl bg-white p-3 shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrDataUrl}
              alt="Scan with WhatsApp Linked Devices"
              className="h-52 w-52 object-contain"
            />
          </div>
          <div className="space-y-3 text-xs text-muted-foreground">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              Waiting for phone scan...
            </div>
            <ol className="list-inside list-decimal space-y-1.5 leading-relaxed">
              <li>
                Open <strong className="text-foreground">WhatsApp</strong> on your mobile phone.
              </li>
              <li>
                Tap <strong className="text-foreground">Settings</strong> (iOS) or{' '}
                <strong className="text-foreground">⋮ Menu</strong> (Android) →{' '}
                <strong className="text-foreground">Linked Devices</strong>.
              </li>
              <li>
                Tap <strong className="text-foreground">Link a Device</strong> and scan this QR code.
              </li>
            </ol>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void startQr(true)}
                disabled={starting}
                className="h-8 text-xs"
              >
                <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', starting && 'animate-spin')} />
                New QR Code
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void fetchStatus()}
                className="h-8 text-xs"
              >
                Check Status
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 px-6 py-8 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            {status === 'connecting' ? (
              <Loader2 className="h-6 w-6 animate-spin" />
            ) : (
              <QrCode className="h-6 w-6" />
            )}
          </div>
          <p className="text-sm font-medium text-foreground">
            {status === 'connecting'
              ? 'Connecting your WhatsApp session...'
              : 'Link your own WhatsApp number'}
          </p>
          <p className="mt-1 max-w-md text-xs text-muted-foreground">
            {status === 'connecting'
              ? 'Finishing device pairing with WhatsApp. This usually takes a few seconds.'
              : 'Scan once with WhatsApp Linked Devices to send and receive lead messages directly in the Inbox using your own number — even when Cloud API templates expire.'}
          </p>
          <Button
            className="mt-4"
            onClick={() => void startQr(status === 'connecting')}
            disabled={starting}
          >
            {starting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Generating QR...
              </>
            ) : (
              <>
                <QrCode className="mr-2 h-4 w-4" />
                {status === 'connecting' ? 'Reset & New QR Code' : 'Generate QR Code'}
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}

export function AgentQrConnectDialog({
  open,
  onOpenChange,
  onSessionChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSessionChange?: (payload: AgentSessionPayload) => void;
}) {
  const state = useAgentQrState({ active: open, onSessionChange });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-primary" />
            Connect Your Existing WhatsApp
          </DialogTitle>
          <DialogDescription>
            Each agent can link their personal or business WhatsApp via QR code to message leads directly in the CRM Inbox.
          </DialogDescription>
        </DialogHeader>
        <AgentQrContent state={state} />
      </DialogContent>
    </Dialog>
  );
}

export function AgentQrProfileCard({
  className,
  onSessionChange,
}: {
  className?: string;
  onSessionChange?: (payload: AgentSessionPayload) => void;
}) {
  const state = useAgentQrState({ active: true, onSessionChange });

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <QrCode className="h-4 w-4 text-primary" />
          My WhatsApp Connection (QR Scan)
        </CardTitle>
        <CardDescription>
          Scan with your phone&apos;s WhatsApp Linked Devices to send and receive messages to leads directly from Inbox.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <AgentQrContent state={state} />
      </CardContent>
    </Card>
  );
}
