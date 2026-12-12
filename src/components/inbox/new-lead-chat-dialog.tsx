'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Loader2,
  MessageSquarePlus,
  Phone,
  Search,
  UserCheck,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import type { Conversation } from '@/types';

interface LeadChatCandidate {
  kind: 'lead' | 'contact';
  id: string;
  name: string;
  phone: string;
  subtitle: string;
  status: string;
  existingConversationId: string | null;
}

export function NewLeadChatDialog({
  open,
  onOpenChange,
  onConversationStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConversationStarted: (conversation: Conversation) => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<LeadChatCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [customPhone, setCustomPhone] = useState('');
  const [customName, setCustomName] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/inbox/start-chat?q=${encodeURIComponent(query.trim())}`,
          { cache: 'no-store' }
        );
        const json = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) {
          setItems(Array.isArray(json.items) ? json.items : []);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const startConversation = async (payload: {
    leadId?: string;
    contactId?: string;
    phone?: string;
    name?: string;
    key: string;
  }) => {
    setStartingId(payload.key);
    try {
      const res = await fetch('/api/inbox/start-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: payload.leadId,
          contactId: payload.contactId,
          phone: payload.phone,
          name: payload.name,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.conversation) {
        toast.error(json?.error || 'Could not open lead chat');
        return;
      }
      onConversationStarted(json.conversation as Conversation);
      onOpenChange(false);
      setCustomPhone('');
      setCustomName('');
    } catch {
      toast.error('Network error while opening chat');
    } finally {
      setStartingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquarePlus className="h-5 w-5 text-primary" />
            Message a Lead in Inbox
          </DialogTitle>
          <DialogDescription>
            Pick an existing CRM lead or enter a WhatsApp number with country code to open the chat thread.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Quick dial any WhatsApp number */}
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <p className="mb-2 text-xs font-medium text-foreground">
              Start chat by phone number
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={customPhone}
                onChange={(e) => setCustomPhone(e.target.value)}
                placeholder="+91 9876543210"
                className="h-8 bg-background text-sm"
              />
              <Input
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Lead name (optional)"
                className="h-8 bg-background text-sm"
              />
              <Button
                size="sm"
                className="h-8 shrink-0"
                disabled={!customPhone.trim() || startingId !== null}
                onClick={() =>
                  void startConversation({
                    phone: customPhone.trim(),
                    name: customName.trim() || undefined,
                    key: 'custom-phone',
                  })
                }
              >
                {startingId === 'custom-phone' ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Phone className="mr-1.5 h-3.5 w-3.5" />
                )}
                Open Chat
              </Button>
            </div>
          </div>

          {/* Search leads & contacts */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search leads or contacts by name, phone, course..."
                className="h-9 pl-8 text-sm"
              />
            </div>

            <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
              {loading && items.length === 0 ? (
                <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading CRM leads...
                </div>
              ) : items.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  No matching leads or contacts found.
                </p>
              ) : (
                items.map((item) => {
                  const key = `${item.kind}:${item.id}`;
                  const busy = startingId === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={startingId !== null}
                      onClick={() =>
                        void startConversation({
                          ...(item.kind === 'lead'
                            ? { leadId: item.id }
                            : { contactId: item.id }),
                          key,
                        })
                      }
                      className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:bg-muted/70 disabled:opacity-60"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {item.name}
                          </span>
                          <Badge
                            variant="outline"
                            className="shrink-0 px-1.5 py-0 text-[10px] capitalize"
                          >
                            {item.kind}
                          </Badge>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {item.phone} {item.subtitle ? `• ${item.subtitle}` : ''}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : item.existingConversationId ? (
                          <>
                            <UserCheck className="h-3.5 w-3.5" />
                            Open
                          </>
                        ) : (
                          'Chat'
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
