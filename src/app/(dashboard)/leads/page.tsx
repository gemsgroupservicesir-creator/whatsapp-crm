"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  UserCheck,
  Search,
  Filter,
  RefreshCw,
  MessageSquare,
  Sparkles,
  School,
  GraduationCap,
  MapPin,
  Clock,
  User,
  Plus,
  Trash2,
  ExternalLink,
  Phone,
  Mail,
  SlidersHorizontal,
  ChevronRight,
  HelpCircle,
  FileText,
  CheckCircle2,
  AlertCircle,
  Settings,
  Megaphone,
  Send,
  ChevronDown,
  Bot,
  Check,
  Share2,
  LayoutTemplate,
  QrCode,
  Smartphone,
  Kanban,
  List,
} from "lucide-react";
import { LeadsKanbanBoard } from "@/components/leads/leads-kanban-board";
import {
  AgentQrConnectDialog,
  type AgentSessionPayload,
} from "@/components/whatsapp/agent-qr-connect-dialog";
import { parseLeadNotes, type LeadNote } from "@/lib/leads/notes";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

interface Agent {
  userId: string;
  fullName: string;
  email: string | null;
  role: string;
}

interface Lead {
  id: string;
  account_id: string;
  leadgen_id: string | null;
  form_id: string | null;
  form_name: string | null;
  campaign_name: string | null;
  ad_name: string | null;
  full_name: string;
  phone: string;
  email: string | null;
  college: string | null;
  course: string | null;
  city: string | null;
  status: string;
  lead_status: "new" | "contacted" | "interested" | "in_progress" | "enrolled" | "lost";
  notes: string | null;
  assigned_to: string | null;
  assigned_at: string | null;
  assigned_agent: Agent | null;
  contact_id: string | null;
  conversation_id: string | null;
  whatsapp_sent: boolean;
  raw_data: Record<string, unknown> | null;
  created_at: string;
}

interface AssignmentRule {
  id: string;
  account_id: string;
  name: string;
  is_active: boolean;
  priority: number;
  criteria_type: "college" | "course" | "form_name" | "campaign_name" | "any";
  operator: "contains" | "equals" | "starts_with" | "ends_with";
  match_value: string;
  assign_to_user_id: string;
  followup_template_name?: string;
  ai_auto_chat_enabled?: boolean;
  ai_campaign_prompt?: string | null;
  created_at: string;
  agent?: Agent | null;
}

const STATUS_CONFIG: Record<
  string,
  { label: string; bg: string; text: string; border: string }
> = {
  new: { label: "New Lead", bg: "bg-blue-500/10", text: "text-blue-500", border: "border-blue-500/20" },
  contacted: { label: "Contacted", bg: "bg-amber-500/10", text: "text-amber-500", border: "border-amber-500/20" },
  interested: { label: "Interested", bg: "bg-purple-500/10", text: "text-purple-500", border: "border-purple-500/20" },
  in_progress: { label: "In Counseling", bg: "bg-indigo-500/10", text: "text-indigo-500", border: "border-indigo-500/20" },
  enrolled: { label: "Enrolled", bg: "bg-emerald-500/10", text: "text-emerald-500", border: "border-emerald-500/20" },
  lost: { label: "Lost / Closed", bg: "bg-muted", text: "text-muted-foreground", border: "border-border" },
};

