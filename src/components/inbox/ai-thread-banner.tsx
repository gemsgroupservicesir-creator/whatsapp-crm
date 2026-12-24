"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Sparkles,
  Loader2,
  Repeat,
  Send,
  Bot,
  Settings2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useAuth } from "@/hooks/use-auth";
import { fetchAiAccountStatus } from "@/lib/ai/account-status-cache";
import { Switch } from "@/components/ui/switch";
import type { AutoFollowupConfig, Message } from "@/types";

interface AiThreadBannerProps {
  conversationId: string;
  /** `conversations.ai_autoreply_disabled` — bot paused on this thread. */
  disabled: boolean;
  /** `conversations.ai_handoff_summary` — note the bot left on handoff. */
  handoffSummary?: string | null;
  /** Current assignee; preserved when toggling AI in modern inbox. */
  assignedAgentId?: string | null;
  /** The acting agent. */
  currentUserId?: string | null;
  /** Per-conversation auto follow-up configuration. */
  autoFollowup?: AutoFollowupConfig | null;
  /** Called after AI toggle so parent updates conversation state immediately. */
  onChange?: (patch: {
    ai_autoreply_disabled: boolean;
    assigned_agent_id?: string | null;
  }) => void;
  /** Called after Auto Follow-Up toggle so parent updates conversation state. */
  onAutoFollowupChange?: (config: AutoFollowupConfig) => void;
  /** Called when an instant AI follow-up message is sent. */
  onFollowupSent?: (message: Message) => void;
}

const INTERVAL_OPTIONS = [
  { label: "Every 24h", value: 24 },
  { label: "Every 48h", value: 48 },
  { label: "Every 72h", value: 72 },
];

/**
 * Modern Inbox AI & Auto Follow-Up Control Bar:
 * Renders in every conversation so agents & admins can:
 *   1. Toggle AI Auto-Reply ON / OFF per chat
 *   2. Toggle Auto Follow-Up ON / OFF + choose interval (24h / 48h / 72h)
 *   3. Send a 1-click AI Follow-Up right now
 */
