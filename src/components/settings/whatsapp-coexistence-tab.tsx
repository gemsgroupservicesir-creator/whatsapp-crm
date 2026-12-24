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
  const [showToken, setShowToken] = useState(false);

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
      const res = await fetch('/api/whatsapp/config', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.phone_number_id) {
        setConfig(data);
        setPhoneNumberId(data.phone_number_id || '');
        setWabaId(data.waba_id || '');
        setVerifyToken(data.verify_token || '');
      } else {
        setConfig(null);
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

      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base text-foreground">
                <Smartphone className="size-4 text-primary" />
                Direct WhatsApp Business Connection
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                Enter your Meta WhatsApp Business API credentials for the same phone number you use
                on your WhatsApp Business mobile app.
              </CardDescription>
            </div>
            {isConnected ? (
              <Badge className="gap-1 bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15">
                <CheckCircle2 className="size-3" />
                Connected ({config?.phone_number_id})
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
                        ? '•••••••••••• (enter token to update)'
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

            <div className="flex justify-end">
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
        connectedPhone={config?.phone_number_id || null}
        webhookUrl={webhookUrl}
        isConnected={isConnected}
      />
    </div>
  );
}
