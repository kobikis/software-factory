import type {
  CitedTestMark,
  ConnectionState,
  GlanceSummary,
  InboxItemKind,
  LensVerdict,
  OrderPhase,
  RunLogEntry,
  RunStatus,
  TicketProgress,
  TicketRisk,
  scenarioVerdict,
} from "@software-factory/foreman";

/**
 * The design system's state colours (theme.css) and which state takes which:
 * amber when something waits on the owner, purple for grilling and questions,
 * blue while working, green when done, red when it failed. Every page colours
 * states from here, and always says the state in words too, so colour is never
 * the only cue.
 */
export type Tone = "needsYou" | "grilling" | "working" | "done" | "failed" | "muted" | "plain";

export interface ToneClasses {
  /** Text in the colour. */
  readonly text: string;
  /** A tinted background behind text in the colour (badges, icons). */
  readonly tint: string;
  /** A solid fill: dots, bars, meters. */
  readonly fill: string;
  /** A border that stands out in the colour. */
  readonly border: string;
}

export const TONE_CLASSES: Readonly<Record<Tone, ToneClasses>> = {
  needsYou: { text: "text-needs-you", tint: "bg-needs-you/8", fill: "bg-needs-you", border: "border-needs-you/45" },
  grilling: { text: "text-grilling", tint: "bg-grilling/8", fill: "bg-grilling", border: "border-grilling/45" },
  working: { text: "text-working", tint: "bg-working/8", fill: "bg-working", border: "border-working/45" },
  done: { text: "text-done", tint: "bg-done/8", fill: "bg-done", border: "border-done/45" },
  failed: { text: "text-failed", tint: "bg-failed/8", fill: "bg-failed", border: "border-failed/45" },
  muted: { text: "text-muted-foreground", tint: "bg-muted", fill: "bg-muted-foreground", border: "border-border-subtle" },
  plain: { text: "text-foreground", tint: "bg-muted", fill: "bg-foreground", border: "border-border-subtle" },
};

/** Each Order phase: the gates and a pause wait on the owner, grilling talks with them, a merged Order is done. */
export const PHASE_TONES: Readonly<Record<OrderPhase, Tone>> = {
  Intake: "working",
  Onboarding: "working",
  Grilling: "grilling",
  SpecGate: "needsYou",
  Ticketing: "working",
  Building: "working",
  Paused: "needsYou",
  Verifying: "working",
  MergeGate: "needsYou",
  Retro: "done",
  Closed: "done",
  Abandoned: "muted",
};

export const TICKET_TONES: Readonly<Record<TicketProgress, Tone>> = {
  Blocked: "muted",
  Ready: "plain",
  Running: "working",
  InReview: "grilling",
  NeedsInfo: "needsYou",
  Retrying: "needsYou",
  Done: "done",
  Failed: "failed",
  Stopped: "muted",
};

/** A Ticket's risk, as the PM rated it: high risk stands out in amber. */
export const RISK_TONES: Readonly<Record<TicketRisk, Tone>> = {
  low: "muted",
  medium: "plain",
  high: "needsYou",
};

/** How a Ticket's Lens stands: as a Reviewer's Run would. */
export const LENS_VERDICT_TONES: Readonly<Record<LensVerdict["verdict"], Tone>> = {
  "Not run yet": "muted",
  Reviewing: "working",
  "Starting again": "needsYou",
  Passed: "done",
  "Changes requested": "needsYou",
  Failed: "failed",
  Stopped: "muted",
};

export const RUN_STATUS_TONES: Readonly<Record<RunStatus, Tone>> = {
  Running: "working",
  WaitingOnOwner: "needsYou",
  Finished: "done",
  Failed: "failed",
  Interrupted: "needsYou",
  SandboxFailed: "needsYou",
  Stopped: "muted",
};

export const LOG_TONES: Readonly<Record<RunLogEntry["tone"], Tone>> = {
  text: "plain",
  tool: "working",
  done: "done",
  failed: "failed",
  warning: "needsYou",
  muted: "muted",
};

/** Each connection's state: green when it works, amber when it needs the owner, blue when the env file holds it. */
export const CONNECTION_STATE_TONES: Readonly<Record<ConnectionState, Tone>> = {
  connected: "done",
  "not-connected": "muted",
  "needs-attention": "needsYou",
  "from-env": "working",
};

/** A count at a glance (Checks, Holdout Scenarios), or one Check: passed, failed, still running, or none. */
export const GLANCE_TONES: Readonly<Record<GlanceSummary["state"], Tone>> = {
  passed: "done",
  failed: "failed",
  pending: "working",
  none: "muted",
};

/** How a Holdout Scenario went: an outdated one is the owner's to decide on. */
export const SCENARIO_VERDICTS: Readonly<Record<ReturnType<typeof scenarioVerdict>, { readonly word: string; readonly tone: Tone }>> = {
  passed: { word: "Pass", tone: "done" },
  failed: { word: "Fail", tone: "failed" },
  outdated: { word: "Outdated", tone: "needsYou" },
  "contradicts the spec": { word: "Contradicts the spec", tone: "needsYou" },
  "set aside": { word: "Set aside", tone: "muted" },
};

/** How a criterion's cited tests did on the code from before its Ticket: failing there is what proves the change. */
export const CITED_MARK_TONES: Readonly<Record<CitedTestMark, Tone>> = {
  "failed before": "done",
  "passed before": "needsYou",
  "couldn't tell": "muted",
  "not a test": "muted",
};

/**
 * Each kind of Inbox item (the mockup's: Gates amber, an agent's question
 * purple, what went wrong red; a Delivered branch is blue, see kind-style).
 */
export const INBOX_KIND_TONES: Readonly<Record<InboxItemKind, Tone>> = {
  SpecGate: "needsYou",
  Question: "grilling",
  SeamCheck: "grilling",
  Onboarding: "needsYou",
  BrainChange: "needsYou",
  OrderCap: "needsYou",
  MonthlyCeiling: "needsYou",
  FailedTicket: "failed",
  VerifyingEscalation: "failed",
  VerifierFailed: "failed",
  SpecConflict: "needsYou",
  RunFailed: "failed",
  CredentialRequest: "needsYou",
  McpAsk: "needsYou",
  IssueRequest: "needsYou",
  PlanLimit: "needsYou",
  ClaudeAccount: "needsYou",
  MergeGate: "needsYou",
  CreateRepo: "needsYou",
  DeliveryRefused: "failed",
  PostMergeChecks: "failed",
  ReadinessFailed: "failed",
  SandboxGatewayDown: "failed",
  SandboxBuildFailed: "failed",
  SandboxDockerfileOldForm: "needsYou",
  UnknownSender: "needsYou",
};
