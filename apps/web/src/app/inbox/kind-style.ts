import type { InboxItem, InboxItemKind } from "@software-factory/foreman";
import { isDeliveredItem } from "@software-factory/foreman/client";
import {
  AlertTriangle,
  Bot,
  Brain,
  CirclePause,
  CircleHelp,
  FileText,
  FolderPlus,
  GitBranch,
  GitMerge,
  KeyRound,
  Lightbulb,
  PackageOpen,
  RotateCcw,
  ShieldAlert,
  Wallet,
  type LucideIcon,
} from "lucide-react";

/** The design system's state colours (theme.css), each with its text and tinted background. */
export type Tone = "needsYou" | "grilling" | "working" | "failed";

export const TONE_CLASSES: Readonly<Record<Tone, { readonly text: string; readonly tint: string }>> = {
  needsYou: { text: "text-needs-you", tint: "bg-needs-you/12" },
  grilling: { text: "text-grilling", tint: "bg-grilling/12" },
  working: { text: "text-working", tint: "bg-working/12" },
  failed: { text: "text-failed", tint: "bg-failed/12" },
};

/**
 * How each kind of item looks in the Inbox: an icon and a colour (the
 * mockup's: Gates amber, an agent's question purple, a Delivered branch blue,
 * what went wrong red). The kind's name, from INBOX_KIND_LABELS, is always
 * shown beside them, so colour is never the only cue.
 */
const KIND_STYLES: Readonly<Record<InboxItemKind, { readonly icon: LucideIcon; readonly tone: Tone }>> = {
  SpecGate: { icon: FileText, tone: "needsYou" },
  Question: { icon: CircleHelp, tone: "grilling" },
  SeamCheck: { icon: CircleHelp, tone: "grilling" },
  Onboarding: { icon: PackageOpen, tone: "needsYou" },
  BrainChange: { icon: Brain, tone: "needsYou" },
  OrderCap: { icon: Wallet, tone: "needsYou" },
  MonthlyCeiling: { icon: Wallet, tone: "needsYou" },
  FailedTicket: { icon: AlertTriangle, tone: "failed" },
  VerifyingEscalation: { icon: RotateCcw, tone: "failed" },
  VerifierFailed: { icon: ShieldAlert, tone: "failed" },
  CredentialRequest: { icon: KeyRound, tone: "needsYou" },
  PlanLimit: { icon: CirclePause, tone: "needsYou" },
  MergeGate: { icon: GitMerge, tone: "needsYou" },
  AssistantAction: { icon: Bot, tone: "needsYou" },
  OrderSuggestion: { icon: Lightbulb, tone: "needsYou" },
  CreateRepo: { icon: FolderPlus, tone: "needsYou" },
  DeliveryRefused: { icon: AlertTriangle, tone: "failed" },
};

export function kindStyle(item: InboxItem): { readonly icon: LucideIcon; readonly tone: Tone } {
  return isDeliveredItem(item) ? { icon: GitBranch, tone: "working" } : KIND_STYLES[item.kind];
}
