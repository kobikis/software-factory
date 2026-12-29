import type { InboxItem, InboxItemKind } from "@software-factory/foreman";
import { isDeliveredItem } from "@software-factory/foreman/client";
import {
  AlertTriangle,
  Brain,
  CirclePause,
  CircleHelp,
  FileText,
  FolderPlus,
  GitBranch,
  GitMerge,
  KeyRound,
  ListPlus,
  PackageOpen,
  Plug,
  RotateCcw,
  Scale,
  ShieldAlert,
  UserX,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { INBOX_KIND_TONES, type Tone } from "@/lib/tones";

/**
 * How each kind of item looks in the Inbox: an icon, and its colour from
 * INBOX_KIND_TONES (a Delivered branch is blue). The kind's name, from
 * INBOX_KIND_LABELS, is always shown beside them, so colour is never the only cue.
 */
const KIND_ICONS: Readonly<Record<InboxItemKind, LucideIcon>> = {
  SpecGate: FileText,
  Question: CircleHelp,
  SeamCheck: CircleHelp,
  Onboarding: PackageOpen,
  BrainChange: Brain,
  OrderCap: Wallet,
  MonthlyCeiling: Wallet,
  FailedTicket: AlertTriangle,
  VerifyingEscalation: RotateCcw,
  VerifierFailed: ShieldAlert,
  SpecConflict: Scale,
  RunFailed: AlertTriangle,
  CredentialRequest: KeyRound,
  McpAsk: Plug,
  IssueRequest: ListPlus,
  PlanLimit: CirclePause,
  ClaudeAccount: KeyRound,
  MergeGate: GitMerge,
  CreateRepo: FolderPlus,
  DeliveryRefused: AlertTriangle,
  PostMergeChecks: AlertTriangle,
  ReadinessFailed: AlertTriangle,
  SandboxGatewayDown: AlertTriangle,
  SandboxBuildFailed: AlertTriangle,
  SandboxDockerfileOldForm: AlertTriangle,
  UnknownSender: UserX,
};

export function kindStyle(item: InboxItem): { readonly icon: LucideIcon; readonly tone: Tone } {
  return isDeliveredItem(item) ? { icon: GitBranch, tone: "working" } : { icon: KIND_ICONS[item.kind], tone: INBOX_KIND_TONES[item.kind] };
}