export default function LeadsPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"all" | "my" | "unassigned" | "rules">("all");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [stats, setStats] = useState({ total: 0, myLeads: 0, unassigned: 0, converted: 0 });
  const [agents, setAgents] = useState<Agent[]>([]);
  const [colleges, setColleges] = useState<string[]>([]);
  const [courses, setCourses] = useState<string[]>([]);
  const [forms, setForms] = useState<string[]>([]);
  const [campaigns, setCampaigns] = useState<string[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string>("");
  const [userRole, setUserRole] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const initialTabSetRef = useRef(false);
  const [viewMode, setViewMode] = useState<"kanban" | "table">("kanban");

  useEffect(() => {
    try {
      const saved = localStorage.getItem("wacrm_leads_view_mode");
      if (saved === "table" || saved === "kanban") {
        setViewMode(saved);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleViewModeChange = (mode: "kanban" | "table") => {
    setViewMode(mode);
    try {
      localStorage.setItem("wacrm_leads_view_mode", mode);
    } catch {
      // ignore storage errors
    }
  };

  // Filters
  const [search, setSearch] = useState("");
  const [filterCollege, setFilterCollege] = useState("all");
  const [filterCourse, setFilterCourse] = useState("all");
  const [filterCampaign, setFilterCampaign] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterAgent, setFilterAgent] = useState("all");

  // Lead details & notes modal
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [currentNotesList, setCurrentNotesList] = useState<LeadNote[]>([]);
  const [newNoteInput, setNewNoteInput] = useState("");
  const [noteAuthorType, setNoteAuthorType] = useState<"counselor" | "ai_agent">("counselor");
  const [addingNote, setAddingNote] = useState(false);

  // Delete lead state
  const [leadToDelete, setLeadToDelete] = useState<Lead | null>(null);
  const [deletingLead, setDeletingLead] = useState(false);

  // Manual Send Email state
  const [emailModalLead, setEmailModalLead] = useState<Lead | null>(null);
  const [emailModalSubject, setEmailModalSubject] = useState("");
  const [emailModalType, setEmailModalType] = useState<"welcome" | "follow_up">("welcome");
  const [emailPreviewHtml, setEmailPreviewHtml] = useState<string | null>(null);
  const [loadingEmailPreview, setLoadingEmailPreview] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [sendFollowUpEmailOnNote, setSendFollowUpEmailOnNote] = useState(true);
  const [emailTemplates, setEmailTemplates] = useState<Array<{ id: string; name: string; category: string; subject: string; bodyHtml: string; bodyText?: string }>>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [loadingEmailTemplates, setLoadingEmailTemplates] = useState(false);

  // Assignment Rules state
  const [rules, setRules] = useState<AssignmentRule[]>([]);
  const [loadingRules, setLoadingRules] = useState(false);
  const [applyingRules, setApplyingRules] = useState(false);
  const [isNewRuleOpen, setIsNewRuleOpen] = useState(false);
  const [ruleName, setRuleName] = useState("");
  const [criteriaType, setCriteriaType] = useState<"college" | "course" | "form_name" | "campaign_name" | "any">("college");
  const [operator, setOperator] = useState<"contains" | "equals" | "starts_with" | "ends_with">("contains");
  const [matchValue, setMatchValue] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [rulePriority, setRulePriority] = useState(1);
  const [ruleFollowupTemplate, setRuleFollowupTemplate] = useState("education_admissions_welcome");
  const [ruleAiChatEnabled, setRuleAiChatEnabled] = useState(true);
  const [ruleAiCampaignPrompt, setRuleAiCampaignPrompt] = useState("");
  const [savingRule, setSavingRule] = useState(false);

  // Auto-detected campaigns from Meta Ads, CTWA, and logs
  const [detectedCampaigns, setDetectedCampaigns] = useState<Array<{
    name: string;
    source: string;
    status: string;
    leadsCount: number;
    forms?: string[];
    adNames?: string[];
  }>>([]);
  const [detectingCampaigns, setDetectingCampaigns] = useState(false);
  const [syncingMetaLeads, setSyncingMetaLeads] = useState(false);

  // Test Simulator state
  const [simulating, setSimulating] = useState(false);

  // WhatsApp welcome dispatch & per-agent QR session state
  const [sendingWhatsAppId, setSendingWhatsAppId] = useState<string | null>(null);
  const [bulkSendingWhatsApp, setBulkSendingWhatsApp] = useState(false);
  const [agentSession, setAgentSession] = useState<AgentSessionPayload | null>(null);
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);
  const agentQrConnected = agentSession?.session?.status === "connected";

  const handleOpenLeadChat = async (lead: Lead) => {
    if (lead.conversation_id) {
      router.push(`/inbox?c=${lead.conversation_id}`);
      return;
    }
    try {
      setOpeningChatId(lead.id);
      const res = await fetch("/api/inbox/start-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: lead.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.conversation?.id) {
        throw new Error(data?.error || "Failed to open WhatsApp conversation");
      }
      const convId = String(data.conversation.id);
      setLeads((prev) =>
        prev.map((l) => (l.id === lead.id ? { ...l, conversation_id: convId } : l))
      );
      if (selectedLead && selectedLead.id === lead.id) {
        setSelectedLead((prev) => (prev ? { ...prev, conversation_id: convId } : null));
      }
      router.push(`/inbox?c=${convId}`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not open WhatsApp chat");
    } finally {
      setOpeningChatId(null);
    }
  };

  const handleSendWhatsApp = async (lead: Lead) => {
    const senderMode = "agent_qr";

    try {
      setSendingWhatsAppId(lead.id);
      const res = await fetch("/api/leads/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: lead.id,
          ...(senderMode ? { sender_mode: senderMode } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const errMsg = data.error || "Failed to send WhatsApp message";
        if (typeof errMsg === "string" && errMsg.includes("Scan My WhatsApp")) {
          setQrDialogOpen(true);
        }
        throw new Error(errMsg);
      }

      if (data.channel === "agent_qr") {
        toast.success(
          `WhatsApp welcome sent to ${lead.full_name} from your WhatsApp (${data.senderPhoneNumber || "QR"})!`
        );
      } else {
        toast.success(
          `WhatsApp welcome template ("${data.templateUsed || "welcome"}") sent to ${lead.full_name} from Cloud API (${data.cloudPhoneNumber || "+91 89718 71113"})!`
        );
      }
      setLeads((prev) =>
        prev.map((l) =>
          l.id === lead.id
            ? {
                ...l,
                whatsapp_sent: true,
                conversation_id: data.conversationId || l.conversation_id,
                notes: data.updatedNotes ? JSON.stringify(data.updatedNotes) : l.notes,
              }
            : l
        )
      );
      if (selectedLead && selectedLead.id === lead.id) {
        setSelectedLead((prev) =>
          prev
            ? {
                ...prev,
                whatsapp_sent: true,
                conversation_id: data.conversationId || prev.conversation_id,
                notes: data.updatedNotes ? JSON.stringify(data.updatedNotes) : prev.notes,
              }
            : null
        );
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to send WhatsApp message");
    } finally {
      setSendingWhatsAppId(null);
    }
  };

  const handleBulkSendWhatsApp = async () => {
    try {
      setBulkSendingWhatsApp(true);
      const res = await fetch("/api/leads/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bulk: true, onlyFailed: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send bulk WhatsApp messages");

      toast.success(
        `Sent ${data.sentCount} WhatsApp welcome message${data.sentCount === 1 ? "" : "s"} (${data.failedCount} failed) from Cloud API!`
      );
      fetchLeads();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to bulk send WhatsApp messages");
    } finally {
      setBulkSendingWhatsApp(false);
    }
  };

  const fetchDetectedCampaigns = useCallback(async (showToast = false) => {
    try {
      setDetectingCampaigns(true);
      const res = await fetch("/api/leads/campaigns/detect");
      if (!res.ok) throw new Error("Failed to detect campaigns");
      const data = await res.json();
      if (data.campaigns) {
        setDetectedCampaigns(data.campaigns);
        setCampaigns((prev) => {
          const names = data.campaigns.map((c: { name: string }) => c.name);
          return Array.from(new Set([...prev, ...names])).sort();
        });
        if (showToast) {
          toast.success(`Discovered ${data.campaigns.length} campaigns from Meta Ads & logs!`);
        }
      }
    } catch (err) {
      console.warn("Error detecting campaigns:", err);
      if (showToast) toast.error("Could not detect campaigns from Meta");
    } finally {
      setDetectingCampaigns(false);
    }
  }, []);

  const handleSyncMetaLeads = async () => {
    try {
      setSyncingMetaLeads(true);
      const res = await fetch("/api/leads/meta/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to sync Meta leads");
      toast.success(data.message || "Meta leads synced successfully!");
      fetchLeads();
      fetchDetectedCampaigns();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to sync Meta leads");
    } finally {
      setSyncingMetaLeads(false);
    }
  };

  const handleApplyRules = async (onlyUnassigned = true) => {
    try {
      setApplyingRules(true);
      const res = await fetch("/api/leads/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply", onlyUnassigned }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to run auto-assignment");
      toast.success(data.message || `Auto-assignment completed! Assigned ${data.assignedCount ?? 0} leads.`);
      fetchLeads();
      if (activeTab === "rules") fetchRules();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to run auto-assignment");
    } finally {
      setApplyingRules(false);
    }
  };

  const fetchLeads = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (activeTab === "my") params.set("tab", "my");
      if (activeTab === "unassigned") params.set("tab", "unassigned");
      if (filterStatus !== "all") params.set("status", filterStatus);
      if (filterCollege !== "all") params.set("college", filterCollege);
      if (filterCourse !== "all") params.set("course", filterCourse);
      if (filterCampaign !== "all") params.set("campaign", filterCampaign);
      if (filterAgent !== "all") params.set("agentId", filterAgent);
      if (search) params.set("search", search);

      const res = await fetch(`/api/leads?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load leads");
      const data = await res.json();

      setLeads(data.leads || []);
      setStats(data.stats || { total: 0, myLeads: 0, unassigned: 0, converted: 0 });
      setAgents(data.agents || []);
      setColleges(data.colleges || []);
      setCourses(data.courses || []);
      setForms(data.forms || []);
      setCampaigns(data.campaigns || []);
      setCurrentUserId(data.currentUserId || "");
      setUserRole(data.userRole || "");

      // Enforce agents strictly to "my" leads tab
      if (data.userRole === "agent" && activeTab !== "my") {
        initialTabSetRef.current = true;
        setActiveTab("my");
      }
    } catch (err) {
      console.error(err);
      toast.error("Failed to fetch leads");
    } finally {
      setLoading(false);
    }
  }, [activeTab, filterStatus, filterCollege, filterCourse, filterCampaign, filterAgent, search]);

  const fetchRules = async () => {
    try {
      setLoadingRules(true);
      const res = await fetch("/api/leads/rules", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load assignment rules");
      const data = await res.json();
      setRules(data.rules || []);
    } catch (err) {
      console.error(err);
      toast.error("Failed to load rules");
    } finally {
      setLoadingRules(false);
    }
  };

  useEffect(() => {
    fetchDetectedCampaigns();
  }, [fetchDetectedCampaigns]);

  useEffect(() => {
    let active = true;
    fetch("/api/whatsapp/agent-session", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json().catch(() => null)) as AgentSessionPayload | null;
      })
      .then((payload) => {
        if (active && payload) setAgentSession(payload);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activeTab === "rules") {
      fetchRules();
    } else {
      fetchLeads();
    }
  }, [fetchLeads, activeTab]);

  // Handle lead status change
  const handleStatusChange = async (leadId: string, newStatus: string) => {
    try {
      const res = await fetch("/api/leads", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: leadId, lead_status: newStatus }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      toast.success("Lead status updated");
      setLeads((prev) =>
        prev.map((l) => (l.id === leadId ? { ...l, lead_status: newStatus as any } : l))
      );
    } catch {
      toast.error("Could not update status");
    }
  };

  // Handle lead agent assignment
  const handleAssignAgent = async (leadId: string, newAgentId: string | null) => {
    try {
      const res = await fetch("/api/leads", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: leadId, assigned_to: newAgentId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Failed to assign agent");
      const assignedAgent = agents.find((a) => a.userId === newAgentId) || null;
      toast.success(assignedAgent ? `Assigned to ${assignedAgent.fullName}` : "Lead unassigned");
      setLeads((prev) =>
        prev.map((l) =>
          l.id === leadId
            ? {
                ...l,
                assigned_to: newAgentId,
                assigned_agent: assignedAgent,
                conversation_id: data?.lead?.conversation_id ?? l.conversation_id,
              }
            : l
        )
      );
      // Refresh stats
      fetchLeads();
    } catch {
      toast.error("Could not assign lead");
    }
  };

  const [retryingId, setRetryingId] = useState<string | null>(null);

  // Retry fetching lead details from Meta Graph API
  const handleRetryFetch = async (leadId: string) => {
    try {
      setRetryingId(leadId);
      const res = await fetch("/api/leads", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: leadId, action: "retry_fetch" }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to fetch lead details");
      }
      toast.success("Lead details fetched from Meta successfully!");
      fetchLeads();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to fetch lead");
    } finally {
      setRetryingId(null);
    }
  };

  // Delete a lead
  const handleDeleteLead = async (leadId: string) => {
    try {
      setDeletingLead(true);
      const res = await fetch(`/api/leads?id=${leadId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete lead");
      }
      toast.success("Lead deleted successfully");
      setLeadToDelete(null);
      fetchLeads();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to delete lead");
    } finally {
      setDeletingLead(false);
    }
  };

  // Open Notes Dialog for a lead
  const handleOpenNotes = (lead: Lead) => {
    setSelectedLead(lead);
    setCurrentNotesList(parseLeadNotes(lead.notes));
    setNewNoteInput("");
    setNoteAuthorType("counselor");
    setIsNotesOpen(true);
  };

  // Add multiple notes (Counselor Note or AI Agent Note)
  const handleAddNote = async () => {
    if (!selectedLead || !newNoteInput.trim()) return;
    try {
      setAddingNote(true);
      const shouldSendEmail = Boolean(sendFollowUpEmailOnNote && selectedLead.email);

      const res = await fetch("/api/leads", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: selectedLead.id,
          new_note: {
            text: newNoteInput.trim(),
            author_type: noteAuthorType,
            author_name: noteAuthorType === "ai_agent" ? "AI Admissions Agent" : "Counselor",
          },
          send_follow_up_email: shouldSendEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to add note");

      const updatedNotes = data.parsed_notes || parseLeadNotes(data.lead?.notes);
      setCurrentNotesList(updatedNotes);
      setLeads((prev) =>
        prev.map((l) => (l.id === selectedLead.id ? { ...l, notes: data.lead?.notes || l.notes } : l))
      );
      if (selectedLead) {
        setSelectedLead((prev) => (prev ? { ...prev, notes: data.lead?.notes || prev.notes } : null));
      }
      setNewNoteInput("");

      if (data.follow_up_email?.sent) {
        toast.success(
          `Note saved & auto follow-up email sent to ${selectedLead.email}!`
        );
      } else {
        toast.success(
          noteAuthorType === "ai_agent"
            ? "AI Agent note added! AI will use this in WhatsApp follow-ups."
            : "Counselor note recorded! AI agent briefed."
        );
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to add note");
    } finally {
      setAddingNote(false);
    }
  };

  // Pre-fill AI insight note based on student lead details
  const handleAiSuggestNote = () => {
    if (!selectedLead) return;
    const course = selectedLead.course ? selectedLead.course : "Academic Programs";
    const inst = selectedLead.college ? selectedLead.college : "Partner Institutions";
    const city = selectedLead.city ? `from ${selectedLead.city}` : "";
    const text = `Student ${city} is inquiring for ${course} at ${inst}. Verify qualifying examination score (>60%), discuss scholarship eligibility percentage, and schedule a 1-on-1 counseling call.`;
    setNewNoteInput(text);
    setNoteAuthorType("ai_agent");
  };

  const handleOpenEmailModal = async (lead: Lead, type: "welcome" | "follow_up" = "welcome") => {
    setEmailModalLead(lead);
    setEmailModalType(type);
    setEmailPreviewHtml(null);
    const course = lead.course || "Higher Education";
    const college = lead.college || "GEMS Education";

    // Load templates if not yet cached
    let currentTemplates = emailTemplates;
    if (currentTemplates.length === 0) {
      try {
        setLoadingEmailTemplates(true);
        const res = await fetch("/api/email/templates");
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.templates) && data.templates.length > 0) {
            setEmailTemplates(data.templates);
            currentTemplates = data.templates;
          }
        }
      } catch (err) {
        console.warn("Failed to load templates:", err);
      } finally {
        setLoadingEmailTemplates(false);
      }
    }

    if (type === "follow_up") {
      const followUpTmpl = currentTemplates.find((t) => t.category === "follow_up") || currentTemplates[0];
      if (followUpTmpl) setSelectedTemplateId(followUpTmpl.id);
      setEmailModalSubject(`Follow-up regarding your ${course} Inquiry — ${college}`);
      try {
        setLoadingEmailPreview(true);
        const res = await fetch("/api/email/follow-up-lead", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            leadId: lead.id,
            accountId: lead.account_id,
            previewOnly: true,
          }),
        });
        if (res.ok) {
          const pData = await res.json();
          if (pData.subject) setEmailModalSubject(pData.subject);
          if (pData.html) setEmailPreviewHtml(pData.html);
        }
      } catch (err) {
        console.warn("Failed to load email preview:", err);
      } finally {
        setLoadingEmailPreview(false);
      }
    } else {
      const welcomeTmpl = currentTemplates.find((t) => t.category === "welcome") || currentTemplates[0];
      if (welcomeTmpl) {
        setSelectedTemplateId(welcomeTmpl.id);
        const interpSub = welcomeTmpl.subject
          .replace(/\{\{course\}\}/gi, course)
          .replace(/\{\{college\}\}/gi, college)
          .replace(/\{\{name\}\}/gi, lead.full_name)
          .replace(/\{\{year\}\}/gi, "2027/28");
        setEmailModalSubject(interpSub);
      } else {
        setEmailModalSubject(`Welcome to ${college} — ${course} Admissions 2027/28`);
      }
    }
  };

  const handleSelectTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    const chosen = emailTemplates.find((t) => t.id === templateId);
    if (!chosen || !emailModalLead) return;

    const course = emailModalLead.course || "Higher Education";
    const college = emailModalLead.college || "GEMS Education";
    const name = emailModalLead.full_name;

    const interpSub = chosen.subject
      .replace(/\{\{course\}\}/gi, course)
      .replace(/\{\{college\}\}/gi, college)
      .replace(/\{\{name\}\}/gi, name)
      .replace(/\{\{year\}\}/gi, "2027/28");

    setEmailModalSubject(interpSub);
  };

  const handleSendLeadEmail = async () => {
    if (!emailModalLead) return;
    try {
      setSendingEmail(true);
      const endpoint =
        emailModalType === "follow_up"
          ? "/api/email/follow-up-lead"
          : "/api/email/send-lead";

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: emailModalLead.id,
          accountId: emailModalLead.account_id,
          customSubject: emailModalSubject.trim() || undefined,
          templateId: selectedTemplateId || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to dispatch email");
      }

      toast.success(
        data.message ||
          (emailModalType === "follow_up"
            ? `Follow-up email sent to ${emailModalLead.email}!`
            : `Welcome email sent to ${emailModalLead.email}!`)
      );

      if (data.parsed_notes) {
        setCurrentNotesList(data.parsed_notes);
      }

      // Update local lead state so notes and email delivery status reflect immediately
      setLeads((prev) =>
        prev.map((l) => {
          if (l.id !== emailModalLead.id) return l;
          const currentRaw = (l.raw_data && typeof l.raw_data === "object") ? l.raw_data : {};
          return {
            ...l,
            notes: data.parsed_notes ? JSON.stringify(data.parsed_notes) : l.notes,
            raw_data: {
              ...currentRaw,
              email_delivery: {
                sent: true,
                sent_at: new Date().toISOString(),
                message_id: data.id,
                to: emailModalLead.email,
                subject: emailModalSubject,
              },
            },
          };
        })
      );

      if (selectedLead && selectedLead.id === emailModalLead.id && data.parsed_notes) {
        setSelectedLead((prev) => (prev ? { ...prev, notes: JSON.stringify(data.parsed_notes) } : null));
      }

      setEmailModalLead(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      setSendingEmail(false);
    }
  };

  // Create Assignment Rule
  const handleCreateRule = async () => {
    if (!ruleName.trim() || !matchValue.trim() || !assigneeId) {
      toast.error("Please fill in Rule Name, Match Value, and Select an Agent");
      return;
    }
    try {
      setSavingRule(true);
      const res = await fetch("/api/leads/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: ruleName.trim(),
          criteria_type: criteriaType,
          operator,
          match_value: matchValue.trim(),
          assign_to_user_id: assigneeId,
          priority: Number(rulePriority) || 1,
          followup_template_name: ruleFollowupTemplate,
          ai_auto_chat_enabled: ruleAiChatEnabled,
          ai_campaign_prompt: ruleAiCampaignPrompt.trim() || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Failed to create rule");
      }
      toast.success("Lead assignment rule created!");
      setIsNewRuleOpen(false);
      setRuleName("");
      setMatchValue("");
      setRuleAiCampaignPrompt("");
      fetchRules();
    } catch (err: any) {
      toast.error(err.message || "Could not save rule");
    } finally {
      setSavingRule(false);
    }
  };

  // Toggle Rule Status
  const handleToggleRule = async (ruleId: string, currentActive: boolean) => {
    try {
      const res = await fetch("/api/leads/rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: ruleId, is_active: !currentActive }),
      });
      if (!res.ok) throw new Error("Failed to update rule");
      setRules((prev) =>
        prev.map((r) => (r.id === ruleId ? { ...r, is_active: !currentActive } : r))
      );
      toast.success(!currentActive ? "Rule activated" : "Rule paused");
    } catch {
      toast.error("Could not update rule");
    }
  };

  // Delete Rule
  const handleDeleteRule = async (ruleId: string) => {
    if (!confirm("Are you sure you want to delete this assignment rule?")) return;
    try {
      const res = await fetch(`/api/leads/rules?id=${ruleId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete rule");
      toast.success("Rule deleted");
      setRules((prev) => prev.filter((r) => r.id !== ruleId));
    } catch {
      toast.error("Could not delete rule");
    }
  };

  // Simulate Lead
  const handleSimulateLead = async () => {
    try {
      setSimulating(true);
      const res = await fetch("/api/account/leads/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Rohan Verma",
          phone: "+9779812345678",
          email: "rohan.verma@example.com",
          college: "NIT Rourkela",
          course: "Computer Science",
          formName: "GEMS_NIT_Engineering_2027_28_Nepal",
          campaignName: "GEMS_NIT_Admissions_2027_28",
          adName: "ad2",
        }),
      });
      if (!res.ok) throw new Error("Simulation failed");
      toast.success("Simulated lead captured & processed!");
      fetchLeads();
    } catch {
      toast.error("Simulation error");
    } finally {
      setSimulating(false);
    }
  };

  const isAdminOrOwner = userRole === "owner" || userRole === "admin";

  return (
    <div className="flex flex-col gap-6 p-4 md:p-6 max-w-7xl mx-auto w-full">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Leads & Meta Ad Forms</h1>
            <Badge variant="outline" className="border-primary/30 text-primary bg-primary/5">
              Live
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            Capture, track, and automatically assign Facebook & Instagram Instant Form leads to counselors.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant={agentQrConnected ? "outline" : "default"}
            size="sm"
            onClick={() => setQrDialogOpen(true)}
            className={cn(
              "h-9 gap-1.5 cursor-pointer",
              agentQrConnected
                ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20"
                : "bg-emerald-600 hover:bg-emerald-700 text-white"
            )}
            title="Connect or check your personal WhatsApp QR session"
          >
            {agentQrConnected ? (
              <Smartphone className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <QrCode className="h-4 w-4" />
            )}
            <span>
              {agentQrConnected
                ? `My WhatsApp${agentSession?.session?.phoneNumber ? ` (+${agentSession.session.phoneNumber})` : ""}`
                : "Scan My WhatsApp"}
            </span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={fetchLeads}
            disabled={loading}
            className="h-9 gap-1.5"
          >
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            Refresh
          </Button>

          {isAdminOrOwner && (
            <>
              {leads.filter((l) => !l.whatsapp_sent && l.phone && l.phone !== "Pending Token").length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleBulkSendWhatsApp}
                  disabled={bulkSendingWhatsApp}
                  className="h-9 gap-1.5 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer"
                  title="Send WhatsApp welcome message to all pending leads using Cloud API (+91 89718 71113)"
                >
                  <MessageSquare className={cn("h-4 w-4 text-emerald-500", bulkSendingWhatsApp && "animate-spin")} />
                  <span>
                    {bulkSendingWhatsApp
                      ? "Sending..."
                      : `Send WA to Pending (${leads.filter((l) => !l.whatsapp_sent && l.phone && l.phone !== "Pending Token").length})`}
                  </span>
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                onClick={() => handleApplyRules(true)}
                disabled={applyingRules}
                className="h-9 gap-1.5 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer"
                title="Run active auto-assignment rules on all unassigned leads"
              >
                <SlidersHorizontal className={cn("h-4 w-4 text-emerald-500", applyingRules && "animate-spin")} />
                Run Auto-Assignment
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={handleSimulateLead}
                disabled={simulating}
                className="h-9 gap-1.5 border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-500/10"
              >
                <Sparkles className={cn("h-4 w-4 text-purple-500", simulating && "animate-spin")} />
                Test Lead Simulator
              </Button>

              <Link href="/settings?tab=leads">
                <Button size="sm" className="h-9 gap-1.5 bg-primary text-primary-foreground">
                  <Share2 className="h-4 w-4" />
                  Meta Webhook Settings
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>

      {/* Metrics Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        {isAdminOrOwner ? (
          <>
            <Card className="bg-card border-border shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Total Leads</p>
                  <h3 className="text-2xl font-bold mt-1">{stats.total}</h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                  <UserCheck className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-xs border-blue-500/20 bg-blue-500/5">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-blue-600 dark:text-blue-400 uppercase tracking-wider">My Leads</p>
                  <h3 className="text-2xl font-bold mt-1 text-blue-600 dark:text-blue-400">{stats.myLeads}</h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-blue-500/20 flex items-center justify-center text-blue-500">
                  <User className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Unassigned</p>
                  <h3 className="text-2xl font-bold mt-1 text-amber-500">{stats.unassigned}</h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-500">
                  <AlertCircle className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Enrolled / Won</p>
                  <h3 className="text-2xl font-bold mt-1 text-emerald-500">{stats.converted}</h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </>
        ) : (
          <>
            <Card className="bg-card border-border shadow-xs border-blue-500/20 bg-blue-500/5">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-blue-600 dark:text-blue-400 uppercase tracking-wider">My Assigned Leads</p>
                  <h3 className="text-2xl font-bold mt-1 text-blue-600 dark:text-blue-400">{stats.myLeads}</h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-blue-500/20 flex items-center justify-center text-blue-500">
                  <User className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">New Inquiries</p>
                  <h3 className="text-2xl font-bold mt-1 text-blue-500">
                    {leads.filter((l) => l.lead_status === "new").length}
                  </h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-500">
                  <Clock className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">In Counseling</p>
                  <h3 className="text-2xl font-bold mt-1 text-indigo-500">
                    {leads.filter((l) => ["contacted", "interested", "in_progress"].includes(l.lead_status)).length}
                  </h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                  <GraduationCap className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-card border-border shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Enrolled / Won</p>
                  <h3 className="text-2xl font-bold mt-1 text-emerald-500">{stats.converted}</h3>
                </div>
                <div className="h-10 w-10 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </div>

      {/* Alert banner if Meta lead webhook arrived but needs valid token */}
      {leads.some((l) => l.status === "token_required") && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-semibold text-foreground">
                Meta Lead Webhook Arrived! Reconnect Token to Reveal Student Details
              </p>
              <p className="text-muted-foreground mt-0.5">
                Meta successfully delivered your test lead via webhook. However, Meta Graph API returned:{" "}
                <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300">
                  &ldquo;Error validating access token: The session is invalid because the user logged out (Code 190)&rdquo;
                </span>. Update your Token in{" "}
                <Link href="/settings" className="underline font-semibold text-amber-600 dark:text-amber-400">
                  Settings → WhatsApp / Meta Leads
                </Link>{" "}
                and click &ldquo;Retry Fetch&rdquo; to populate the student&apos;s name, phone, and form answers.
              </p>
            </div>
          </div>
          <Link href="/settings" className="shrink-0">
            <Button size="sm" variant="outline" className="text-xs h-8 gap-1.5 border-amber-500/40 text-amber-600 hover:bg-amber-500/10 w-full sm:w-auto">
              <Settings className="h-3.5 w-3.5" />
              Update Token
            </Button>
          </Link>
        </div>
      )}

      {/* Tabs Navigation */}
      <div className="flex items-center justify-between border-b border-border">
        <div className="flex gap-2">
          {isAdminOrOwner ? (
            <>
              <button
                onClick={() => setActiveTab("all")}
                className={cn(
                  "flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors",
                  activeTab === "all"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                All Leads
                <Badge variant="secondary" className="text-xs px-1.5 py-0">
                  {stats.total}
                </Badge>
              </button>

              <button
                onClick={() => setActiveTab("my")}
                className={cn(
                  "flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors",
                  activeTab === "my"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                My Leads
                <Badge variant="secondary" className="text-xs px-1.5 py-0 bg-blue-500/10 text-blue-500 border-none">
                  {stats.myLeads}
                </Badge>
              </button>

              <button
                onClick={() => setActiveTab("unassigned")}
                className={cn(
                  "flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors",
                  activeTab === "unassigned"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                Unassigned
                <Badge variant="secondary" className="text-xs px-1.5 py-0 bg-amber-500/10 text-amber-500 border-none">
                  {stats.unassigned}
                </Badge>
              </button>

              <button
                onClick={() => setActiveTab("rules")}
                className={cn(
                  "flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors",
                  activeTab === "rules"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                <SlidersHorizontal className="h-4 w-4" />
                Auto-Assign Rules
              </button>
            </>
          ) : (
            <button
              onClick={() => setActiveTab("my")}
              className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 border-primary text-primary transition-colors"
            >
              <User className="h-4 w-4" />
              My Assigned Leads
              <Badge variant="secondary" className="text-xs px-1.5 py-0 bg-blue-500/10 text-blue-500 border-none">
                {stats.myLeads}
              </Badge>
            </button>
          )}
        </div>
      </div>

      {/* Main Body */}
      {activeTab === "rules" ? (
        /* Auto-Assignment Rules Tab */
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold">Auto-Assignment Rules</h2>
              <p className="text-xs text-muted-foreground">
                Automatically route incoming Meta leads to specific agents based on College, Course, Campaign, or Form Name.
              </p>
            </div>
            {isAdminOrOwner && (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleApplyRules(true)}
                  disabled={applyingRules}
                  className="gap-1.5 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer"
                  title="Run assignment rules across all currently unassigned leads"
                >
                  <SlidersHorizontal className={cn("h-4 w-4 text-emerald-500", applyingRules && "animate-spin")} />
                  {applyingRules ? "Applying..." : "Apply to Unassigned"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleApplyRules(false)}
                  disabled={applyingRules}
                  className="gap-1.5 text-xs cursor-pointer border-border hover:bg-muted"
                  title="Re-evaluate and re-assign all leads across the workspace according to active rules"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", applyingRules && "animate-spin")} />
                  Re-evaluate All
                </Button>
                <Button onClick={() => setIsNewRuleOpen(true)} size="sm" className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  Add New Rule
                </Button>
              </div>
            )}
          </div>

          <Card className="border-border">
            <CardContent className="p-0">
              {loadingRules ? (
                <div className="py-12 flex flex-col items-center justify-center text-muted-foreground gap-2">
                  <RefreshCw className="h-6 w-6 animate-spin text-primary" />
                  <p className="text-sm">Loading assignment rules...</p>
                </div>
              ) : rules.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center text-center p-6 gap-3">
                  <div className="h-12 w-12 rounded-full bg-primary/10 flex items-center justify-center text-primary">
                    <SlidersHorizontal className="h-6 w-6" />
                  </div>
                  <h3 className="font-semibold text-base">No auto-assignment rules configured yet</h3>
                  <p className="text-xs text-muted-foreground max-w-md">
                    Set up routing rules to automatically assign students to counselors based on the college name, degree/course, or campaign form they submitted.
                  </p>
                  {isAdminOrOwner && (
                    <Button onClick={() => setIsNewRuleOpen(true)} size="sm" className="gap-1.5 mt-2">
                      <Plus className="h-4 w-4" />
                      Create First Rule
                    </Button>
                  )}
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rule Name</TableHead>
                      <TableHead>Condition</TableHead>
                      <TableHead>Assigned Counselor</TableHead>
                      <TableHead>Follow-up & AI</TableHead>
                      <TableHead>Priority</TableHead>
                      <TableHead>Status</TableHead>
                      {isAdminOrOwner && <TableHead className="text-right">Actions</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rules.map((rule) => (
                      <TableRow key={rule.id}>
                        <TableCell className="font-medium">{rule.name}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5 text-xs">
                            <span className="font-semibold capitalize text-foreground">
                              {rule.criteria_type === "form_name" ? "Form Name" : rule.criteria_type}
                            </span>
                            <span className="text-muted-foreground">{rule.operator}</span>
                            <Badge variant="outline" className="font-mono text-xs">
                              &quot;{rule.match_value}&quot;
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Avatar className="h-6 w-6">
                              <AvatarFallback className="text-[10px] bg-primary/10 text-primary">
                                {rule.agent?.fullName?.slice(0, 2).toUpperCase() || "AG"}
                              </AvatarFallback>
                            </Avatar>
                            <span className="text-sm">{rule.agent?.fullName || "Assigned Agent"}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                              <Send className="h-3 w-3 text-emerald-600 shrink-0" />
                              <span className="font-mono text-[11px] truncate max-w-[150px]" title={rule.followup_template_name || "education_admissions_welcome"}>
                                {rule.followup_template_name || "education_admissions_welcome"}
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <Badge
                                variant="secondary"
                                className={cn(
                                  "text-[10px] px-1.5 py-0 flex items-center gap-1 font-normal",
                                  rule.ai_auto_chat_enabled !== false
                                    ? "bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20"
                                    : "bg-muted text-muted-foreground"
                                )}
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                                {rule.ai_auto_chat_enabled !== false ? "AI Auto-Chat Active" : "AI Paused"}
                              </Badge>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="text-xs">
                            Priority #{rule.priority}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Switch
                              checked={rule.is_active}
                              onCheckedChange={() => handleToggleRule(rule.id, rule.is_active)}
                              disabled={!isAdminOrOwner}
                            />
                            <span className="text-xs text-muted-foreground">
                              {rule.is_active ? "Active" : "Paused"}
                            </span>
                          </div>
                        </TableCell>
                        {isAdminOrOwner && (
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => handleDeleteRule(rule.id)}
                              className="h-8 w-8 text-destructive hover:bg-destructive/10"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        /* Leads Table & Filters */
        <div className="flex flex-col gap-4">
          {/* Filter Bar */}
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search leads by name, phone, email, college, campaign..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 h-9"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Campaign Filter */}
              <select
                value={filterCampaign}
                onChange={(e) => setFilterCampaign(e.target.value)}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="all">All Campaigns ({campaigns.length})</option>
                {campaigns.map((camp) => (
                  <option key={camp} value={camp}>
                    {camp}
                  </option>
                ))}
              </select>

              {/* College Filter */}
              <select
                value={filterCollege}
                onChange={(e) => setFilterCollege(e.target.value)}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="all">All Colleges ({colleges.length})</option>
                {colleges.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              {/* Course Filter */}
              <select
                value={filterCourse}
                onChange={(e) => setFilterCourse(e.target.value)}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="all">All Courses ({courses.length})</option>
                {courses.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              {/* Status Filter */}
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="all">All Statuses</option>
                <option value="new">New Lead</option>
                <option value="contacted">Contacted</option>
                <option value="interested">Interested</option>
                <option value="in_progress">In Counseling</option>
                <option value="enrolled">Enrolled</option>
                <option value="lost">Lost</option>
              </select>

              {/* Agent Filter (only in All Leads) */}
              {activeTab === "all" && (
                <select
                  value={filterAgent}
                  onChange={(e) => setFilterAgent(e.target.value)}
                  className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  <option value="all">All Counselors ({agents.length})</option>
                  {agents.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.fullName}
                    </option>
                  ))}
                </select>
              )}

              {/* Kanban / Table View Toggle */}
              <div className="inline-flex h-9 items-center rounded-md border border-input bg-background p-0.5">
                <button
                  type="button"
                  onClick={() => handleViewModeChange("kanban")}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors",
                    viewMode === "kanban"
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Kanban className="h-3.5 w-3.5" />
                  Kanban
                </button>
                <button
                  type="button"
                  onClick={() => handleViewModeChange("table")}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors",
                    viewMode === "table"
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <List className="h-3.5 w-3.5" />
                  Table
                </button>
              </div>
            </div>
          </div>

          {/* Leads Kanban or Table */}
          {loading ? (
            <Card className="border-border">
              <CardContent className="p-0">
                <div className="py-16 flex flex-col items-center justify-center text-muted-foreground gap-2">
                  <RefreshCw className="h-6 w-6 animate-spin text-primary" />
                  <p className="text-sm">Loading leads...</p>
                </div>
              </CardContent>
            </Card>
          ) : leads.length === 0 ? (
            <Card className="border-border">
              <CardContent className="p-0">
                <div className="py-16 flex flex-col items-center justify-center text-center p-6 gap-3">
                  <div className="h-12 w-12 rounded-full bg-primary/10 flex items-center justify-center text-primary">
                    <UserCheck className="h-6 w-6" />
                  </div>
                  <h3 className="font-semibold text-base">No leads found in this view</h3>
                  <p className="text-xs text-muted-foreground max-w-md">
                    {activeTab === "my"
                      ? "You have no leads assigned to you currently. Contact your admin or switch to 'All Leads'."
                      : "When users submit your Facebook or Instagram Lead Ads, their details will automatically show up here."}
                  </p>
                  <Button
                    onClick={handleSimulateLead}
                    variant="outline"
                    size="sm"
                    className="gap-1.5 mt-2 border-purple-500/30 text-purple-600 dark:text-purple-400"
                  >
                    <Sparkles className="h-4 w-4 text-purple-500" />
                    Simulate Test Lead
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : viewMode === "kanban" ? (
            <LeadsKanbanBoard
              leads={leads}
              agents={agents}
              isAdminOrOwner={isAdminOrOwner}
              openingChatId={openingChatId}
              onStatusChange={handleStatusChange}
              onAssignAgent={handleAssignAgent}
              onOpenChat={handleOpenLeadChat}
              onOpenNotes={handleOpenNotes}
              onOpenDetails={(lead) => {
                setSelectedLead(lead);
                setIsDetailsOpen(true);
              }}
            />
          ) : (
          <Card className="border-border">
            <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Student / Lead</TableHead>
                        <TableHead>Campaign</TableHead>
                        <TableHead>College & Course</TableHead>
                        <TableHead>Meta Form</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Assigned Counselor</TableHead>
                        <TableHead>Received</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {leads.map((lead) => {
                        const statusObj = STATUS_CONFIG[lead.lead_status] || STATUS_CONFIG.new;

                        return (
                          <TableRow key={lead.id} className="hover:bg-muted/50">
                            {/* Contact info */}
                            <TableCell>
                              <div className="flex flex-col gap-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-sm text-foreground">
                                    {lead.status === "token_required" ? "Meta Lead (Pending Token)" : lead.full_name}
                                  </span>
                                  {lead.status === "token_required" && (
                                    <Badge variant="outline" className="text-[10px] px-1 py-0 border-amber-500/50 text-amber-500 bg-amber-500/10">
                                      Token Expired
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                  {lead.phone === "Pending Token" ? (
                                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                                      Needs Valid Token to reveal phone
                                    </span>
                                  ) : (
                                    <>
                                      <span className="flex items-center gap-1">
                                        <Phone className="h-3 w-3 text-muted-foreground" />
                                        {lead.phone}
                                      </span>
                                      {lead.whatsapp_sent ? (
                                        <Badge
                                          variant="outline"
                                          className="text-[10px] px-1 py-0 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 gap-0.5 inline-flex items-center"
                                          title="WhatsApp welcome template delivered from Cloud API (+91 89718 71113)"
                                        >
                                          <CheckCircle2 className="h-2.5 w-2.5 text-emerald-500" />
                                          WA Sent
                                        </Badge>
                                      ) : (
                                        <Badge
                                          variant="outline"
                                          className="text-[10px] px-1 py-0 border-muted text-muted-foreground bg-muted/20 gap-0.5 inline-flex items-center"
                                          title="WhatsApp welcome message not sent yet"
                                        >
                                          WA Pending
                                        </Badge>
                                      )}
                                    </>
                                  )}
                                  {lead.email && (
                                    <span
                                      className="flex items-center gap-1 truncate max-w-[170px]"
                                      title={
                                        Boolean((lead.raw_data as any)?.email_delivery?.sent)
                                          ? `Admissions email delivered to ${lead.email}`
                                          : lead.email
                                      }
                                    >
                                      <Mail className="h-3 w-3 text-muted-foreground shrink-0" />
                                      <span className="truncate">{lead.email}</span>
                                      {Boolean((lead.raw_data as any)?.email_delivery?.sent) && (
                                        <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
                                      )}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </TableCell>

                            {/* Campaign */}
                            <TableCell>
                              <div className="flex flex-col gap-0.5 max-w-[200px]">
                                {lead.campaign_name ? (
                                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground truncate">
                                    <Megaphone className="h-3.5 w-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
                                    <span className="truncate" title={lead.campaign_name}>
                                      {lead.campaign_name}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground italic">
                                    <Megaphone className="h-3.5 w-3.5 opacity-40 shrink-0" />
                                    <span>Direct / Organic</span>
                                  </div>
                                )}
                                {lead.ad_name ? (
                                  <span className="text-[11px] text-muted-foreground truncate pl-5" title={lead.ad_name}>
                                    Ad: {lead.ad_name}
                                  </span>
                                ) : (
                                  <Badge variant="outline" className="w-fit text-[10px] px-1 py-0 text-muted-foreground ml-5">
                                    Paid Campaign
                                  </Badge>
                                )}
                              </div>
                            </TableCell>

                            {/* College & Course */}
                            <TableCell>
                              <div className="flex flex-col gap-1 max-w-[200px]">
                                {lead.college ? (
                                  <div className="flex items-center gap-1 text-xs font-medium text-foreground truncate">
                                    <School className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                                    <span className="truncate">{lead.college}</span>
                                  </div>
                                ) : (
                                  <span className="text-xs text-muted-foreground italic">College not specified</span>
                                )}

                                {lead.course ? (
                                  <div className="flex items-center gap-1 text-xs text-muted-foreground truncate">
                                    <GraduationCap className="h-3.5 w-3.5 text-purple-500 shrink-0" />
                                    <span className="truncate">{lead.course}</span>
                                  </div>
                                ) : (
                                  lead.city && (
                                    <div className="flex items-center gap-1 text-xs text-muted-foreground truncate">
                                      <MapPin className="h-3 w-3 shrink-0" />
                                      <span>{lead.city}</span>
                                    </div>
                                  )
                                )}
                              </div>
                            </TableCell>

                            {/* Form Name */}
                            <TableCell>
                              <div className="flex flex-col gap-0.5">
                                <span className="text-xs font-medium truncate max-w-[150px]">
                                  {lead.form_name || "Meta Instant Form"}
                                </span>
                                <Badge variant="outline" className="w-fit text-[10px] px-1 py-0 text-muted-foreground">
                                  Meta Lead Ad
                                </Badge>
                              </div>
                            </TableCell>

                            {/* Status Selector Dropdown */}
                            <TableCell>
                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  className={cn(
                                    "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-all hover:scale-105 hover:shadow-xs cursor-pointer",
                                    statusObj.bg,
                                    statusObj.text,
                                    statusObj.border
                                  )}
                                  title="Click to change lead status"
                                >
                                  <span className="h-2 w-2 rounded-full bg-current shrink-0" />
                                  <span>{statusObj.label}</span>
                                  <ChevronDown className="h-3 w-3 opacity-60 ml-0.5 shrink-0" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="start" className="w-48">
                                  <DropdownMenuLabel className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                                    Change Lead Status
                                  </DropdownMenuLabel>
                                  <DropdownMenuSeparator />
                                  {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
                                    <DropdownMenuItem
                                      key={key}
                                      onClick={() => handleStatusChange(lead.id, key)}
                                      className={cn(
                                        "text-xs flex items-center justify-between cursor-pointer py-1.5",
                                        lead.lead_status === key && "font-semibold bg-accent"
                                      )}
                                    >
                                      <span className="flex items-center gap-2">
                                        <span className={cn("h-2 w-2 rounded-full", cfg.text.replace("text-", "bg-"))} />
                                        {cfg.label}
                                      </span>
                                      {lead.lead_status === key && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                                    </DropdownMenuItem>
                                  ))}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>

                            {/* Counselor Dropdown / Static Badge */}
                            <TableCell>
                              {isAdminOrOwner ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger className="flex items-center gap-1.5 text-xs text-left hover:bg-muted/80 px-2 py-1 rounded-md border border-input transition-colors cursor-pointer">
                                    <Avatar className="h-5 w-5">
                                      <AvatarFallback className="text-[9px] bg-primary/10 text-primary">
                                        {lead.assigned_agent?.fullName?.slice(0, 2).toUpperCase() || "UN"}
                                      </AvatarFallback>
                                    </Avatar>
                                    <span className="truncate max-w-[100px]">
                                      {lead.assigned_agent?.fullName || "Unassigned"}
                                    </span>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="start" className="w-52">
                                    <DropdownMenuLabel className="text-xs">Assign Counselor</DropdownMenuLabel>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                      onClick={() => handleAssignAgent(lead.id, null)}
                                      className="text-xs text-muted-foreground"
                                    >
                                      Unassigned
                                    </DropdownMenuItem>
                                    {agents.map((a) => (
                                      <DropdownMenuItem
                                        key={a.userId}
                                        onClick={() => handleAssignAgent(lead.id, a.userId)}
                                        className="text-xs flex items-center justify-between"
                                      >
                                        <span>{a.fullName}</span>
                                        {lead.assigned_to === a.userId && (
                                          <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                                        )}
                                      </DropdownMenuItem>
                                    ))}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : (
                                <div className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border border-input/60 bg-muted/40">
                                  <Avatar className="h-5 w-5">
                                    <AvatarFallback className="text-[9px] bg-primary/10 text-primary">
                                      {lead.assigned_agent?.fullName?.slice(0, 2).toUpperCase() || "AG"}
                                    </AvatarFallback>
                                  </Avatar>
                                  <span className="truncate max-w-[100px] font-medium text-foreground">
                                    {lead.assigned_agent?.fullName || "Assigned"}
                                  </span>
                                </div>
                              )}
                            </TableCell>

                            {/* Date */}
                            <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                              {new Date(lead.created_at).toLocaleDateString("en-IN", {
                                month: "short",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </TableCell>

                            {/* Actions */}
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                {/* Retry fetch if token was missing or expired */}
                                {lead.status === "token_required" && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleRetryFetch(lead.id)}
                                    disabled={retryingId === lead.id}
                                    className="h-8 gap-1 text-xs px-2.5 border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 cursor-pointer"
                                  >
                                    <RefreshCw className={cn("h-3.5 w-3.5", retryingId === lead.id && "animate-spin")} />
                                    Retry Fetch
                                  </Button>
                                )}

                                {/* Open WhatsApp Conversation */}
                                {lead.phone !== "Pending Token" ? (
                                  <Button
                                    size="sm"
                                    variant={lead.conversation_id ? "default" : "outline"}
                                    onClick={() => handleOpenLeadChat(lead)}
                                    disabled={openingChatId === lead.id}
                                    className={cn(
                                      "h-8 gap-1 text-xs px-2.5 cursor-pointer",
                                      lead.conversation_id &&
                                        "bg-emerald-600 hover:bg-emerald-700 text-white"
                                    )}
                                    title={
                                      lead.conversation_id
                                        ? `Open WhatsApp chat (${lead.phone})`
                                        : `Start WhatsApp chat with ${lead.phone}`
                                    }
                                  >
                                    <MessageSquare
                                      className={cn(
                                        "h-3.5 w-3.5",
                                        openingChatId === lead.id && "animate-spin"
                                      )}
                                    />
                                    {openingChatId === lead.id ? "Opening..." : "Chat"}
                                  </Button>
                                ) : (
                                  <Link href={`/inbox`}>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-8 gap-1 text-xs px-2.5"
                                    >
                                      <MessageSquare className="h-3.5 w-3.5" />
                                      Inbox
                                    </Button>
                                  </Link>
                                )}

                                {/* Send WhatsApp Welcome Message */}
                                {lead.phone !== "Pending Token" && !lead.whatsapp_sent && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleSendWhatsApp(lead)}
                                    disabled={sendingWhatsAppId === lead.id}
                                    className="h-8 gap-1 text-xs px-2 cursor-pointer border-emerald-500/40 hover:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                    title={
                                      agentQrConnected || !isAdminOrOwner
                                        ? "Send WhatsApp welcome message from your scanned WhatsApp number"
                                        : "Send WhatsApp welcome message from Cloud API number (+91 89718 71113)"
                                    }
                                  >
                                    <MessageSquare className={cn("h-3.5 w-3.5 text-emerald-600", sendingWhatsAppId === lead.id && "animate-spin")} />
                                    <span className="hidden sm:inline">
                                      {sendingWhatsAppId === lead.id ? "Sending..." : "Send WA"}
                                    </span>
                                  </Button>
                                )}

                                {/* Notes Button */}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => handleOpenNotes(lead)}
                                  className="h-8 gap-1 text-xs px-2 cursor-pointer border-purple-500/20 hover:bg-purple-500/10 text-purple-700 dark:text-purple-300"
                                  title="View and add Counselor & AI Notes"
                                >
                                  <Bot className="h-3.5 w-3.5 text-purple-600" />
                                  <span className="hidden sm:inline">
                                    {lead.notes && parseLeadNotes(lead.notes).length > 0
                                      ? `${parseLeadNotes(lead.notes).length} Notes`
                                      : "Notes"}
                                  </span>
                                </Button>

                                {/* Send Email Button */}
                                {lead.email && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleOpenEmailModal(lead)}
                                    className="h-8 gap-1 text-xs px-2 cursor-pointer border-blue-500/20 hover:bg-blue-500/10 text-blue-700 dark:text-blue-300"
                                    title={`Send Admissions Welcome Email to ${lead.email}`}
                                  >
                                    <Mail className="h-3.5 w-3.5 text-blue-600" />
                                    <span className="hidden sm:inline">Email</span>
                                  </Button>
                                )}

                                {/* Remarks & Questions */}
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    render={
                                      <Button variant="ghost" size="icon" className="h-8 w-8 cursor-pointer">
                                        <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                                      </Button>
                                    }
                                  />
                                  <DropdownMenuContent align="end" className="w-48">
                                    <DropdownMenuItem
                                      onClick={() => {
                                        setSelectedLead(lead);
                                        setIsDetailsOpen(true);
                                      }}
                                      className="text-xs gap-2 cursor-pointer"
                                    >
                                      <FileText className="h-3.5 w-3.5 text-blue-500" />
                                      View Form Answers
                                    </DropdownMenuItem>

                                    <DropdownMenuItem
                                      onClick={() => handleOpenNotes(lead)}
                                      className="text-xs gap-2 cursor-pointer"
                                    >
                                      <Bot className="h-3.5 w-3.5 text-purple-600" />
                                      Counselor & AI Notes
                                    </DropdownMenuItem>

                                    {lead.phone !== "Pending Token" && (
                                      <DropdownMenuItem
                                        onClick={() => handleSendWhatsApp(lead)}
                                        className="text-xs gap-2 cursor-pointer text-emerald-600 dark:text-emerald-400 font-medium"
                                      >
                                        <MessageSquare className="h-3.5 w-3.5 text-emerald-600" />
                                        {lead.whatsapp_sent ? "Resend WA Welcome" : "Send WhatsApp Welcome"}
                                      </DropdownMenuItem>
                                    )}

                                    {lead.email && (
                                      <DropdownMenuItem
                                        onClick={() => handleOpenEmailModal(lead)}
                                        className="text-xs gap-2 cursor-pointer text-blue-600 dark:text-blue-400 font-medium"
                                      >
                                        <Mail className="h-3.5 w-3.5" />
                                        Send Admissions Email
                                      </DropdownMenuItem>
                                    )}

                                    {isAdminOrOwner && (
                                      <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          onClick={() => setLeadToDelete(lead)}
                                          className="text-xs gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive cursor-pointer"
                                        >
                                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                                          Delete Lead
                                        </DropdownMenuItem>
                                      </>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>

                                {/* Direct Delete Button (Admins/Owners Only) */}
                                {isAdminOrOwner && (
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => setLeadToDelete(lead)}
                                    className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                                    title="Delete Lead"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
            </CardContent>
          </Card>
          )}
        </div>
      )}

      {/* Form Details Dialog */}
      <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              Meta Instant Form Answers
            </DialogTitle>
            <DialogDescription>
              Questions and answers submitted by {selectedLead?.full_name}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3 py-2 max-h-[60vh] overflow-y-auto">
            <div className="grid grid-cols-2 gap-2 p-3 rounded-lg bg-muted/40 text-xs">
              <div>
                <span className="text-muted-foreground">Full Name:</span>
                <p className="font-semibold text-foreground">{selectedLead?.full_name}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Phone:</span>
                <p className="font-semibold text-foreground">{selectedLead?.phone}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Campaign:</span>
                <p className="font-semibold text-foreground flex items-center gap-1">
                  <Megaphone className="h-3 w-3 text-purple-500" />
                  {selectedLead?.campaign_name || "—"}
                </p>
              </div>
              <div>
                <span className="text-muted-foreground">Ad Name:</span>
                <p className="font-semibold text-foreground">{selectedLead?.ad_name || "—"}</p>
              </div>
              <div>
                <span className="text-muted-foreground">College:</span>
                <p className="font-semibold text-foreground">{selectedLead?.college || "—"}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Course:</span>
                <p className="font-semibold text-foreground">{selectedLead?.course || "—"}</p>
              </div>
            </div>

            {/* Quick Status Dropdown & Notes Bar */}
            <div className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-card">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground font-medium">Status:</span>
                {selectedLead && (
                  <select
                    value={selectedLead.lead_status}
                    onChange={(e) => {
                      const newSt = e.target.value;
                      handleStatusChange(selectedLead.id, newSt);
                      setSelectedLead((prev) => (prev ? { ...prev, lead_status: newSt as any } : null));
                    }}
                    className="h-8 px-2.5 rounded-md border border-input bg-background text-xs font-semibold text-foreground focus:outline-none focus:ring-1 focus:ring-ring cursor-pointer"
                  >
                    {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
                      <option key={key} value={key}>
                        {cfg.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex items-center gap-2">
                {selectedLead?.phone && selectedLead.phone !== "Pending Token" && (
                  <>
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => {
                        if (selectedLead) handleOpenLeadChat(selectedLead);
                      }}
                      disabled={openingChatId === selectedLead?.id}
                      className="h-8 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                    >
                      <MessageSquare className={cn("h-3.5 w-3.5", openingChatId === selectedLead?.id && "animate-spin")} />
                      {openingChatId === selectedLead?.id ? "Opening..." : "Open Chat"}
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (selectedLead) handleSendWhatsApp(selectedLead);
                      }}
                      disabled={sendingWhatsAppId === selectedLead?.id}
                      className="h-8 text-xs gap-1.5 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer"
                      title={
                        agentQrConnected || !isAdminOrOwner
                          ? "Send WhatsApp welcome message from your scanned WhatsApp number"
                          : "Send WhatsApp welcome message from Cloud API number (+91 89718 71113)"
                      }
                    >
                      <MessageSquare className={cn("h-3.5 w-3.5 text-emerald-600", sendingWhatsAppId === selectedLead?.id && "animate-spin")} />
                      {selectedLead?.whatsapp_sent ? "Resend WA Welcome" : "Send WA Welcome"}
                    </Button>
                  </>
                )}

                {selectedLead?.email && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (selectedLead) {
                        handleOpenEmailModal(selectedLead);
                      }
                    }}
                    className="h-8 text-xs gap-1.5 border-blue-500/30 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer"
                  >
                    <Mail className="h-3.5 w-3.5 text-blue-600" />
                    Send Email
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (selectedLead) {
                      setIsDetailsOpen(false);
                      handleOpenNotes(selectedLead);
                    }
                  }}
                  className="h-8 text-xs gap-1.5 border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-500/10 cursor-pointer"
                >
                  <Bot className="h-3.5 w-3.5 text-purple-600" />
                  Counselor & AI Notes (
                  {selectedLead?.notes ? parseLeadNotes(selectedLead.notes).length : 0})
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                Raw Form Questions & Answers
              </h4>
              {selectedLead?.raw_data && Object.keys(selectedLead.raw_data).length > 0 ? (
                <div className="flex flex-col gap-2">
                  {Object.entries(selectedLead.raw_data).map(([key, val]) => (
                    <div key={key} className="p-2.5 rounded-md border border-border bg-card text-xs">
                      <span className="text-muted-foreground capitalize font-mono text-[11px]">
                        {key.replace(/_/g, " ")}:
                      </span>
                      <p className="font-medium text-foreground mt-0.5">{String(val)}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground italic">No extra questions found.</p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button onClick={() => setIsDetailsOpen(false)} size="sm">
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Multiple Counseling & AI Agent Notes Dialog */}
      <Dialog open={isNotesOpen} onOpenChange={setIsNotesOpen}>
        <DialogContent className="max-w-xl max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bot className="h-5 w-5 text-purple-600" />
              Lead Notes & AI Agent Knowledge
            </DialogTitle>
            <DialogDescription>
              Counseling history & AI knowledge for{" "}
              <strong className="text-foreground">{selectedLead?.full_name}</strong>{" "}
              ({selectedLead?.phone}).
            </DialogDescription>
          </DialogHeader>

          {/* AI Knowledge Grounding Banner */}
          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-purple-500/10 border border-purple-500/20 text-xs text-purple-900 dark:text-purple-200">
            <Sparkles className="h-4 w-4 text-purple-600 shrink-0 mt-0.5" />
            <p className="leading-relaxed text-[11px]">
              <strong>AI Agent Grounding:</strong> Your Gemini AI Agent directly reads all notes recorded here. It uses this knowledge during WhatsApp follow-ups and automated email dispatches to give personalized, accurate answers without asking repetitive questions.
            </p>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs font-semibold text-foreground">
              Timeline Notes ({currentNotesList.length})
            </span>
            {selectedLead?.email && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (selectedLead) {
                    setIsNotesOpen(false);
                    handleOpenEmailModal(selectedLead, "follow_up");
                  }
                }}
                className="h-7 text-[11px] gap-1.5 border-blue-500/30 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer"
              >
                <Mail className="h-3.5 w-3.5 text-blue-600" />
                ✨ Send AI Follow-Up Mail (from Notes)
              </Button>
            )}
          </div>

          {/* Notes History Feed */}
          <div className="flex-1 min-h-[180px] max-h-[280px] overflow-y-auto p-3 rounded-lg border border-border bg-muted/20 flex flex-col gap-2.5">
            {currentNotesList.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground text-xs">
                <FileText className="h-8 w-8 opacity-30 mb-2" />
                <p className="font-medium text-foreground">No notes recorded yet</p>
                <p className="text-[11px] mt-0.5">Add counselor call notes or an AI knowledge directive below.</p>
              </div>
            ) : (
              currentNotesList.map((note) => {
                const isAi = note.author_type === "ai_agent";
                return (
                  <div
                    key={note.id}
                    className={cn(
                      "p-3 rounded-lg border text-xs flex flex-col gap-1.5 shadow-2xs transition-colors",
                      isAi
                        ? "bg-purple-500/5 border-purple-500/25 dark:bg-purple-950/20"
                        : "bg-card border-border"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {isAi ? (
                          <Badge className="bg-purple-600 text-white text-[10px] px-1.5 py-0 gap-1 flex items-center">
                            <Bot className="h-3 w-3" />
                            AI Agent Note
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-[10px] px-1.5 py-0 gap-1 flex items-center border-blue-500/40 text-blue-600 dark:text-blue-400 bg-blue-500/5"
                          >
                            <User className="h-3 w-3" />
                            Counselor ({note.author_name})
                          </Badge>
                        )}
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {note.created_at
                          ? new Date(note.created_at).toLocaleString("en-IN", {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : ""}
                      </span>
                    </div>
                    <p className="text-foreground text-xs leading-relaxed whitespace-pre-wrap pl-0.5">
                      {note.text}
                    </p>
                  </div>
                );
              })
            )}
          </div>

          {/* Add Note Section */}
          <div className="flex flex-col gap-2 pt-2 border-t border-border">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Plus className="h-3.5 w-3.5 text-primary" />
                Add New Note
              </label>

              <div className="flex items-center gap-1.5">
                {/* AI Suggest Note Button */}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleAiSuggestNote}
                  className="h-7 text-[11px] gap-1 text-purple-600 dark:text-purple-400 hover:bg-purple-500/10 cursor-pointer"
                  title="Auto-draft an admissions recommendation note based on lead preferences"
                >
                  <Sparkles className="h-3 w-3 text-purple-600" />
                  AI Suggest Note
                </Button>

                {/* Author Type Selector */}
                <div className="flex items-center rounded-md border border-input p-0.5 bg-muted/40 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setNoteAuthorType("counselor")}
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer",
                      noteAuthorType === "counselor"
                        ? "bg-background text-foreground shadow-2xs font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Counselor
                  </button>
                  <button
                    type="button"
                    onClick={() => setNoteAuthorType("ai_agent")}
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer flex items-center gap-1",
                      noteAuthorType === "ai_agent"
                        ? "bg-purple-600 text-white font-semibold shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Bot className="h-3 w-3" />
                    AI Agent
                  </button>
                </div>
              </div>
            </div>

            <Textarea
              placeholder={
                noteAuthorType === "ai_agent"
                  ? "Directive for AI Agent: e.g. Student scored 82% in Class 12, prefers NIT Warangal CSE, budget 10L NPR. Guide on scholarship eligibility..."
                  : "Counselor remark: e.g. Called student, confirmed interest in Engineering. Follow up tomorrow regarding fee structure..."
              }
              value={newNoteInput}
              onChange={(e) => setNewNoteInput(e.target.value)}
              rows={3}
              className="text-xs resize-none"
            />

            {selectedLead?.email && (
              <div className="flex items-center gap-2 pt-0.5">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendFollowUpEmailOnNote}
                    onChange={(e) => setSendFollowUpEmailOnNote(e.target.checked)}
                    className="rounded border-input text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer"
                  />
                  <span className="flex items-center gap-1 font-medium text-foreground text-[11px]">
                    <Mail className="h-3 w-3 text-blue-600" />
                    Auto-send follow-up email to student based on this note
                  </span>
                  <span className="text-[10px] text-muted-foreground font-mono">({selectedLead.email})</span>
                </label>
              </div>
            )}
          </div>

          <DialogFooter className="flex items-center justify-between sm:justify-between pt-2">
            <span className="text-[11px] text-muted-foreground">
              {currentNotesList.length} note(s) recorded
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setIsNotesOpen(false)}>
                Close
              </Button>
              <Button
                size="sm"
                onClick={handleAddNote}
                disabled={addingNote || !newNoteInput.trim()}
                className={cn(
                  noteAuthorType === "ai_agent"
                    ? "bg-purple-600 hover:bg-purple-700 text-white"
                    : "bg-primary text-primary-foreground"
                )}
              >
                {addingNote
                  ? "Adding..."
                  : noteAuthorType === "ai_agent"
                  ? "Add AI Agent Note"
                  : "Add Counselor Note"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Auto-Assign Rule Dialog */}
      <Dialog open={isNewRuleOpen} onOpenChange={setIsNewRuleOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plus className="h-5 w-5 text-primary" />
              New Auto-Assignment Rule
            </DialogTitle>
            <DialogDescription>
              Route leads matching this condition automatically to a designated counselor.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3 py-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium">Rule Name</label>
              <Input
                placeholder="e.g. Amity College Leads to Rahul"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium">When Field</label>
                <select
                  value={criteriaType}
                  onChange={(e) => setCriteriaType(e.target.value as any)}
                  className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  <option value="campaign_name">Campaign / Form (Meta Ads)</option>
                  <option value="form_name">Form Name</option>
                  <option value="course">Course / Degree</option>
                  <option value="college">College / University</option>
                  <option value="any">Any Field (Universal Match)</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium">Operator</label>
                <select
                  value={operator}
                  onChange={(e) => setOperator(e.target.value as any)}
                  className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  <option value="contains">Contains (Recommended)</option>
                  <option value="equals">Equals (Exact)</option>
                  <option value="starts_with">Starts With</option>
                  <option value="ends_with">Ends With</option>
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium">
                  {criteriaType === "campaign_name" ? "Campaign Name / Keyword" : "Match Text (Keywords)"}
                </label>
                {criteriaType === "campaign_name" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => fetchDetectedCampaigns(true)}
                    disabled={detectingCampaigns}
                    className="h-6 text-[11px] gap-1 px-1.5 text-purple-600 dark:text-purple-400 hover:bg-purple-500/10 cursor-pointer"
                  >
                    <RefreshCw className={cn("h-3 w-3", detectingCampaigns && "animate-spin")} />
                    Detect from Meta & Ads
                  </Button>
                )}
              </div>

              {criteriaType === "campaign_name" && detectedCampaigns.length > 0 && (
                <div className="flex flex-col gap-1 my-1 p-2 rounded-md bg-purple-500/5 border border-purple-500/20">
                  <span className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 uppercase tracking-wider flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-purple-600" />
                    Auto-Detected Campaigns from Meta Ads:
                  </span>
                  <div className="flex flex-wrap gap-1 mt-0.5">
                    {detectedCampaigns.map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() => {
                          setMatchValue(c.name);
                          if (!ruleName || ruleName.includes("Auto-Assign") || ruleName.includes("Campaign")) {
                            setRuleName(`${c.name} Auto-Assign`);
                          }
                          setOperator("contains");
                        }}
                        className={cn(
                          "px-2 py-1 rounded text-[11px] font-medium border transition-colors flex items-center gap-1 cursor-pointer",
                          matchValue === c.name
                            ? "bg-purple-600 text-white border-purple-600 shadow-2xs"
                            : "bg-background text-foreground border-border hover:border-purple-400"
                        )}
                        title={`${c.name} (${c.leadsCount} leads recorded)`}
                      >
                        <Megaphone className="h-2.5 w-2.5" />
                        <span className="truncate max-w-[140px]">{c.name}</span>
                        {c.leadsCount > 0 && (
                          <span
                            className={cn(
                              "text-[9px] px-1 rounded-full",
                              matchValue === c.name ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
                            )}
                          >
                            {c.leadsCount}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <Input
                placeholder={
                  criteriaType === "campaign_name"
                    ? "e.g. GEMS_NIT, Nursing, MBA (or comma-separated: MBA, BBA)"
                    : "e.g. Amity, MBA, B.Tech, Nursing, or comma-separated"
                }
                value={matchValue}
                onChange={(e) => setMatchValue(e.target.value)}
                list={criteriaType === "campaign_name" ? "detected-campaigns-list" : undefined}
                className="h-9 text-xs"
              />
              {criteriaType === "campaign_name" && (
                <datalist id="detected-campaigns-list">
                  {detectedCampaigns.map((c) => (
                    <option key={c.name} value={c.name} />
                  ))}
                </datalist>
              )}
              <span className="text-[11px] text-muted-foreground">
                Matches case-insensitively with smart fuzzy matching. Supports multiple comma-separated keywords (e.g. &quot;MBA, BBA&quot;).
              </span>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium">Assign To Counselor</label>
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="">Select a team member...</option>
                {agents.map((a) => (
                  <option key={a.userId} value={a.userId}>
                    {a.fullName} ({a.role})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium">Follow-up WhatsApp Template</label>
              <select
                value={ruleFollowupTemplate}
                onChange={(e) => setRuleFollowupTemplate(e.target.value)}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="education_admissions_welcome">
                  education_admissions_welcome (Admissions Desk Welcome)
                </option>
                <option value="education_scholarship_inquiry">
                  education_scholarship_inquiry (Scholarship Desk Inquiry)
                </option>
              </select>
              <span className="text-[11px] text-muted-foreground">
                Sent to the student immediately when their lead is received.
              </span>
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-card">
              <div>
                <span className="text-xs font-medium text-foreground block">Inbound AI Auto-Chat</span>
                <span className="text-[11px] text-muted-foreground">
                  AI automatically answers student questions when they reply on WhatsApp.
                </span>
              </div>
              <Switch checked={ruleAiChatEnabled} onCheckedChange={setRuleAiChatEnabled} />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium">Campaign AI Guidance (Optional)</label>
              <Textarea
                placeholder="Guidance for Gemini AI: e.g. Mention MBA specializations, merit scholarships up to 30%, guide them to counselor..."
                value={ruleAiCampaignPrompt}
                onChange={(e) => setRuleAiCampaignPrompt(e.target.value)}
                rows={3}
                className="text-xs"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium">Priority Order</label>
              <Input
                type="number"
                min={1}
                max={99}
                value={rulePriority}
                onChange={(e) => setRulePriority(Number(e.target.value) || 1)}
                className="h-9 text-xs"
              />
              <span className="text-[11px] text-muted-foreground">
                Lower numbers are evaluated first (e.g. Priority 1 runs before Priority 2).
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setIsNewRuleOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleCreateRule} disabled={savingRule}>
              {savingRule ? "Creating..." : "Save Rule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Lead Confirmation Dialog */}
      <Dialog open={Boolean(leadToDelete)} onOpenChange={(open) => !open && setLeadToDelete(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-5 w-5" />
              Delete Lead
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to delete the lead for{" "}
              <span className="font-semibold text-foreground">
                {leadToDelete?.full_name}
              </span>
              {leadToDelete?.phone && leadToDelete.phone !== "Pending Token" ? ` (${leadToDelete.phone})` : ""}? This action cannot be undone and will remove the lead record from your pipeline.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2 sm:gap-0 mt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLeadToDelete(null)}
              disabled={deletingLead}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => leadToDelete && handleDeleteLead(leadToDelete.id)}
              disabled={deletingLead}
              className="gap-1.5"
            >
              {deletingLead ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  Deleting...
                </>
              ) : (
                <>
                  <Trash2 className="h-4 w-4" />
                  Delete Lead
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Send Admissions Email Dialog */}
      <Dialog open={Boolean(emailModalLead)} onOpenChange={(open) => !open && setEmailModalLead(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Mail className="h-5 w-5 text-blue-600" />
              {emailModalType === "follow_up"
                ? "Send AI Follow-Up Email (from Notes)"
                : "Send Admissions Welcome Email"}
            </DialogTitle>
            <DialogDescription>
              Deliver a personalized admissions email to{" "}
              <strong className="text-foreground">{emailModalLead?.full_name}</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3 py-2 text-xs">
            {/* Mode Switcher */}
            <div className="flex rounded-lg border border-input p-1 bg-muted/40 text-xs">
              <button
                type="button"
                onClick={() => {
                  if (emailModalLead) handleOpenEmailModal(emailModalLead, "follow_up");
                }}
                className={cn(
                  "flex-1 py-1.5 px-3 rounded-md font-medium text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer",
                  emailModalType === "follow_up"
                    ? "bg-background text-foreground shadow-2xs font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Sparkles className="h-3.5 w-3.5 text-purple-600" />
                AI Follow-Up Mail (from Notes)
              </button>
              <button
                type="button"
                onClick={() => {
                  if (emailModalLead) handleOpenEmailModal(emailModalLead, "welcome");
                }}
                className={cn(
                  "flex-1 py-1.5 px-3 rounded-md font-medium text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer",
                  emailModalType === "welcome"
                    ? "bg-background text-foreground shadow-2xs font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Mail className="h-3.5 w-3.5 text-blue-600" />
                Standard Welcome Email
              </button>
            </div>

            <div className="p-3 rounded-lg bg-blue-500/5 border border-blue-500/20 text-blue-900 dark:text-blue-200">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-300">
                  <CheckCircle2 className="h-4 w-4" />
                  Recipient: <span className="font-mono text-foreground">{emailModalLead?.email || "No email"}</span>
                </div>
                {emailModalType === "follow_up" && (
                  <Badge className="bg-purple-600 text-white text-[10px] gap-1 px-1.5 py-0">
                    <Sparkles className="h-3 w-3" />
                    Notes Grounded
                  </Badge>
                )}
              </div>
              <div className="mt-2 text-[11px] text-muted-foreground leading-relaxed">
                {emailModalType === "follow_up" ? (
                  <span>
                    Directly addresses counseling discussions (
                    {emailModalLead?.notes ? parseLeadNotes(emailModalLead.notes).length : 0} notes
                    recorded), answering inquiries on fee structure, scholarships, qualifying criteria, and next steps.
                  </span>
                ) : (
                  <span>
                    Includes program details ({emailModalLead?.course || "Program"}), college info (
                    {emailModalLead?.college || "Institution"}), and a direct WhatsApp chat button to the assigned counselor.
                  </span>
                )}
              </div>
            </div>

            {/* Template Selector */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="font-medium text-foreground flex items-center gap-1.5">
                  <LayoutTemplate className="h-3.5 w-3.5 text-primary" />
                  Email Template
                </label>
                <Link
                  href="/settings?tab=email&view=templates"
                  target="_blank"
                  className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1 font-medium"
                >
                  Manage Templates <ExternalLink className="h-2.5 w-2.5" />
                </Link>
              </div>

              <select
                value={selectedTemplateId}
                onChange={(e) => handleSelectTemplate(e.target.value)}
                disabled={loadingEmailTemplates}
                className="h-9 px-3 rounded-md border border-input bg-background text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring cursor-pointer"
              >
                {emailTemplates.length === 0 ? (
                  <option value="">Default Admissions Welcome Template</option>
                ) : (
                  emailTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.category.toUpperCase()})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-foreground">Email Subject Line</label>
              <Input
                value={emailModalSubject}
                onChange={(e) => setEmailModalSubject(e.target.value)}
                placeholder={
                  emailModalType === "follow_up"
                    ? "Follow-up regarding your course inquiry — GEMS Admissions"
                    : "Welcome to {{college}} — {{course}} Admissions"
                }
                className="h-9 text-xs"
              />
            </div>

            {loadingEmailPreview && (
              <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground bg-muted/20 rounded-lg">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-purple-600" />
                Generating personalized follow-up from counseling notes...
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-0 mt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEmailModalLead(null)}
              disabled={sendingEmail}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleSendLeadEmail}
              disabled={sendingEmail}
              className={cn(
                "gap-1.5 text-white cursor-pointer",
                emailModalType === "follow_up"
                  ? "bg-purple-600 hover:bg-purple-700"
                  : "bg-blue-600 hover:bg-blue-700"
              )}
            >
              {sendingEmail ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Sending Email...
                </>
              ) : emailModalType === "follow_up" ? (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Dispatch AI Follow-Up Email
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Send Welcome Email
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AgentQrConnectDialog
        open={qrDialogOpen}
        onOpenChange={setQrDialogOpen}
        onSessionChange={setAgentSession}
      />
    </div>
  );
}
