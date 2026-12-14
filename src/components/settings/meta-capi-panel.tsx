"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Check, Loader2, Send, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

export function MetaCapiPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const [enabled, setEnabled] = useState(true);
  const [datasetId, setDatasetId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [hasAccessToken, setHasAccessToken] = useState(false);
  const [testEventCode, setTestEventCode] = useState("");
  const [sendOnLeadCreated, setSendOnLeadCreated] = useState(true);
  const [sendOnStatusChange, setSendOnStatusChange] = useState(true);
  const [defaultCurrency, setDefaultCurrency] = useState("INR");
  const [defaultConversionValue, setDefaultConversionValue] = useState("0");

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/meta/conversions", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.config) {
        setEnabled(data.config.enabled !== false);
        setDatasetId(data.config.datasetId || "");
        setHasAccessToken(Boolean(data.config.hasAccessToken));
        setTestEventCode(data.config.testEventCode || "");
        setSendOnLeadCreated(data.config.sendOnLeadCreated !== false);
        setSendOnStatusChange(data.config.sendOnStatusChange !== false);
        setDefaultCurrency(data.config.defaultCurrency || "INR");
        setDefaultConversionValue(String(data.config.defaultConversionValue ?? 0));
      }
    } catch {
      // Non-fatal on initial load
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async () => {
    if (!datasetId.trim()) {
      toast.error("Meta Pixel / Dataset ID is required");
      return;
    }
    if (!accessToken.trim() && !hasAccessToken) {
      toast.error("Conversions API Access Token is required");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/meta/conversions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          enabled,
          datasetId: datasetId.trim(),
          accessToken: accessToken.trim() || undefined,
          testEventCode: testEventCode.trim() || undefined,
          sendOnLeadCreated,
          sendOnStatusChange,
          defaultCurrency: defaultCurrency.trim() || "INR",
          defaultConversionValue: Number(defaultConversionValue || 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to save Conversions API settings");
        return;
      }
      setHasAccessToken(Boolean(data.config?.hasAccessToken));
      setAccessToken("");
      toast.success("Meta Conversions API settings saved!");
    } catch {
      toast.error("Failed to save Conversions API settings");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!datasetId.trim()) {
      toast.error("Enter your Meta Pixel / Dataset ID first");
      return;
    }
    if (!accessToken.trim() && !hasAccessToken) {
      toast.error("Enter your Conversions API Access Token first");
      return;
    }

    setTesting(true);
    try {
      const res = await fetch("/api/meta/conversions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          datasetId: datasetId.trim(),
          accessToken: accessToken.trim() || undefined,
          testEventCode: testEventCode.trim() || undefined,
          defaultCurrency: defaultCurrency.trim() || "INR",
          defaultConversionValue: Number(defaultConversionValue || 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Conversions API test failed");
        return;
      }
      toast.success(data.message || "Test conversion event sent to Meta!");
    } catch {
      toast.error("Failed to send test conversion event");
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card className="border-border bg-card">
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="size-4 text-primary" />
              Meta Conversions API (CAPI)
            </CardTitle>
            <CardDescription>
              Automatically send hashed CRM Lead, QualifiedLead, and Purchase/Enrolled conversion
              events (with Meta <code className="text-xs">lead_id</code> &amp;{" "}
              <code className="text-xs">ctwa_clid</code>) to Meta Events Manager.
            </CardDescription>
          </div>
          {hasAccessToken && enabled ? (
            <Badge className="bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/15">
              <ShieldCheck className="mr-1 size-3" /> Active
            </Badge>
          ) : (
            <Badge variant="outline" className="text-muted-foreground">
              {hasAccessToken ? "Paused" : "Not Configured"}
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-3">
          <div>
            <p className="text-sm font-medium">Enable Conversions API</p>
            <p className="text-xs text-muted-foreground">
              Send server-side CRM conversion events to Meta Graph API v21.0
            </p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} disabled={loading} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="capi-dataset-id" className="text-xs text-muted-foreground">
              Meta Pixel / Dataset ID
            </Label>
            <Input
              id="capi-dataset-id"
              value={datasetId}
              onChange={(e) => setDatasetId(e.target.value)}
              disabled={loading || saving}
              placeholder="e.g. 123456789012345"
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="capi-access-token" className="text-xs text-muted-foreground">
              Conversions API Access Token
            </Label>
            <Input
              id="capi-access-token"
              name="meta_capi_access_token"
              type="password"
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              disabled={loading || saving}
              placeholder={hasAccessToken ? "•••••••••••• (saved, leave blank to keep)" : "EAAG..."}
              className="font-mono text-xs"
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="capi-test-code" className="text-xs text-muted-foreground">
              Test Event Code (optional)
            </Label>
            <Input
              id="capi-test-code"
              value={testEventCode}
              onChange={(e) => setTestEventCode(e.target.value)}
              disabled={loading || saving}
              placeholder="e.g. TEST12345"
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="capi-currency" className="text-xs text-muted-foreground">
              Default Currency
            </Label>
            <Input
              id="capi-currency"
              value={defaultCurrency}
              onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
              disabled={loading || saving}
              placeholder="INR"
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="capi-value" className="text-xs text-muted-foreground">
              Enrolled / Purchase Value
            </Label>
            <Input
              id="capi-value"
              type="number"
              min="0"
              value={defaultConversionValue}
              onChange={(e) => setDefaultConversionValue(e.target.value)}
              disabled={loading || saving}
              placeholder="0"
              className="font-mono text-xs"
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-border p-3 text-sm">
            <div>
              <span className="font-medium">New Lead → <code>Lead</code></span>
              <p className="text-xs text-muted-foreground">Send when a lead enters the CRM</p>
            </div>
            <Switch
              checked={sendOnLeadCreated}
              onCheckedChange={setSendOnLeadCreated}
              disabled={loading}
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-border p-3 text-sm">
            <div>
              <span className="font-medium">Status Update → <code>QualifiedLead</code> / <code>Purchase</code></span>
              <p className="text-xs text-muted-foreground">Send when lead status updates</p>
            </div>
            <Switch
              checked={sendOnStatusChange}
              onCheckedChange={setSendOnStatusChange}
              disabled={loading}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleTest}
            disabled={loading || testing || saving}
          >
            {testing ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Send className="mr-1.5 size-3.5" />}
            Send Test Event
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleSave}
            disabled={loading || saving}
          >
            {saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Check className="mr-1.5 size-3.5" />}
            Save CAPI Settings
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
