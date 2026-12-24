"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { matchesContactFilters } from "@/lib/inbox/conversations";
import { applyInboxFilter, type InboxFilter } from "@/lib/inbox/inbox-filters";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  ConversationAssignedAgent,
  ConversationStatus,
  Tag,
} from "@/types";
import {
  Search,
  ChevronDown,
  X,
  QrCode,
  MessageSquarePlus,
  Smartphone,
  Phone,
  UserCheck,
  Bot,
  Repeat,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { getDateLocale } from "@/i18n/date-locale";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  resyncToken?: number;
  initialFilter?: InboxFilter;
  onOpenNewChat?: () => void;
  onOpenAgentQr?: () => void;
  agentQrConnected?: boolean;
  agentQrPhone?: string | null;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
  initialFilter = "all",
  onOpenNewChat,
  onOpenAgentQr,
  agentQrConnected = false,
  agentQrPhone = null,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  const { user, accountRole } = useAuth();

  const [serverRole, setServerRole] = useState<string | null>(null);
  const [serverUserId, setServerUserId] = useState<string | null>(null);
  const [agents, setAgents] = useState<ConversationAssignedAgent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("all");

  const effectiveRole = serverRole ?? accountRole;
  const effectiveUserId = serverUserId ?? user?.id ?? null;
  const canViewAll = effectiveRole === "owner" || effectiveRole === "admin";

  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => {
    const opts: { label: string; value: InboxFilter }[] = [
      { label: t("filterAll"), value: "all" },
      { label: t("filterUnread"), value: "unread" },
      { label: t("filterWaiting"), value: "waiting" },
      { label: t("filterUnassigned"), value: "unassigned" },
      { label: t("filterExpiring"), value: "expiring" },
      { label: t("filterOpen"), value: "open" },
      { label: t("filterPending"), value: "pending" },
      { label: t("filterClosed"), value: "closed" },
    ];
    return canViewAll ? opts : opts.filter((o) => o.value !== "unassigned");
  }, [t, canViewAll]);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [loading, setLoading] = useState(true);
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);

  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch("/api/inbox/conversations", {
          cache: "no-store",
        });
        const data = await res.json().catch(() => null);
        if (cancelled) return;

        if (!res.ok || !data) {
          console.error("Failed to fetch conversations:", data?.error || res.status);
          setLoading(false);
          return;
        }

        if (typeof data.userRole === "string") setServerRole(data.userRole);
        if (typeof data.currentUserId === "string") {
          setServerUserId(data.currentUserId);
        }
        if (Array.isArray(data.agents)) {
          setAgents(data.agents);
        }

        onConversationsLoadedRef.current(
          Array.isArray(data.conversations) ? data.conversations : []
        );
      } catch (err) {
        if (!cancelled) {
          console.error("Failed to fetch conversations:", err);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [resyncToken]);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const filtered = useMemo(() => {
    let result = applyInboxFilter(conversations, filter, now);

    // Fail-closed isolation: non-admins ONLY ever see conversations explicitly
    // assigned to their user ID (never null/unassigned or other agents).
    if (!canViewAll) {
      result = result.filter((c) =>
        Boolean(effectiveUserId && c.assigned_agent_id === effectiveUserId)
      );
    } else if (selectedAgentId !== "all") {
      if (selectedAgentId === "unassigned") {
        result = result.filter((c) => !c.assigned_agent_id);
      } else {
        result = result.filter((c) => c.assigned_agent_id === selectedAgentId);
      }
    }

    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      const qDigits = q.replace(/\D/g, "");
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const phoneDigits = phone.replace(/\D/g, "");
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        const agentName = c.assigned_agent?.fullName?.toLowerCase() ?? "";
        return (
          name.includes(q) ||
          phone.includes(q) ||
          (qDigits.length >= 3 && phoneDigits.includes(qDigits)) ||
          lastMsg.includes(q) ||
          (canViewAll && agentName.includes(q))
        );
      });
    }

    return result;
  }, [
    conversations,
    filter,
    canViewAll,
    effectiveUserId,
    selectedAgentId,
    now,
    search,
    selectedTagIds,
    selectedCompany,
  ]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
    setSelectedAgentId("all");
  }, []);

  const hasContactFilters =
    selectedTagIds.length > 0 ||
    selectedCompany !== null ||
    (canViewAll && selectedAgentId !== "all");

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);
  const selectedAgentLabel =
    selectedAgentId === "all"
      ? "All Agents"
      : selectedAgentId === "unassigned"
        ? "Unassigned"
        : agents.find((a) => a.userId === selectedAgentId)?.fullName || "Agent";

  return (
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Quick Actions + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        {(onOpenNewChat || onOpenAgentQr) && (
          <div className="flex items-center gap-1.5">
            {onOpenNewChat && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onOpenNewChat}
                className="h-8 flex-1 justify-center gap-1.5 text-xs"
              >
                <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
                Message Lead
              </Button>
            )}
            {onOpenAgentQr && (
              <Button
                type="button"
                size="sm"
                variant={agentQrConnected ? "secondary" : "default"}
                onClick={onOpenAgentQr}
                className={cn(
                  "h-8 shrink-0 gap-1.5 px-2.5 text-xs",
                  agentQrConnected &&
                    "border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                )}
                title={
                  agentQrConnected
                    ? `Connected: ${agentQrPhone || "Your WhatsApp"}`
                    : "Scan your WhatsApp QR"
                }
              >
                {agentQrConnected ? (
                  <>
                    <Smartphone className="h-3.5 w-3.5" />
                    <span className="max-w-24 truncate">
                      {agentQrPhone || "QR Live"}
                    </span>
                  </>
                ) : (
                  <>
                    <QrCode className="h-3.5 w-3.5" />
                    <span>Scan QR</span>
                  </>
                )}
              </Button>
            )}
          </div>
        )}

        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={handleSearchChange}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
              {activeFilter?.label ?? t("filterAll")}
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {canViewAll && agents.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedAgentId !== "all"
                    ? "text-primary font-medium"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <UserCheck className="h-3 w-3 shrink-0" />
                <span className="truncate">{selectedAgentLabel}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-60 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedAgentId("all")}
                  className={cn(
                    "text-sm",
                    selectedAgentId === "all"
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  All Agents ({conversations.length})
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setSelectedAgentId("unassigned")}
                  className={cn(
                    "text-sm",
                    selectedAgentId === "unassigned"
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  Unassigned
                </DropdownMenuItem>
                {agents.map((ag) => (
                  <DropdownMenuItem
                    key={ag.userId}
                    onClick={() => setSelectedAgentId(ag.userId)}
                    className={cn(
                      "flex items-center justify-between gap-2 text-sm",
                      selectedAgentId === ag.userId
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{ag.fullName}</span>
                    {ag.whatsappPhone && (
                      <span className="shrink-0 font-mono text-[10px] text-emerald-500">
                        {ag.whatsappPhone}
                      </span>
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((tag) => (
                  <DropdownMenuCheckboxItem
                    key={tag.id}
                    checked={selectedTagIds.includes(tag.id)}
                    onCheckedChange={() => toggleTag(tag.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span className="truncate">{tag.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {canViewAll && selectedAgentId !== "all" && (
              <button
                onClick={() => setSelectedAgentId("all")}
                className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary hover:bg-primary/20"
              >
                <span className="max-w-28 truncate">{selectedAgentLabel}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                showAgentOwner={canViewAll}
                onSelect={handleSelect}
                t={t}
              />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  showAgentOwner: boolean;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
}

function ConversationItem({
  conversation,
  isActive,
  showAgentOwner,
  onSelect,
  t,
}: ConversationItemProps) {
  const dateLocale = getDateLocale(useLocale());
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        locale: dateLocale,
        addSuffix: false,
      })
    : "";

  const aiActive = !conversation.ai_autoreply_disabled;
  const followupActive = Boolean(conversation.auto_followup?.enabled);

  return (
    <button
      onClick={handleClick}
      className={cn(
        "mx-2 my-0.5 flex w-[calc(100%-1rem)] items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-all hover:bg-muted/60",
        isActive
          ? "bg-primary/10 ring-1 ring-primary/30 shadow-xs"
          : "bg-transparent"
      )}
    >
      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-foreground">
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
        <span
          className={cn(
            "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-card",
            STATUS_COLORS[conversation.status]
          )}
          title={conversation.status}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-semibold text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        {contact?.phone && (
          <div className="mt-0.5 flex items-center justify-between gap-1.5">
            <p className="flex min-w-0 items-center gap-1 truncate text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
              <Phone className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{contact.phone}</span>
            </p>
            {showAgentOwner && (
              <span className="shrink-0 truncate max-w-28 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {conversation.assigned_agent?.fullName || "Unassigned"}
              </span>
            )}
          </div>
        )}
        {!contact?.phone && showAgentOwner && (
          <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
            {conversation.assigned_agent?.fullName || "Unassigned"}
          </p>
        )}
        <div className="mt-1 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1">
            {aiActive && (
              <span
                className="inline-flex items-center gap-0.5 rounded-full bg-primary/15 px-1.5 py-0.5 text-[9px] font-semibold text-primary"
                title="AI Auto-Reply enabled"
              >
                <Bot className="h-2.5 w-2.5" />
                AI
              </span>
            )}
            {followupActive && (
              <span
                className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-600 dark:text-emerald-400"
                title={`Auto Follow-Up every ${conversation.auto_followup?.intervalHours ?? 24}h`}
              >
                <Repeat className="h-2.5 w-2.5" />
                {conversation.auto_followup?.intervalHours ?? 24}h
              </span>
            )}
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
          </div>
        </div>
      </div>
    </button>
  );
}
