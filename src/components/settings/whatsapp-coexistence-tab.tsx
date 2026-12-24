'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Loader2, PlugZap, Smartphone, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { SettingsPanelHead } from './settings-panel-head';
import { WhatsAppCoexistenceCard } from './whatsapp-coexistence-card';

interface LoadedConfig {
  phone_number_id?: string;
  waba_id?: string | null;
  verify_token?: string | null;
  has_token?: boolean;
}

export function WhatsAppCoexistenceTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [linking, setLinking] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [livePhoneInfo, setLivePhoneInfo] = useState<{
    displayPhone?: string;
    verifiedName?: string;
    wabaSubscribed?: boolean;
    subscribedAppName?: string | null;
    linkedAt?: string;
  } | null>(null);

  const [config, setConfig] = useState<LoadedConfig | null>(null);
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/whatsapp/webhook`
      : 'https://whatsapp-crm-beta-seven.vercel.app/api/whatsapp/webhook';

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, healthRes, coexRes] = await Promise.all([
        fetch('/api/whatsapp/config', { cache: 'no-store' }),
        fetch('/api/whatsapp/health', { cache: 'no-store' }),
        fetch('/api/whatsapp/coexistence', { cache: 'no-store' }),
      ]);
      const data = await cfgRes.json().catch(() => null);
      const health = await healthRes.json().catch(() => null);
      const coex = await coexRes.json().catch(() => null);
      if (cfgRes.ok && data?.phone_number_id) {
        setConfig(data);
        setPhoneNumberId(data.phone_number_id || '');
        setWabaId(data.waba_id || '');
        setVerifyToken(data.verify_token || '');
      } else {
        setConfig(null);
      }
      if (coexRes.ok && coex?.coexistence?.linked) {
        setLivePhoneInfo({
          displayPhone: coex.coexistence.displayPhone || health?.phone_info?.display_phone_number,
          verifiedName: coex.coexistence.verifiedName || health?.phone_info?.verified_name,
          wabaSubscribed: Boolean(coex.coexistence.wabaSubscribed),
          subscribedAppName: coex.coexistence.subscribedAppName || null,
          linkedAt: coex.coexistence.linkedAt,
        });
      } else if (healthRes.ok && health?.connected) {
        setLivePhoneInfo({
          displayPhone: health.phone_info?.display_phone_number || undefined,
          verifiedName: health.phone_info?.verified_name || undefined,
        });
      }
    } catch {
      setConfig(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleOneClickLink = async () => {
    setLinking(true);
    try {
      const res = await fetch('/api/whatsapp/coexistence', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Failed to link WhatsApp Coexistence');
        return;
      }
      const c = data.coexistence;
      setLivePhoneInfo({
        displayPhone: c?.displayPhone || undefined,
        verifiedName: c?.verifiedName || undefined,
        wabaSubscribed: Boolean(c?.wabaSubscribed),
        subscribedAppName: c?.subscribedAppName || null,
        linkedAt: c?.linkedAt,
      });
      toast.success(
        c?.displayPhone
          ? `WhatsApp linked for Coexistence on ${c.displayPhone}${c.verifiedName ? ` (${c.verifiedName})` : ''}!`
          : 'WhatsApp linked for Coexistence!'
      );
    } catch {
      toast.error('Failed to link WhatsApp Coexistence');
    } finally {
      setLinking(false);
    }
  };

  const handleTestConnection = async () => {
    setVerifying(true);
    try {
      const res = await fetch('/api/whatsapp/health', { cache: 'no-store' });
      const health = await res.json().catch(() => ({}));
      if (res.ok && health?.connected) {
        const display = health.phone_info?.display_phone_number;
        const name = health.phone_info?.verified_name;
        setLivePhoneInfo((prev) => ({
          ...prev,
          displayPhone: display,
          verifiedName: name,
        }));
        toast.success(
          display
            ? `WhatsApp Coexistence active on ${display}${name ? ` (${name})` : ''}!`
            : 'WhatsApp connection verified!'
        );
      } else {
        toast.error(health?.message || 'WhatsApp credentials could not be verified');
      }
    } catch {
      toast.error('Failed to verify WhatsApp connection');
    } finally {
      setVerifying(false);
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneNumberId.trim()) {
      toast.error('Phone Number ID is required');
      return;
    }
    if (!accessToken.trim()) {
      toast.error('Meta WhatsApp Access Token is required to connect');
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone_number_id: phoneNumberId.trim(),
          waba_id: wabaId.trim() || undefined,
          access_token: accessToken.trim(),
          verify_token: verifyToken.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Failed to connect WhatsApp Business');
        return;
      }

      toast.success(
        data.phone_info?.verified_name
          ? `Connected WhatsApp Coexistence for ${data.phone_info.verified_name}!`
          : 'WhatsApp Business connected for Coexistence!'
      );
      setAccessToken('');
      await loadConfig();
    } catch {
      toast.error('Failed to connect WhatsApp Business');
    } finally {
      setSaving(false);
    }
  };

  const isConnected = Boolean(config?.phone_number_id);

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="WhatsApp Business App Coexistence"
        description="Connect your official WhatsApp Business mobile number directly so your phone, up to 4 companion devices, and WACRM stay synced in real time via smb_message_echoes."
      />

      {/* One-Click Link Card */}
      <Card className="border-emerald-500/30 bg-emerald-500/5">
        <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-foreground">
                One-Click Link WhatsApp Coexistence
              </p>
              {livePhoneInfo?.linkedAt && (
                <Badge className="bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15 text-[11px]">
                  Linked{livePhoneInfo.wabaSubscribed ? ' • WABA Subscribed' : ''}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {isConnected
                ? `Saved number: ${livePhoneInfo?.displayPhone || config?.phone_number_id}${livePhoneInfo?.verifiedName ? ` (${livePhoneInfo.verifiedName})` : ''} — click once to link & activate Meta WABA webhook sync.`
                : 'Save your Phone Number ID & Access Token below first, then click once to link.'}
            </p>
          </div>
          <Button
            type="button"
            onClick={handleOneClickLink}
            disabled={loading || linking || !isConnected}
            className="bg-emerald-600 text-white hover:bg-emerald-700"
          >
            {linking ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" />
            ) : (
              <PlugZap className="mr-1.5 size-4" />
            )}
            {linking ? 'Linking WhatsApp...' : 'Link WhatsApp Now (1-Click)'}
          </Button>
        </CardContent>
      </Card>

      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base text-foreground">
                <Smartphone className="size-4 text-primary" />
                Direct WhatsApp Business Connection
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                Using your saved Meta WhatsApp Business API credentials
                {livePhoneInfo?.displayPhone
                  ? ` (${livePhoneInfo.displayPhone}${livePhoneInfo.verifiedName ? ` • ${livePhoneInfo.verifiedName}` : ''})`
                  : ''}
                .
              </CardDescription>
            </div>
            {isConnected ? (
              <Badge className="gap-1 bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15">
                <CheckCircle2 className="size-3" />
                Connected ({livePhoneInfo?.displayPhone || config?.phone_number_id})
              </Badge>
            ) : (
              <Badge variant="outline" className="gap-1 text-muted-foreground">
                <WifiOff className="size-3" />
                Not Connected
              </Badge>
            )}
          </div>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleConnect} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="coex-phone-id" className="text-xs text-muted-foreground">
                  Phone Number ID
                </Label>
                <Input
                  id="coex-phone-id"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                  disabled={loading || saving}
                  placeholder="e.g. 123456789012345"
                  className="bg-muted border-border font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="coex-waba-id" className="text-xs text-muted-foreground">
                  WhatsApp Business Account ID (WABA ID)
                </Label>
                <Input
                  id="coex-waba-id"
                  value={wabaId}
                  onChange={(e) => setWabaId(e.target.value)}
                  disabled={loading || saving}
                  placeholder="e.g. 987654321098765"
                  className="bg-muted border-border font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="coex-access-token" className="text-xs text-muted-foreground">
                  Meta Permanent Access Token
                </Label>
                <div className="relative">
                  <Input
                    id="coex-access-token"
                    name="coex_meta_access_token"
                    type={showToken ? 'text' : 'password'}
                    autoComplete="new-password"
                    data-1p-ignore
                    data-lpignore="true"
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    disabled={loading || saving}
                    placeholder={
                      isConnected
                        ? '•••••••••••• (saved, leave blank to keep)'
                        : 'EAAG...'
                    }
                    className="bg-muted border-border pr-9 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    aria-label={showToken ? 'Hide token' : 'Show token'}
                  >
                    {showToken ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="coex-verify-token" className="text-xs text-muted-foreground">
                  Webhook Verify Token
                </Label>
                <Input
                  id="coex-verify-token"
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                  disabled={loading || saving}
                  placeholder="Leave blank to auto-generate"
                  className="bg-muted border-border font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              {isConnected && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleTestConnection}
                  disabled={loading || verifying || saving}
                >
                  {verifying ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-1.5 size-4 text-emerald-500" />
                  )}
                  Verify Saved Connection
                </Button>
              )}
              <Button type="submit" disabled={loading || saving}>
                {saving ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" />
                ) : (
                  <PlugZap className="mr-1.5 size-4" />
                )}
                {isConnected ? 'Update WhatsApp Connection' : 'Connect WhatsApp Directly'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <WhatsAppCoexistenceCard
        connectedPhone={livePhoneInfo?.displayPhone || config?.phone_number_id || null}
        webhookUrl={webhookUrl}
        isConnected={isConnected}
      />
    </div>
  );
}