export function AiThreadBanner({
  conversationId,
  disabled,
  handoffSummary,
  autoFollowup,
  onChange,
  onAutoFollowupChange,
  onFollowupSent,
}: AiThreadBannerProps) {
  const t = useTranslations("Inbox.aiBanner");
  const { accountId } = useAuth();
  const [autoReplyOn, setAutoReplyOn] = useState<boolean | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [followupBusy, setFollowupBusy] = useState(false);
  const [sendingNow, setSendingNow] = useState(false);

  const [paused, setPaused] = useState(disabled);
  useEffect(() => setPaused(disabled), [conversationId, disabled]);

  const [followupEnabled, setFollowupEnabled] = useState(
    Boolean(autoFollowup?.enabled),
  );
  const [intervalHours, setIntervalHours] = useState(
    autoFollowup?.intervalHours ?? 24,
  );

  useEffect(() => {
    setFollowupEnabled(Boolean(autoFollowup?.enabled));
    setIntervalHours(autoFollowup?.intervalHours ?? 24);
  }, [conversationId, autoFollowup]);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    fetchAiAccountStatus(accountId).then(
      (s) => alive && setAutoReplyOn(s.autoReplyOn),
    );
    return () => {
      alive = false;
    };
  }, [accountId]);

  const toggleAi = useCallback(
    async (nextEnabled: boolean) => {
      const nextPaused = !nextEnabled;
      setAiBusy(true);
      try {
        const res = await fetch(`/api/ai/autoreply/${conversationId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paused: nextPaused,
            assign_to_me: false,
            preserve_assignment: true,
          }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          toast.error(j?.error ?? t("updateError"));
          return;
        }
        setPaused(nextPaused);
        onChange?.({
          ai_autoreply_disabled: nextPaused,
        });
        toast.success(
          nextEnabled
            ? "AI Auto-Reply enabled for this chat"
            : "AI Auto-Reply paused for this chat",
        );
      } catch {
        toast.error(t("networkError"));
      } finally {
        setAiBusy(false);
      }
    },
    [conversationId, onChange, t],
  );

  const toggleFollowup = useCallback(
    async (nextEnabled: boolean, nextHours: number = intervalHours) => {
      setFollowupBusy(true);
      try {
        const res = await fetch(`/api/inbox/followup/${conversationId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle",
            enabled: nextEnabled,
            intervalHours: nextHours,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data?.error ?? "Could not update Auto Follow-Up");
          return;
        }
        setFollowupEnabled(nextEnabled);
        setIntervalHours(nextHours);
        if (data.auto_followup) {
          onAutoFollowupChange?.(data.auto_followup);
        }
        toast.success(
          nextEnabled
            ? `Auto Follow-Up ON (every ${nextHours}h)`
            : "Auto Follow-Up turned OFF",
        );
      } catch {
        toast.error(t("networkError"));
      } finally {
        setFollowupBusy(false);
      }
    },
    [conversationId, intervalHours, onAutoFollowupChange, t],
  );

  const sendFollowupNow = useCallback(async () => {
    setSendingNow(true);
    try {
      const res = await fetch(`/api/inbox/followup/${conversationId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_now",
          intervalHours,
          keepEnabled: followupEnabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error ?? "Failed to send AI follow-up");
        return;
      }
      if (data.message) {
        onFollowupSent?.(data.message as Message);
      }
      if (data.auto_followup) {
        onAutoFollowupChange?.(data.auto_followup);
      }
      toast.success(
        `AI follow-up sent via ${data.channel === "agent_qr" ? "Your WhatsApp" : "Cloud API"}`,
      );
    } catch {
      toast.error(t("networkError"));
    } finally {
      setSendingNow(false);
    }
  }, [
    conversationId,
    followupEnabled,
    intervalHours,
    onAutoFollowupChange,
    onFollowupSent,
    t,
  ]);

  const aiEnabled = !paused;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/85 px-3 py-2 backdrop-blur-sm sm:px-4">
      {/* Left: AI Auto-Reply per-chat toggle */}
      <div className="flex flex-wrap items-center gap-2">
        <div
          className={cn(
            "inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs transition-colors",
            aiEnabled
              ? "border-primary/30 bg-primary/10 text-foreground"
              : "border-border bg-muted/40 text-muted-foreground",
          )}
        >
          <Bot
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              aiEnabled ? "text-primary" : "text-muted-foreground",
            )}
          />
          <span className="font-medium">AI Auto-Reply</span>
          {aiBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
          ) : (
            <Switch
              checked={aiEnabled}
              onCheckedChange={(checked) => void toggleAi(checked)}
              aria-label="Toggle AI Auto-Reply for this chat"
              className="scale-75"
            />
          )}
        </div>

        {autoReplyOn === false && (
          <Link
            href="/settings?tab=ai"
            className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-500 hover:bg-amber-500/20"
            title="Enable global AI Auto-Reply in Settings"
          >
            <Settings2 className="h-3 w-3" />
            Enable AI in Settings
          </Link>
        )}

        {paused && handoffSummary && (
          <span
            className="hidden max-w-xs truncate text-[11px] text-muted-foreground xl:inline"
            title={handoffSummary}
          >
            • {handoffSummary}
          </span>
        )}
      </div>

      {/* Right: Auto Follow-Up toggle + interval + 1-click Follow Up Now */}
      <div className="flex flex-wrap items-center gap-2">
        <div
          className={cn(
            "inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs transition-colors",
            followupEnabled
              ? "border-emerald-500/30 bg-emerald-500/10 text-foreground"
              : "border-border bg-muted/40 text-muted-foreground",
          )}
        >
          <Repeat
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              followupEnabled ? "text-emerald-500" : "text-muted-foreground",
            )}
          />
          <span className="font-medium">Auto Follow-Up</span>
          {followupBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-500" />
          ) : (
            <Switch
              checked={followupEnabled}
              onCheckedChange={(checked) => void toggleFollowup(checked)}
              aria-label="Toggle Auto Follow-Up for this chat"
              className="scale-75"
            />
          )}
          {followupEnabled && (
            <select
              value={intervalHours}
              disabled={followupBusy}
              onChange={(e) =>
                void toggleFollowup(true, Number(e.target.value))
              }
              aria-label="Auto Follow-Up interval"
              className="h-5 rounded border border-emerald-500/30 bg-background/80 px-1 text-[11px] font-medium text-foreground focus:outline-none"
            >
              {INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </div>

        <button
          type="button"
          onClick={() => void sendFollowupNow()}
          disabled={sendingNow}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-60"
          title="Generate and send an AI follow-up message right now"
        >
          {sendingNow ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <>
              <Sparkles className="h-3 w-3" />
              <Send className="h-2.5 w-2.5" />
            </>
          )}
          <span>{sendingNow ? "Sending..." : "Follow Up Now"}</span>
        </button>
      </div>
    </div>
  );
}
