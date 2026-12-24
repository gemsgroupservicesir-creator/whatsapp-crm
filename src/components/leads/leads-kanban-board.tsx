"use client";

import { useState, useMemo } from "react";
import {
  Phone,
  Mail,
  MessageSquare,
  GraduationCap,
  School,
  Megaphone,
  CheckCircle2,
  FileText,
  GripVertical,
  User,
  Loader2,
  Eye,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export interface KanbanAgent {
  userId: string;
  fullName: string;
  email: string | null;
  role: string;
}

export interface KanbanLead {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
  college: string | null;
  course: string | null;
  city: string | null;
  campaign_name: string | null;
  form_name: string | null;
  status: string;
  lead_status:
    | "new"
    | "contacted"
    | "interested"
    | "in_progress"
    | "enrolled"
    | "lost";
  assigned_to: string | null;
  assigned_agent: KanbanAgent | null;
  conversation_id: string | null;
  whatsapp_sent: boolean;
  created_at: string;
}

const KANBAN_STAGES: {
  key: KanbanLead["lead_status"];
  label: string;
  dot: string;
  headerBg: string;
  badgeClass: string;
}[] = [
  {
    key: "new",
    label: "New Lead",
    dot: "bg-blue-500",
    headerBg: "border-t-2 border-t-blue-500",
    badgeClass: "bg-blue-500/15 text-blue-500 border-blue-500/30",
  },
  {
    key: "contacted",
    label: "Contacted",
    dot: "bg-amber-500",
    headerBg: "border-t-2 border-t-amber-500",
    badgeClass: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  },
  {
    key: "interested",
    label: "Interested",
    dot: "bg-purple-500",
    headerBg: "border-t-2 border-t-purple-500",
    badgeClass: "bg-purple-500/15 text-purple-500 border-purple-500/30",
  },
  {
    key: "in_progress",
    label: "In Counseling",
    dot: "bg-indigo-500",
    headerBg: "border-t-2 border-t-indigo-500",
    badgeClass: "bg-indigo-500/15 text-indigo-500 border-indigo-500/30",
  },
  {
    key: "enrolled",
    label: "Enrolled",
    dot: "bg-emerald-500",
    headerBg: "border-t-2 border-t-emerald-500",
    badgeClass: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
  },
  {
    key: "lost",
    label: "Lost / Closed",
    dot: "bg-muted-foreground",
    headerBg: "border-t-2 border-t-muted-foreground/50",
    badgeClass: "bg-muted text-muted-foreground border-border",
  },
];

interface LeadsKanbanBoardProps<T extends KanbanLead> {
  leads: T[];
  agents: KanbanAgent[];
  isAdminOrOwner: boolean;
  openingChatId: string | null;
  onStatusChange: (leadId: string, newStatus: string) => void;
  onAssignAgent: (leadId: string, agentId: string | null) => void;
  onOpenChat: (lead: T) => void;
  onOpenNotes: (lead: T) => void;
  onOpenDetails: (lead: T) => void;
}

export function LeadsKanbanBoard<T extends KanbanLead>({
  leads,
  agents,
  isAdminOrOwner,
  openingChatId,
  onStatusChange,
  onAssignAgent,
  onOpenChat,
  onOpenNotes,
  onOpenDetails,
}: LeadsKanbanBoardProps<T>) {
  const [draggedLeadId, setDraggedLeadId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const map = new Map<string, T[]>();
    for (const stage of KANBAN_STAGES) map.set(stage.key, []);
    for (const lead of leads) {
      const bucket = map.get(lead.lead_status) ?? map.get("new")!;
      bucket.push(lead);
    }
    return map;
  }, [leads]);

  const handleDropOnStage = (stageKey: string) => {
    if (!draggedLeadId) return;
    const draggedLead = leads.find((l) => l.id === draggedLeadId);
    setDraggedLeadId(null);
    setDragOverStage(null);
    if (!draggedLead || draggedLead.lead_status === stageKey) return;
    onStatusChange(draggedLead.id, stageKey);
  };

  return (
    <div className="flex gap-3 overflow-x-auto pb-4">
      {KANBAN_STAGES.map((stage) => {
        const columnLeads = grouped.get(stage.key) ?? [];
        const isDropTarget = dragOverStage === stage.key;

        return (
          <div
            key={stage.key}
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverStage !== stage.key) setDragOverStage(stage.key);
            }}
            onDragLeave={() => {
              if (dragOverStage === stage.key) setDragOverStage(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              handleDropOnStage(stage.key);
            }}
            className={cn(
              "flex min-h-[420px] w-72 shrink-0 flex-col rounded-xl border border-border bg-muted/25 transition-all",
              stage.headerBg,
              isDropTarget && "ring-2 ring-primary/50 bg-primary/5",
            )}
          >
            {/* Column Header */}
            <div className="flex items-center justify-between border-b border-border/60 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className={cn("h-2.5 w-2.5 rounded-full", stage.dot)} />
                <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
                  {stage.label}
                </h3>
              </div>
              <Badge
                variant="outline"
                className={cn("h-5 px-1.5 text-[11px] font-semibold", stage.badgeClass)}
              >
                {columnLeads.length}
              </Badge>
            </div>

            {/* Cards */}
            <div className="flex flex-1 flex-col gap-2.5 p-2.5">
              {columnLeads.length === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 p-4 text-center text-[11px] text-muted-foreground">
                  Drag a lead here or use the stage menu
                </div>
              ) : (
                columnLeads.map((lead) => {
                  const isDragging = draggedLeadId === lead.id;
                  const isOpeningChat = openingChatId === lead.id;

                  return (
                    <div
                      key={lead.id}
                      draggable
                      onDragStart={() => setDraggedLeadId(lead.id)}
                      onDragEnd={() => {
                        setDraggedLeadId(null);
                        setDragOverStage(null);
                      }}
                      className={cn(
                        "group rounded-xl border border-border bg-card p-3 shadow-xs transition-all hover:border-primary/40 hover:shadow-sm cursor-grab active:cursor-grabbing",
                        isDragging && "opacity-50 scale-[0.98]",
                      )}
                    >
                      {/* Top row: Name + Drag handle + WA badge */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50 group-hover:text-muted-foreground" />
                            <button
                              type="button"
                              onClick={() => onOpenDetails(lead)}
                              className="truncate text-left text-sm font-semibold text-foreground hover:text-primary"
                            >
                              {lead.status === "token_required"
                                ? "Meta Lead (Pending)"
                                : lead.full_name}
                            </button>
                          </div>
                        </div>
                        {lead.whatsapp_sent ? (
                          <Badge
                            variant="outline"
                            className="shrink-0 gap-0.5 border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0 text-[10px] text-emerald-500"
                          >
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            WA Sent
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="shrink-0 border-border bg-muted/40 px-1.5 py-0 text-[10px] text-muted-foreground"
                          >
                            Pending
                          </Badge>
                        )}
                      </div>

                      {/* Contact Info */}
                      <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                        <p className="flex items-center gap-1.5 font-mono text-[11px] text-foreground/90">
                          <Phone className="h-3 w-3 shrink-0 text-emerald-500" />
                          <span className="truncate">{lead.phone}</span>
                        </p>
                        {lead.email && (
                          <p className="flex items-center gap-1.5 truncate text-[11px]">
                            <Mail className="h-3 w-3 shrink-0" />
                            <span className="truncate">{lead.email}</span>
                          </p>
                        )}
                      </div>

                      {/* Course / College / Campaign Pills */}
                      {(lead.course || lead.college || lead.campaign_name) && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {lead.course && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              <GraduationCap className="h-2.5 w-2.5 shrink-0" />
                              <span className="max-w-36 truncate">{lead.course}</span>
                            </span>
                          )}
                          {lead.college && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              <School className="h-2.5 w-2.5 shrink-0" />
                              <span className="max-w-36 truncate">{lead.college}</span>
                            </span>
                          )}
                          {lead.campaign_name && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-purple-500/10 px-1.5 py-0.5 text-[10px] text-purple-400">
                              <Megaphone className="h-2.5 w-2.5 shrink-0" />
                              <span className="max-w-36 truncate">{lead.campaign_name}</span>
                            </span>
                          )}
                        </div>
                      )}

                      {/* Stage & Counselor Quick Controls */}
                      <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-border/60 pt-2">
                        <select
                          value={lead.lead_status}
                          onChange={(e) => onStatusChange(lead.id, e.target.value)}
                          aria-label="Move lead stage"
                          className="h-6 max-w-[120px] rounded border border-border bg-background px-1.5 text-[11px] font-medium text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                        >
                          {KANBAN_STAGES.map((s) => (
                            <option key={s.key} value={s.key}>
                              {s.label}
                            </option>
                          ))}
                        </select>

                        {isAdminOrOwner ? (
                          <select
                            value={lead.assigned_to || ""}
                            onChange={(e) =>
                              onAssignAgent(lead.id, e.target.value || null)
                            }
                            aria-label="Assign counselor"
                            className="h-6 max-w-[120px] rounded border border-border bg-background px-1.5 text-[11px] text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                          >
                            <option value="">Unassigned</option>
                            {agents.map((a) => (
                              <option key={a.userId} value={a.userId}>
                                {a.fullName}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="inline-flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                            <User className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {lead.assigned_agent?.fullName || "Unassigned"}
                            </span>
                          </span>
                        )}
                      </div>

                      {/* Quick Action Buttons */}
                      <div className="mt-2 flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          disabled={isOpeningChat}
                          onClick={() => onOpenChat(lead)}
                          className="h-7 flex-1 gap-1 text-[11px]"
                        >
                          {isOpeningChat ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <MessageSquare className="h-3 w-3" />
                          )}
                          Chat
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onOpenNotes(lead)}
                          className="h-7 gap-1 px-2 text-[11px]"
                          title="Notes"
                        >
                          <FileText className="h-3 w-3" />
                          Notes
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => onOpenDetails(lead)}
                          className="h-7 w-7 p-0"
                          title="View Details"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
