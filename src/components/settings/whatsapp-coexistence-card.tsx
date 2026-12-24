'use client';

import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Laptop,
  RefreshCw,
  Smartphone,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface WhatsAppCoexistenceCardProps {
  connectedPhone?: string | null;
  webhookUrl: string;
  isConnected: boolean;
}

const REQUIRED_WEBHOOK_FIELDS = [
  'messages',
  'smb_message_echoes',
  'message_echoes',
  'smb_app_state_sync',
] as const;

export function WhatsAppCoexistenceCard({
  connectedPhone,
  webhookUrl,
  isConnected,
}: WhatsAppCoexistenceCardProps) {
  const [copiedUrl, setCopiedUrl] = useState(false);

  const handleCopyUrl = () => {
    if (!webhookUrl) return;
    void navigator.clipboard.writeText(webhookUrl);
    setCopiedUrl(true);
    toast.success('Webhook URL copied for Meta App Dashboard');
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <Card className="border-border bg-card">
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base text-foreground">
              <Smartphone className="size-4 text-primary" />
              WhatsApp Business App Coexistence
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              Use the official WhatsApp Business mobile app and WACRM simultaneously on the same
              phone number with real-time echo sync.
            </CardDescription>
          </div>
          {isConnected ? (
            <Badge className="gap-1 bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15">
              <CheckCircle2 className="size-3" />
              {connectedPhone ? `Ready on ${connectedPhone}` : 'Webhook Ready'}
            </Badge>
          ) : (
            <Badge variant="outline" className="text-muted-foreground">
              Connect Cloud API First
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <Smartphone className="mt-0.5 size-4 shrink-0 text-emerald-500" />
            <div>
              <p className="text-xs font-semibold text-foreground">
                Keep Using Official WhatsApp Business App
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Continue chatting directly from your mobile phone on the exact same number without
                losing chat history.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <Laptop className="mt-0.5 size-4 shrink-0 text-blue-500" />
            <div>
              <p className="text-xs font-semibold text-foreground">
                Up to 4 Companion Devices
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Link up to 4 Web / Desktop companion devices in the WhatsApp Business mobile app
                alongside WACRM.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <RefreshCw className="mt-0.5 size-4 shrink-0 text-primary" />
            <div>
              <p className="text-xs font-semibold text-foreground">
                Automatic <code className="font-mono">smb_message_echoes</code> Sync
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Outgoing messages, edits, and revokes sent from your phone are automatically echoed
                to WACRM via <code className="font-mono">smb_message_echoes</code> &amp;{' '}
                <code className="font-mono">message_echoes</code>.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <Users className="mt-0.5 size-4 shrink-0 text-amber-500" />
            <div>
              <p className="text-xs font-semibold text-foreground">
                Real-Time Team Visibility
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Every authorized team member in this CRM account sees incoming customer chats and
                outgoing phone replies in real time.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label className="text-xs font-medium text-foreground">
              Meta App Webhook Subscription Fields
            </Label>
            <a
              href="https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              Meta Coexistence Docs <ExternalLink className="size-3" />
            </a>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {REQUIRED_WEBHOOK_FIELDS.map((field) => (
              <Badge
                key={field}
                variant="secondary"
                className="font-mono text-[11px]"
              >
                {field}
              </Badge>
            ))}
          </div>

          <div className="flex gap-2 pt-1">
            <Input
              readOnly
              value={webhookUrl}
              className="h-8 bg-muted border-border font-mono text-xs text-muted-foreground"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopyUrl}
              className="h-8 shrink-0"
            >
              {copiedUrl ? (
                <Check className="mr-1 size-3.5 text-emerald-500" />
              ) : (
                <Copy className="mr-1 size-3.5" />
              )}
              Copy URL
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
