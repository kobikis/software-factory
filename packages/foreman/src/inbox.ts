import type { CapEstimate } from "./cap-estimate.ts";
import type { DiffLine } from "./line-diff.ts";
import type { RepeatedFailure } from "./failure-signatures.ts";
import type { ReadinessPart } from "./readiness-view.ts";
import { SENDER_CHANNEL_TITLES, type SenderChannel } from "./unknown-senders.ts";
import type { FixTicket } from "./holdout.ts";
import { SANDBOX_DOCKERFILE_PATH } from "./ports/sandbox-images.ts";
import type { LookHere } from "./look-here-first.ts";
import type { RequestedIssue } from "./ports/agent-runner.ts";
import type { BootResult, FiledIssue, RunActivityEntry, ScenarioResult, SpecView, Surface } from "./orders.ts";
import type { ProposedTicket } from "./tickets.ts";
import type {
  AgentQuestion,
  BrainProposal,
  ClaudeAccountCheckRefusal,
  ChangeSize,
  Check,
  Cost,
  DeliveredBranch,
  EvidenceFile,
  RepoPullRequest,
} from "./ports/index.ts";

/**
 * Everything currently waiting on the owner. Each kind of item says what it
 * waits for; every Surface lists and resolves the same items (ADR-0005).
 *
 * So far: the spec Gate, agent Questions, to-spec's seam check, a Target Repo's Onboarding, Brain
 * changes, cap pauses, Tickets that failed every attempt, Verifying
 * escalations, a devops Run's request for real credentials, plan-limit
 * pauses, Claude's account refusing the work, the merge Gate, a
 * GitHub Target Repo that doesn't exist yet, a Local repo's branch the owner's folder refused,
 * someone other than the owner trying to use a chat channel,
 * a Target Repo that failed its Readiness check,
 * a Run the sandbox gateway kept from starting, a failed PM or Onboarding Run, a sandbox image
 * that failed to build, and a Run's call to an MCP connection's Ask tool.
 */
export type InboxItem =
  | SpecGateItem
  | QuestionItem
  | SeamCheckItem
  | OnboardingItem
  | BrainChangeItem
  | OrderCapItem
  | MonthlyCeilingItem
  | FailedTicketItem
  | VerifyingEscalationItem
  | VerifierFailedItem
  | SpecConflictItem
  | RunFailedItem
  | CredentialRequestItem
  | McpAskItem
  | IssueRequestItem
  | PlanLimitItem
  | ClaudeAccountItem
  | MergeGateItem
  | CreateRepoItem
  | DeliveryRefusedItem
  | PostMergeChecksItem
  | ReadinessFailedItem
  | SandboxGatewayDownItem
  | SandboxBuildFailedItem
  | SandboxDockerfileOldFormItem
  | UnknownSenderItem;

export type InboxItemKind = InboxItem["kind"];

/** What each kind of item is called in a Surface's list or message, e.g. "Spec Gate". */
export const INBOX_KIND_LABELS: Readonly<Record<InboxItemKind, string>> = {
  SpecGate: "Spec Gate",
  Question: "Question",
  SeamCheck: "Seam check",
  Onboarding: "Onboarding",
  BrainChange: "Brain change",
  OrderCap: "Order cap",
  MonthlyCeiling: "Monthly ceiling",
  FailedTicket: "Failed Ticket",
  VerifyingEscalation: "Verifying",
  VerifierFailed: "Verifier failed",
  SpecConflict: "Spec conflict",
  RunFailed: "Run failed",
  CredentialRequest: "Real credentials",
  McpAsk: "MCP call",
  IssueRequest: "Issues to file",
  PlanLimit: "Plan limit",
  ClaudeAccount: "Claude account",
  MergeGate: "Merge Gate",
  CreateRepo: "New repo",
  DeliveryRefused: "Delivery refused",
  PostMergeChecks: "Checks after merge",
  ReadinessFailed: "Readiness check",
  SandboxGatewayDown: "Sandbox gateway down",
  SandboxBuildFailed: "Sandbox image failed",
  SandboxDockerfileOldForm: "Sandbox Dockerfile needs converting",
  UnknownSender: "Unknown sender",
};

/** The kinds of item the owner answers in words, rather than deciding on. */
export type AnswerItemKind = "Question" | "SeamCheck";

/** The kinds of item the owner decides on (approve or reject), rather than answers. */
export type DecisionItemKind = Exclude<InboxItemKind, AnswerItemKind>;

/** Whether the owner answers this item in words (AnswerQuestion), rather than approving or rejecting it. */
export function isAnswerItem(item: InboxItem): item is QuestionItem | SeamCheckItem {
  return item.kind === "Question" || item.kind === "SeamCheck";
}

/** An item a Ticket's Run opened and waits on: it is withdrawn when the Run is lost or its Ticket is done. */
export type TicketRunItem = QuestionItem | CredentialRequestItem | McpAskItem | IssueRequestItem;

export function isTicketRunItem(item: InboxItem): item is TicketRunItem {
  return item.kind === "Question" || item.kind === "CredentialRequest" || item.kind === "McpAsk" || item.kind === "IssueRequest";
}

/** An Inbox item's own fields, before the Foreman gives it an id and an opening time. */
export type NewInboxItem = InboxItem extends infer Item ? (Item extends InboxItem ? Omit<Item, "id" | "openedAt"> : never) : never;

interface InboxItemBase {
  readonly id: string;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly openedAt: string;
  /** One line saying what the owner is asked to do. */
  readonly title: string;
  /** The Order the item belongs to, when it belongs to one. */
  readonly orderId?: string;
  /** Set once the item is resolved; open items have none. */
  readonly resolution?: InboxResolution;
}

/** The spec waits for the owner's approval before any Tickets are cut. */
export interface SpecGateItem extends InboxItemBase {
  readonly kind: "SpecGate";
  readonly orderId: string;
  readonly spec: SpecView;
  /** What the Order's budget will be, from the Target Repo's closed Orders (cap-estimate.ts); a multi-repo Order's has each repo's (`byRepo`). Items opened before it was kept have none. */
  readonly estimate?: CapEstimate;
  /** A multi-repo Order's Target Repos, first one first: the repos approving the spec lets change. None for a one-repo Order. */
  readonly targetRepos?: readonly string[];
  /**
   * A multi-repo Order's merge order, as its spec's `## Merge order` section
   * says it (markdown): the order the repos reach main in, and why each
   * repo's change is safe on its own in that order. None when the spec has no such section.
   */
  readonly mergeOrder?: string;
  /** A small Order's one Ticket, which approving the spec publishes and builds (ADR-0026). None for an Order planned in full. */
  readonly plannedTicket?: ProposedTicket;
}

/**
 * A Ticket's Implementer is stuck and asks the owner rather than guess. Its Run
 * waits, in the same agent session, until the owner answers.
 */
export interface QuestionItem extends InboxItemBase {
  readonly kind: "Question";
  readonly orderId: string;
  readonly ticketId: string;
  /** The waiting Run that the answer resumes. */
  readonly runId: string;
  /** What the agent says before its questions. */
  readonly preamble?: string;
  /** Answered together, in one reply. */
  readonly questions: readonly AgentQuestion[];
}

/**
 * to-spec's seam check: while writing the spec, the PM Run found a seam the
 * grilling left open and asks the owner. Its Run waits, in the same agent
 * session, until the owner answers; it is answered like a Question. (Questions
 * in the grilling rounds stay in the Order's conversation.)
 */
export interface SeamCheckItem extends InboxItemBase {
  readonly kind: "SeamCheck";
  readonly orderId: string;
  /** The waiting to-spec Run that the answer resumes. */
  readonly runId: string;
  /** What the PM says before its questions. */
  readonly preamble?: string;
  /** Answered together, in one reply. */
  readonly questions: readonly AgentQuestion[];
}

/**
 * Verifying failed round after round (ADR-0006): the Order stops going back to
 * Building on its own and waits for the owner. Approving (Try again) builds
 * the last round's fix Tickets and verifies again; rejecting (Stop) abandons
 * the Order.
 */
export interface VerifyingEscalationItem extends InboxItemBase {
  readonly kind: "VerifyingEscalation";
  readonly orderId: string;
  /** How many Verifying rounds failed in a row. */
  readonly failedRounds: number;
  /** How many Holdout Scenarios passed in the last round, of `scenarioCount`. */
  readonly passed: number;
  readonly scenarioCount: number;
}

/**
 * The Verifier couldn't give a usable verdict on a Verifying round: its Run
 * failed or stalled, or its verdict couldn't be read, every attempt; or the
 * Target Repo's Run Recipe doesn't say how to boot the app. The Order stays in
 * Verifying until the owner decides. Approving (Retry) starts the round again
 * with a fresh round of attempts; rejecting (Stop) abandons the Order.
 */
export interface VerifierFailedItem extends InboxItemBase {
  readonly kind: "VerifierFailed";
  readonly orderId: string;
  /** The Verifying round's number. */
  readonly round: number;
  /** How many attempts failed. */
  readonly attempts: number;
  /** Why the last attempt failed. */
  readonly reason: string;
}

/**
 * The app does what the approved spec says, but one of the Order's Holdout
 * Scenarios expects otherwise, the Verifier says. Only the owner knows which
 * is right, so nothing is filed until they decide, and the Order stays in
 * Verifying. Approving (Keep the spec) sets the scenario aside; rejecting
 * (Change the spec) files `fix` as a fix Ticket and records the change on the
 * spec's issue.
 */
export interface SpecConflictItem extends InboxItemBase {
  readonly kind: "SpecConflict";
  readonly orderId: string;
  /** The Verifying round's number. */
  readonly round: number;
  readonly scenarioId: string;
  /** The point of the spec the scenario contradicts, as the Verifier quotes it, less any quote of a scenario. */
  readonly point: string;
  /** What the Verifier did and saw. */
  readonly evidence: string;
  /** The fix Ticket that Change the spec files, with no quote of the scenario in it. */
  readonly fix: FixTicket;
}

/** The Order-level steps whose failed Run opens a Run failed item: the PM's three, and Onboarding. */
export type RunFailedStep = "grilling" | "spec" | "tickets" | "onboarding";

/** What each step is called where a Surface names it, e.g. "The PM Run failed while grilling". */
export const RUN_FAILED_STEP_WORDS: Readonly<Record<RunFailedStep, string>> = {
  grilling: "grilling",
  spec: "writing the spec",
  tickets: "cutting Tickets",
  onboarding: "onboarding the repo",
};

/**
 * A PM Run (grilling, spec or tickets) or an Onboarding Run failed, and its
 * Order has no other way on. Approving (Retry) starts the step again once the
 * Order may start Runs, grilling carrying on from its conversation so far;
 * rejecting (Abandon) abandons the Order. Nothing retries on its own.
 */
export interface RunFailedItem extends InboxItemBase {
  readonly kind: "RunFailed";
  readonly orderId: string;
  readonly step: RunFailedStep;
  /** The Run that failed. */
  readonly runId: string;
  readonly role: string;
  /** Why it failed. */
  readonly reason: string;
  /** What the Run did last, oldest first: its latest few activities. */
  readonly lastActivity: readonly RunActivityEntry[];
}

/** What Retry does for the failed step, in the words every Surface shows. */
export function runFailedRetryText(step: RunFailedStep): string {
  return step === "grilling"
    ? "Retry starts the step again: the grilling carries on from its conversation so far."
    : `Retry starts ${RUN_FAILED_STEP_WORDS[step]} again, afresh.`;
}

/** How many of the failed Run's latest activities a Run failed item keeps. */
export const RUN_FAILED_ACTIVITY_KEPT = 3;

/** How long one activity's words may be on a Run failed item before they are cut. */
const ACTIVITY_TEXT_LIMIT = 300;

/** One of a Run's activities as one line of plain text, as a Run failed item shows it on every Surface. */
export function runActivityLine(entry: RunActivityEntry): string {
  const text =
    entry.kind === "text"
      ? `Said: ${entry.text}`
      : entry.kind === "toolCall"
        ? `${entry.name} ${entry.args}`.trimEnd()
        : entry.kind === "mcpCall"
          ? `MCP ${entry.connection} ${entry.tool} ${entry.args} (${entry.outcome})`
          : `Finish check ${entry.check.outcome}${entry.check.command === undefined ? "" : `: ${entry.check.command}`}`;
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= ACTIVITY_TEXT_LIMIT ? line : `${line.slice(0, ACTIVITY_TEXT_LIMIT - 1)}…`;
}

/**
 * Every Holdout Scenario passed and the Order's one PR, from its Integration
 * Branch to main, waits for the owner. Approving merges it: the owner is the
 * only one who ever merges to main. Rejecting needs a comment and a choice:
 * back to Building (the comment is cut into Tickets) or back to Grilling (the
 * spec was wrong, so the spec Gate runs again).
 */
export interface MergeGateItem extends InboxItemBase {
  readonly kind: "MergeGate";
  readonly orderId: string;
  /** The repo whose PR this is, for a multi-repo Order (a Gate per Target Repo); none for a one-repo Order. */
  readonly targetRepo?: string;
  readonly pullRequest: RepoPullRequest;
  /** How big the PR is, as the RepoHost said when the Gate opened; none when it couldn't say. */
  readonly changeSize?: ChangeSize;
  /** The Checks on the PR's latest push when the Gate opened. */
  readonly checks: readonly Check[];
  /** The last Verifying round: how many scenarios passed, and each one's evidence. */
  readonly holdout: {
    readonly passed: number;
    /** The scenarios that passed or failed, so without the outdated ones. */
    readonly scenarioCount: number;
    /** How many Holdout Suite scenarios are outdated (`ScenarioResult.outdated`), if any: merging retires them. */
    readonly outdated?: number;
    /** How many of the Order's own scenarios the owner set aside in that round by keeping the spec (`ScenarioResult.specDecision`), if any. */
    readonly setAside?: number;
    readonly results: readonly ScenarioResult[];
    /** The round's Verifier Run, under which the EvidenceStore serves its evidence files. */
    readonly runId?: string;
    /** Whether the app booted from its Run Recipe. */
    readonly boot?: BootResult;
    /** The round's evidence files that aren't about one scenario, such as the boot output. */
    readonly files?: readonly EvidenceFile[];
  };
  /** What deserves the owner's attention first (look-here-first.ts), as the PR's description opens with; empty when there is nothing. Items opened before it was kept have none. */
  readonly lookHereFirst?: readonly LookHere[];
  /** True when the PR needs an approving review before the host merges it (`needsReviewText`), as last read. */
  readonly needsReview?: true;
  /** What the Order's Runs spent in all. */
  readonly cost: Cost;
}

/** Where a rejected merge Gate sends the Order. */
export type MergeGateReturn = "Building" | "Grilling";

export const MERGE_GATE_RETURNS: readonly MergeGateReturn[] = ["Building", "Grilling"];

/**
 * A Ticket failed every attempt and is labelled ready-for-human. Approving
 * retries it with a fresh round of attempts; rejecting leaves it to the owner,
 * with their comment on the Ticket.
 */
export interface FailedTicketItem extends InboxItemBase {
  readonly kind: "FailedTicket";
  readonly orderId: string;
  readonly ticketId: string;
  /** The failed attempts, oldest first. */
  readonly attempts: readonly { readonly runId: string; readonly attempt: number; readonly reason: string }[];
  /**
   * Set when the Ticket stopped early because two attempts in a row failed
   * with the same signature (failure-signatures.ts): what repeated. Retry is
   * then "Retry anyway", and a repeated conflict also offers "Resolve the
   * conflict" (the `ResolveConflict` command).
   */
  readonly repeated?: RepeatedFailure;
}

/**
 * A Target Repo's Onboarding waits for the owner before the repo's first Order
 * is grilled. Approving merges the Onboarding PR; rejecting needs a comment
 * and starts the Onboarding again with it.
 */
export interface OnboardingItem extends InboxItemBase {
  readonly kind: "Onboarding";
  /** The Order that started the Onboarding. Other Orders on the repo wait for it too. */
  readonly orderId: string;
  /** As `owner/name`. */
  readonly targetRepo: string;
  /** The Onboarding PR. None when the repo already had everything, so approving only confirms it. */
  readonly pullRequest?: RepoPullRequest;
  /** The commit the PR was opened at, when the factory's clone says: approving merges that one only. */
  readonly head?: string;
  /** True once approving it showed that the PR needs an approving review before the host merges it. */
  readonly needsReview?: true;
  /** What the Onboarding Run said it found and wrote. */
  readonly summary: string;
}

/**
 * A devops Run asks for real (production) credentials. It waits until the
 * owner approves, which gives it the values for its next turn only, or denies,
 * which fails it. Every request is a new item: an approval never stands for
 * later ones (ADR-0007). The item names the secrets; it never holds a value.
 */
export interface CredentialRequestItem extends InboxItemBase {
  readonly kind: "CredentialRequest";
  readonly orderId: string;
  /** The waiting Run that an approval resumes and a denial fails. */
  readonly runId: string;
  /** The Ticket the Run works on, when it works on one. */
  readonly ticketId?: string;
  /** As `owner/name`: whose production credentials these are. */
  readonly targetRepo: string;
  /** Names of the Run Recipe's Required secrets the Run asks for. */
  readonly secrets: readonly string[];
  /** Why the Run needs them, in the agent's words. */
  readonly reason: string;
}

/**
 * An Implementer wants issues filed in its Ticket's Target Repo (#362), and
 * its Run waits. Approving files them as shown and resumes the Run with their
 * numbers; rejecting resumes it without them, with the owner's note.
 */
export interface IssueRequestItem extends InboxItemBase {
  readonly kind: "IssueRequest";
  readonly orderId: string;
  readonly ticketId: string;
  /** The waiting Run that the decision resumes. */
  readonly runId: string;
  readonly targetRepo: string;
  /** Exactly what is posted, in order: mentions and scenario quotes are already out. */
  readonly issues: readonly RequestedIssue[];
  /** The first of them that are filed already, after a try that failed partway. */
  readonly filed?: readonly FiledIssue[];
}

/**
 * A Run called an Ask tool on one of the owner's MCP connections (ADR-0023):
 * the call waits for the owner, its agent's turn over. Approve has the
 * factory make exactly this call, once, through the gateway's MCP client, and
 * resumes the same session with the result; Reject resumes it with the
 * owner's note. Every call is an item of its own: an approval never stands
 * for later ones. An item the owner's settings no longer allow (the
 * connection, the tool or the Run's agent role) is withdrawn.
 */
export interface McpAskItem extends InboxItemBase {
  readonly kind: "McpAsk";
  readonly orderId: string;
  /** The waiting Run that a decision resumes. */
  readonly runId: string;
  /** The Ticket the Run works on, when it works on one. */
  readonly ticketId?: string;
  /** The Run's agent role, as the access function counts it: `pm`, `backend`, `backend review`, a Lens's name, … */
  readonly role: string;
  /** The connection's name. */
  readonly connection: string;
  /** The server's URL as it was when the call came: one pointed elsewhere since is withdrawn. Never a credential. */
  readonly url: string;
  readonly tool: string;
  /** The arguments exactly as the agent sent them, never cut: a call whose arguments are too long is refused instead. */
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * An agent proposed a new decision, a preference change or a lesson. Nothing
 * reaches the Brain until the owner approves it (ADR-0003); the Foreman then
 * commits it. The Retro's issue for the factory's own repo waits as one too
 * (ADR-0028); approving opens it.
 */
export interface BrainChangeItem extends InboxItemBase {
  readonly kind: "BrainChange";
  /** The Order whose Run proposed the change. */
  readonly orderId: string;
  readonly proposal: ApprovableBrainProposal;
  /** The Run that proposed it, and its Role. */
  readonly proposedBy: { readonly runId: string; readonly role: string };
  /**
   * What approving changes, read from the Brain when the item opened: the
   * page as it is and as it would be, line by line (a new page is all added).
   * Items opened before the Foreman kept it have none, nor does an issue.
   */
  readonly diff?: BrainChangeDiff;
  /** An issue's page on GitHub, once approving opened it: kept while the lesson it names couldn't be marked, so approving again opens no second one. */
  readonly openedIssue?: string;
}

/** A Brain change's page, before and after. `path` is a folder ("decisions/") where the page's name is given on approval. */
export interface BrainChangeDiff {
  readonly path: string;
  readonly lines: readonly DiffLine[];
}

/** The Brain proposals that wait for the owner. A Dossier section never does. */
export type ApprovableBrainProposal = Exclude<BrainProposal, { readonly kind: "dossier" }>;

/** The Order's Cost reached its cap, so it is paused. Approve continues it with a higher cap; reject stops it. */
export interface OrderCapItem extends InboxItemBase {
  readonly kind: "OrderCap";
  readonly orderId: string;
  /** What the Order had spent when it paused, in estimated dollars. */
  readonly costUsd: number;
  readonly capUsd: number;
}

/**
 * The month's Cost reached the monthly ceiling, so no new Run starts. Approve
 * lets new Runs start for the rest of the month; reject keeps them paused
 * until the month ends or the ceiling is raised.
 */
export interface MonthlyCeilingItem extends InboxItemBase {
  readonly kind: "MonthlyCeiling";
  /** The month, as "2026-12" (UTC). */
  readonly month: string;
  readonly costUsd: number;
  readonly ceilingUsd: number;
}

/**
 * Claude's plan hit its usage limit, so the open Orders are paused until it
 * resets, and then resume on their own. It belongs to no one Order. Approve
 * resumes them now (say, after a plan upgrade); reject leaves them to wait for
 * the reset and closes the item.
 */
export interface PlanLimitItem extends InboxItemBase {
  readonly kind: "PlanLimit";
  /** ISO-8601, when the paused Orders resume. */
  readonly resetsAt: string;
  /** False when the agent didn't say when the limit resets, so `resetsAt` is the factory's guess. */
  readonly resetKnown: boolean;
  /** What the agent reported, e.g. "You've hit your session limit · resets 3:45pm". */
  readonly message: string;
  /** The Orders the limit paused. */
  readonly orderIds: readonly string[];
}

/**
 * Claude's account refused a Run's work: the API key's credit ran out, or
 * Claude refused the factory's credential. Every open Order is on hold, and
 * nothing resumes on its own. It belongs to no one Order; a later refusal,
 * of either kind, updates it rather than opening another. Approve (Resume)
 * lifts the holds and starts every cut-off step again; reject (Stop)
 * abandons the held Orders.
 */
export interface ClaudeAccountItem extends InboxItemBase {
  readonly kind: "ClaudeAccount";
  /**
   * Which refusal it is: the credit ran out, or the credential was refused;
   * or, after a Resume, that its check couldn't reach Claude. The latest one's.
   */
  readonly refusal: ClaudeAccountCheckRefusal;
  /** What the agent reported, or Resume's check found, credentials redacted. The latest one's. */
  readonly message: string;
  /** The Orders the hold holds. */
  readonly orderIds: readonly string[];
}

/** Where the factory's Claude credential is set, as the Claude account item's words name it. */
const CLAUDE_CREDENTIAL_PLACES: InboxText = [
  "the env file's ",
  { code: "ANTHROPIC_API_KEY" },
  " or ",
  { code: "CLAUDE_CODE_OAUTH_TOKEN" },
  ", or Factory settings → Claude for the factory",
];

/**
 * The words for each Claude account refusal, wherever the factory says them:
 * the conversation note and the item's title (`refused`), Resume's answer
 * when the hold stays (`holdStays`), and what the owner does about it (`fix`).
 */
export const CLAUDE_ACCOUNT_REFUSAL_WORDS: Readonly<
  Record<ClaudeAccountCheckRefusal, { readonly refused: string; readonly holdStays: string; readonly fix: InboxText }>
> = {
  credit: {
    refused: "Claude's account refused the work: its credit ran out",
    holdStays: "Claude still refuses the work, so the hold stays",
    fix: ["The API key's credit ran out. Add credit in the Claude Console's billing, or give the factory another credential: ", ...CLAUDE_CREDENTIAL_PLACES, ". Then press Resume."],
  },
  credential: {
    refused: "Claude's account refused the work: it refused the factory's credential",
    holdStays: "Claude still refuses the work, so the hold stays",
    fix: [
      "Claude refused the factory's credential: the key is invalid or revoked, or the subscription token expired. Set a working one in ",
      ...CLAUDE_CREDENTIAL_PLACES,
      ". Then press Resume.",
    ],
  },
  unreachable: {
    refused: "Claude's account refused the work, and Resume couldn't reach Claude to check it again",
    holdStays: "Resume couldn't check the factory's Claude credential, so the hold stays",
    fix: [
      "Resume couldn't reach Claude to check the factory's credential, so the hold stays. Check this computer's network and Claude's status, then press Resume again. If the credential needs fixing, it is set in ",
      ...CLAUDE_CREDENTIAL_PLACES,
      ".",
    ],
  },
};

/** What the owner does about a Claude account refusal, by kind, in the words every Surface shows. */
export function claudeAccountText(refusal: ClaudeAccountItem["refusal"]): InboxText {
  return CLAUDE_ACCOUNT_REFUSAL_WORDS[refusal].fix;
}

/**
 * A new Order's GitHub Target Repo doesn't exist. The factory asks before
 * creating it, so a typo doesn't make a stray repo. Approving (Create) makes
 * it private, with a README on main and the request as its description, and
 * the Order goes on to Onboarding; rejecting (Cancel) abandons the Order.
 */
export interface CreateRepoItem extends InboxItemBase {
  readonly kind: "CreateRepo";
  readonly orderId: string;
  /** As `owner/name`. */
  readonly targetRepo: string;
}

/**
 * A Local repo's Integration Branch couldn't be delivered into the owner's
 * folder at its merge Gate, e.g. that branch is checked out there, or the
 * owner moved it. The factory tries again after 1, 2 and 5 minutes, then
 * every 15, updating the item in place; it closes once the branch is
 * delivered and the merge Gate opens. Approving (Try now) tries at once;
 * rejecting (Stop) abandons the Order.
 */
export interface DeliveryRefusedItem extends InboxItemBase {
  readonly kind: "DeliveryRefused";
  readonly orderId: string;
  /** The Local repo it was refused in, for a multi-repo Order; none for a one-repo Order. */
  readonly targetRepo?: string;
  /** The Delivered branch, e.g. `factory/order-1a2b3c4d`. */
  readonly branch: string;
  /** Why the last try was refused. */
  readonly reason: string;
  /** How many tries were refused in a row. */
  readonly tries: number;
  /** ISO-8601, when the factory tries again. */
  readonly nextTryAt: string;
}

/**
 * A multi-repo Order's repo merged, and a Check on its default branch after
 * the merge failed (or was still pending after an hour), such as its image
 * publish: the Gates of the repos that depend on it stay closed until the
 * owner chooses. Go on opens them (the owner fixed it forward); Stop
 * abandons the Order, leaving what merged in place.
 */
export interface PostMergeChecksItem extends InboxItemBase {
  readonly kind: "PostMergeChecks";
  readonly orderId: string;
  /** The repo that merged. */
  readonly targetRepo: string;
  /** Its merged PR. */
  readonly pullRequest: RepoPullRequest;
  /** The commit on main the Checks ran on, when the host says. */
  readonly commit?: string;
  readonly checks: readonly Check[];
  /** The repos whose Gates wait for it, in the Order's repo order. */
  readonly waiting: readonly string[];
}

/**
 * A Target Repo's Readiness check failed for good (spec #290): its tests
 * failed, or its app didn't come up, twice on its default branch, or the check couldn't run several times
 * in a row (`notRun`), which isn't the repo's doing. Building waits; the
 * grilling, the spec Gate and Ticketing don't. Approving (Check again) checks
 * the default branch afresh; rejecting (Go on anyway) lets this Order build,
 * and only this one. Surfaces show `readinessFailedText` and `output`.
 */
export interface ReadinessFailedItem extends InboxItemBase {
  readonly kind: "ReadinessFailed";
  readonly orderId: string;
  readonly targetRepo: string;
  /** The part of the check that failed, or couldn't run; none when it got to neither, e.g. as the default branch couldn't be fetched. */
  readonly part?: ReadinessPart;
  /** What is wrong, in a few words: "its tests fail", "its app didn't come up", "the sandbox couldn't start". */
  readonly problem: string;
  /** Set when the check couldn't run: nothing is known of the repo. */
  readonly notRun?: true;
  /** What ran, from the Run Recipe (its Test command, or its app's Boot); none when the check didn't get that far. */
  readonly command?: string;
  /** How the app didn't come up, to follow "its": "Seed failed (exit 1)". */
  readonly reason?: string;
  /** The names of the app's Required secrets that the secret store has no dev value for. */
  readonly missingSecrets?: readonly string[];
  /** The default branch's commit it ran on. */
  readonly commit?: string;
  /** Why it couldn't run, credentials redacted. */
  readonly error?: string;
  /** The end of what it printed (MAX_CHECK_OUTPUT at most), the app's dev secrets and credentials redacted. */
  readonly output?: string;
}

/**
 * A Run didn't start because the sandbox network is locked and the sandbox
 * gateway, a sandbox's only way out, is down (ADR-0012): the factory fails
 * closed. It isn't a failed attempt and isn't retried by itself. Approving
 * (Retry) starts the Run again, as the same attempt; rejecting (Stop) fails it
 * as a failed attempt would, so a Ticket's goes to the owner as a Failed Ticket.
 */
export interface SandboxGatewayDownItem extends InboxItemBase {
  readonly kind: "SandboxGatewayDown";
  readonly orderId: string;
  readonly runId: string;
  readonly role: string;
  /** The Ticket whose Run it was; none for a PM, Onboarding, Verifier or Retro Run. */
  readonly ticketId?: string;
  /** Why the gateway is down, and how to fix it. */
  readonly reason: string;
}

/**
 * A sandbox image failed to build, or ran past its time limit (SANDBOX_BUILD_TIMEOUT_MS)
 * (ADR-0018): the Base image, which every Run needs, or one Target Repo's
 * image (`targetRepo`), which that repo's Runs need. Those Runs wait while
 * the item is open, and none counts as a failed attempt. Approving (Retry)
 * builds it again. The Base image's has nothing to reject; a repo's reject
 * is Use the base image, which runs the repo on the Base image until its
 * Dockerfile (`dockerfileHash`) changes. It belongs to no Order, there is
 * one per image at most, and it survives a restart, which builds nothing
 * until Retry.
 */
export interface SandboxBuildFailedItem extends InboxItemBase {
  readonly kind: "SandboxBuildFailed";
  /** The Target Repo whose image it is; none for the Base image. */
  readonly targetRepo?: string;
  /** The hash of the repo's `.sandcastle/Dockerfile` that failed, which Use the base image is kept for. */
  readonly dockerfileHash?: string;
  /** The tag the build was making, e.g. `software-factory-sandbox:3f2a…` or `sandcastle:kobikis-turncall-…`. */
  readonly image: string;
  /** Why, in a line: docker's exit, the time limit, or Docker not running. */
  readonly error: string;
  /** The build log's last lines (SANDBOX_BUILD_LOG_LINES at most). */
  readonly logTail: string;
  /** It ran past its time limit and was stopped. */
  readonly timedOut?: boolean;
}

/** What a sandbox image build failure means while its item is open, in the words every Surface shows. */
export function sandboxBuildFailedText(item: Pick<SandboxBuildFailedItem, "image" | "error" | "targetRepo">): string {
  if (item.targetRepo !== undefined) {
    return `The factory couldn't build ${item.targetRepo}'s Repo image ${item.image} from .sandcastle/Dockerfile on its default branch: ${item.error} Its Runs wait until it's built, and none counts as a failed attempt.`;
  }
  return `The factory couldn't build its sandbox base image ${item.image}: ${item.error} Every Run waits until it's built, and none counts as a failed attempt.`;
}

/**
 * A Target Repo's `.sandcastle/Dockerfile` on its default branch isn't in the
 * short form (`problem`, from `shortFormProblem`: most often it is still the
 * old full-template form), so the factory refused it before any build (ADR-0018). The repo's Runs wait while it is open, and none counts as
 * a failed attempt. Approving (Check again) reads the file again, once the
 * owner has pushed the short form; rejecting is Use the base image, the same
 * choice as on a failed repo build, kept until the file (`dockerfileHash`)
 * changes. It belongs to no Order, there is one per repo at most, and it
 * survives a restart.
 */
export interface SandboxDockerfileOldFormItem extends InboxItemBase {
  readonly kind: "SandboxDockerfileOldForm";
  readonly targetRepo: string;
  /** The hash of the refused `.sandcastle/Dockerfile`, which Use the base image is kept for. */
  readonly dockerfileHash: string;
  /** Why it isn't in the short form, as `shortFormProblem` says it. */
  readonly problem: string;
}

/** Where the factory's docs say how a repo's `.sandcastle/Dockerfile` is written: docs/reference.md, "Sandbox images". */
export const SANDBOX_IMAGES_DOCS_URL = "https://github.com/kobikis/software-factory/blob/main/docs/reference.md#sandbox-images";

/**
 * The short form of a `.sandcastle/Dockerfile`, as the old-form item shows it
 * (and docs/reference.md, "Sandbox images"): the Base image by its build arg,
 * `USER root` for system packages (the Base image ends as `agent`), and back
 * to `USER agent` for anything the agent installs for itself.
 */
export const SHORT_FORM_DOCKERFILE_EXAMPLE = [
  "ARG FACTORY_BASE_IMAGE",
  "FROM ${FACTORY_BASE_IMAGE}",
  "",
  "# System packages, as root (the base image ends as agent).",
  "USER root",
  "RUN apt-get update \\",
  "  && apt-get install -y --no-install-recommends postgresql redis-server \\",
  "  && rm -rf /var/lib/apt/lists/*",
  "",
  "# Tools the agent installs for itself, as agent.",
  "USER agent",
  "RUN curl -LsSf https://astral.sh/uv/install.sh | sh && uv python install 3.12",
  "",
].join("\n");

/** What a Dockerfile not in the short form means while its item is open, in the words every Surface shows above the short form's example. */
export function sandboxDockerfileOldFormText(item: Pick<SandboxDockerfileOldFormItem, "targetRepo" | "problem">): InboxText {
  return [
    "The factory won't build ",
    { code: SANDBOX_DOCKERFILE_PATH },
    ` on ${item.targetRepo}'s default branch: it isn't in the short form (${item.problem}). The old full-template form had its own copy of the factory's machinery; the factory now keeps that machinery in its base image, and adds its own last stage to every repo's image. Rewrite the file in the short form below, keeping only the repo's own toolchain (no hardening block, finish check, Claude Code or skills), push it to the default branch, then Check again. Its Runs wait until then, and none counts as a failed attempt.`,
  ];
}

/**
 * Someone other than the owner tried to change the factory from a chat
 * channel (Slack). The Surface refused them with a
 * neutral reply; this tells the owner, at most once per sender per day. It
 * holds who and where, never what they said. Got it and Dismiss both close
 * it; neither lets the sender in.
 */
export interface UnknownSenderItem extends InboxItemBase {
  readonly kind: "UnknownSender";
  readonly channel: SenderChannel;
  /** The channel's id for the sender, e.g. a Slack user id. */
  readonly senderId: string;
  /** How Surfaces name the sender, e.g. "Slack user U0123". */
  readonly senderLabel: string;
}

export interface InboxResolution {
  /** Withdrawn: the item stopped mattering, e.g. its Order was abandoned or its cap raised. */
  readonly outcome: "Approved" | "Rejected" | "Answered" | "Withdrawn";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The Surface the owner acted on. None when the factory resolved the item itself, e.g. a plan limit that reset. */
  readonly from?: Surface;
  /** The owner's reason on a rejection, their answer on a Question, or why the item was withdrawn. */
  readonly comment?: string;
  /** Where a rejected merge Gate sent the Order. */
  readonly backTo?: MergeGateReturn;
}

/** How many resolved items the Foreman keeps for the Surfaces to show (`resolvedInbox()`), newest first. */
export const RECENTLY_RESOLVED_ITEMS = 20;

/** What a spec conflict is, in the words every Surface shows above its point. */
export function specConflictText({ scenarioId, round }: Pick<SpecConflictItem, "scenarioId" | "round">): string {
  return `The app does what the approved spec says, but Holdout Scenario ${scenarioId} expects otherwise, the Verifier found in round ${round}. Only one of them can hold.`;
}

/** What an issue request is, in the words every Surface shows above the issues. */
export function issueRequestText({ targetRepo, filed }: Pick<IssueRequestItem, "targetRepo" | "filed">): string {
  const already = filed === undefined ? "" : ` Already filed: ${filed.map((issue) => `#${issue.id} ${issue.title}`).join("; ")}.`;
  return `The Ticket's Implementer wants these filed in ${targetRepo}. They are posted exactly as shown, from your GitHub account, and anyone who can read the repo can read them.${already}`;
}

/** The recently resolved items once `resolved` joins them: newest first, each item once, at most RECENTLY_RESOLVED_ITEMS. */
export function withRecentlyResolved(items: readonly InboxItem[], resolved: InboxItem): InboxItem[] {
  return [resolved, ...items.filter((item) => item.id !== resolved.id)].slice(0, RECENTLY_RESOLVED_ITEMS);
}

/** A resolution the owner made on a Surface, such as a Gate approval. */
export type OwnerResolution = InboxResolution & { readonly from: Surface };

/** What the owner decides about an Inbox item. */
export type InboxDecision = "approve" | "reject";

/** What the owner's two choices on an item are called, by kind: a Gate is approved, a pause continued. */
export const INBOX_DECISION_LABELS: Readonly<Record<DecisionItemKind, Readonly<Record<InboxDecision, string>>>> = {
  SpecGate: { approve: "Approve", reject: "Reject" },
  Onboarding: { approve: "Approve", reject: "Reject" },
  BrainChange: { approve: "Approve", reject: "Reject" },
  OrderCap: { approve: "Continue", reject: "Stop" },
  MonthlyCeiling: { approve: "Continue", reject: "Stay paused" },
  VerifyingEscalation: { approve: "Try again", reject: "Stop" },
  VerifierFailed: { approve: "Retry", reject: "Stop" },
  SpecConflict: { approve: "Keep the spec", reject: "Change the spec" },
  RunFailed: { approve: "Retry", reject: "Abandon" },
  CredentialRequest: { approve: "Approve", reject: "Deny" },
  McpAsk: { approve: "Approve", reject: "Reject" },
  IssueRequest: { approve: "File them", reject: "Don't file" },
  FailedTicket: { approve: "Retry", reject: "Take over" },
  MergeGate: { approve: "Merge", reject: "Reject" },
  PlanLimit: { approve: "Resume now", reject: "Keep waiting" },
  ClaudeAccount: { approve: "Resume", reject: "Stop" },
  CreateRepo: { approve: "Create", reject: "Cancel" },
  DeliveryRefused: { approve: "Try now", reject: "Stop" },
  PostMergeChecks: { approve: "Go on", reject: "Stop" },
  ReadinessFailed: { approve: "Check again", reject: "Go on anyway" },
  SandboxGatewayDown: { approve: "Retry", reject: "Stop" },
  // A repo's: Retry or Use the base image. The Base image's has Retry only (isBaseImageBuildItem): no Surface offers its reject.
  SandboxBuildFailed: { approve: "Retry", reject: "Use the base image" },
  SandboxDockerfileOldForm: { approve: "Check again", reject: "Use the base image" },
  UnknownSender: { approve: "Got it", reject: "Dismiss" },
};

/**
 * How the owner resolves each kind of item, so every Surface shows the same
 * controls: an answer in words (a Question, or the seam check), one of two
 * choices, approve or reject with a comment, the merge Gate's merge or reject
 * back to Building or Grilling. (The Base image's failed build is a `choose` whose reject no
 * Surface offers: see `offersReject`.)
 */
export type InboxControl = "answer" | "seamCheck" | "choose" | "decideWithComment" | "mergeGate";

export const INBOX_RESOLUTION: Readonly<Record<InboxItemKind, InboxControl>> = {
  SpecGate: "decideWithComment",
  Question: "answer",
  SeamCheck: "seamCheck",
  Onboarding: "decideWithComment",
  BrainChange: "decideWithComment",
  OrderCap: "choose",
  MonthlyCeiling: "choose",
  FailedTicket: "choose",
  VerifyingEscalation: "choose",
  VerifierFailed: "choose",
  SpecConflict: "choose",
  RunFailed: "choose",
  CredentialRequest: "choose",
  McpAsk: "choose",
  IssueRequest: "choose",
  PlanLimit: "choose",
  ClaudeAccount: "choose",
  MergeGate: "mergeGate",
  CreateRepo: "choose",
  DeliveryRefused: "choose",
  PostMergeChecks: "choose",
  ReadinessFailed: "choose",
  SandboxGatewayDown: "choose",
  // A repo's has its two choices; the Base image's Retry only (isBaseImageBuildItem).
  SandboxBuildFailed: "choose",
  SandboxDockerfileOldForm: "choose",
  UnknownSender: "choose",
};

/** What each choice on an item does, in the words every Surface shows next to its controls. */
export const INBOX_CHOICE_TEXT: Readonly<Record<InboxItemKind, string>> = {
  SpecGate: "Approve it, or reject it with a comment.",
  Question: "Answer it to resume the Run.",
  SeamCheck: "Answer it to resume writing the spec.",
  Onboarding: "Approve it, or reject it with a comment.",
  BrainChange: "Approve it, or reject it with a comment.",
  OrderCap: "Continue raises the cap; Stop abandons the Order.",
  MonthlyCeiling: "Continue lets new Runs start again this month; Stay paused waits for the month to end or the ceiling to be raised.",
  FailedTicket: "Retry it with fresh attempts, or take it over yourself.",
  VerifyingEscalation: "Try again builds the last round's fix Tickets and verifies once more; Stop abandons the Order.",
  VerifierFailed: "Retry starts the round again; Stop abandons the Order.",
  SpecConflict: "Keep the spec sets the scenario aside for good, and nothing is changed; Change the spec builds the fix below and notes the change on the spec's issue.",
  RunFailed: "Retry starts the step again once the Order may start Runs; Abandon abandons the Order.",
  CredentialRequest: "Approve gives the production values to the Run's next turn only; Deny stops and fails the Run.",
  McpAsk: "Approve has the factory make exactly this call, once, and resumes the Run with the result; Reject resumes it with your note, the call not made.",
  IssueRequest: "File them opens the issues exactly as shown, where anyone who can read the repo can read them, and resumes the Run with their numbers; Don't file resumes it without them, with your note.",
  PlanLimit: "Resume now starts the paused Orders again at once; Keep waiting leaves them until the reset.",
  ClaudeAccount: "Resume lifts the hold once you have fixed the account, and every cut-off step starts again; Stop abandons the held Orders.",
  MergeGate: "Merge it into main, or reject it back to Building or Grilling with a comment.",
  CreateRepo: "Create makes it a private repo with a README, and the Order goes on; Cancel abandons the Order.",
  DeliveryRefused: "Try now delivers the branch again at once; Stop abandons the Order.",
  PostMergeChecks:
    "Go on opens the merge Gates that wait for this repo, once you have fixed it forward on main; Stop abandons the Order, and what already merged stays merged.",
  ReadinessFailed:
    "Check again reads the default branch afresh, once you have pushed a fix; Go on anyway lets this Order build on the repo as it is, and the next Order is checked again.",
  SandboxGatewayDown: "Retry starts the Run again once you have fixed the gateway; Stop fails the Run as a failed attempt would.",
  SandboxBuildFailed: "Retry builds the base image again, once you have fixed what stopped it; Runs start once it's built.",
  SandboxDockerfileOldForm:
    "Check again reads .sandcastle/Dockerfile from the default branch again, once you have pushed the short form; Use the base image runs the repo's Runs on the base image until that file changes.",
  UnknownSender: "They were refused and nothing ran. Got it or Dismiss closes this; neither lets them use the factory.",
};

/** What a repo's failed sandbox image build's two choices do (the Base image's has Retry only, INBOX_CHOICE_TEXT). */
export const REPO_BUILD_FAILED_CHOICE_TEXT =
  "Retry reads .sandcastle/Dockerfile from the default branch again and builds it, once you have fixed it; Use the base image runs the repo's Runs on the base image until that file changes.";

/**
 * Words an Inbox item shows on every Surface, kept here once so they say the
 * same thing: plain text, with the parts a Surface shows as code (Slack in
 * backticks, the UI in `<code>`).
 */
export type InboxText = readonly (string | { readonly code: string })[];

/** A CreateRepo item's detail: what Create does. */
export function createRepoText(targetRepo: string): InboxText {
  return [
    "Create makes ",
    { code: targetRepo },
    " a private repo on GitHub, with a README on ",
    { code: "main" },
    " and the request as its description, and the Order goes on to Onboarding. Nothing runs until you choose.",
  ];
}

/** An UnknownSender item's detail: who tried, where, and that nothing ran. Never what they said. */
export function unknownSenderText(item: Pick<UnknownSenderItem, "channel" | "senderId" | "senderLabel">): InboxText {
  return [
    `${item.senderLabel} (`,
    { code: item.senderId },
    `) tried to change the factory from ${SENDER_CHANNEL_TITLES[item.channel]}. Only you can. They got a neutral reply, nothing ran, and nothing about you was shown. You hear about each sender at most once a day.`,
  ];
}

/**
 * An Ask item's call as every Surface shows it above its buttons: the lead,
 * then the connection, its server and the tool, then the arguments as
 * pretty-printed JSON, whole.
 */
export function mcpAskText(item: Pick<McpAskItem, "connection" | "url" | "tool" | "args">): {
  readonly lead: string;
  readonly fields: readonly { readonly label: string; readonly value: string }[];
  readonly args: string;
} {
  let host: string;
  try {
    host = new URL(item.url).host;
  } catch {
    host = item.url;
  }
  return {
    lead: `The Run would call a tool on your MCP connection ${item.connection}. Nothing is sent unless you approve; then the factory makes exactly this call, once, and the Run carries on with the result.`,
    fields: [
      { label: "Connection", value: item.connection },
      { label: "Server", value: host },
      { label: "Tool", value: item.tool },
    ],
    args: JSON.stringify(item.args, null, 2),
  };
}

/** Where a Delivered branch is, leading up to the command that merges it. */
export function deliveredBranchText(delivered: DeliveredBranch): InboxText {
  return ["Branch ", { code: delivered.branch }, " is in ", { code: delivered.folder }, ". Merge it there, on ", { code: delivered.defaultBranch }, ":"];
}

/** What a merge Gate's Delivered branch holds. */
export function mergeGateDeliveredText(delivered: DeliveredBranch): InboxText {
  return ["Branch ", { code: delivered.branch }, " holds the Integration Branch, to merge into ", { code: delivered.defaultBranch }, "."];
}

/** Why the factory can't merge a pull request that needs a review, and what the owner can do. */
export function needsReviewText(pullRequest: Pick<RepoPullRequest, "url">): InboxText {
  return [
    "It needs an approving review before it can merge, and GitHub doesn't let you approve a pull request opened from your own account. If the repo lets you merge past that rule, do it on GitHub or with ",
    { code: `gh pr merge ${pullRequest.url} --merge --admin` },
    ": the factory notices within a minute and carries on. If someone else approves it, merge it from here.",
  ];
}

/** An `InboxText` as one string, its code parts in backticks. */
export function inboxTextString(text: InboxText): string {
  return text.map((part) => (typeof part === "string" ? part : `\`${part.code}\``)).join("");
}

/** An Onboarding or merge Gate item whose pull request is a Delivered branch. */
export type DeliveredItem = (OnboardingItem | MergeGateItem) & { readonly pullRequest: RepoPullRequest & { readonly delivered: DeliveredBranch } };

/**
 * True for an Onboarding or merge Gate item whose pull request is a Delivered
 * branch (a Local repo): the owner merges it themselves, then presses Done,
 * unless the factory notices the merge first.
 */
export function isDeliveredItem(item: InboxItem): item is DeliveredItem {
  return (item.kind === "Onboarding" || item.kind === "MergeGate") && item.pullRequest?.delivered !== undefined;
}

/**
 * What the owner's two choices on this item are called: its kind's, except
 * that a Delivered branch's approval is Done, and a Ticket stopped on the same
 * failure twice in a row is retried anyway.
 */
export function decisionLabels(item: InboxItem & { readonly kind: DecisionItemKind }): Readonly<Record<InboxDecision, string>> {
  const labels = INBOX_DECISION_LABELS[item.kind];
  if (item.kind === "FailedTicket" && item.repeated !== undefined) return { ...labels, approve: "Retry anyway" };
  return isDeliveredItem(item) ? { ...labels, approve: "Done" } : labels;
}

/** The third choice on a FailedTicket item that stopped on a repeated conflict: the `ResolveConflict` command. */
export const RESOLVE_CONFLICT_LABEL = "Resolve the conflict";

/** How the item reads once the owner chose Resolve the conflict. */
export const RESOLVE_CONFLICT_COMMENT = "Resolve the conflict: one more conflict pass, with a fresh prompt.";

/** Whether this item offers Resolve the conflict: a Ticket stopped because a conflict pass left the same conflict. */
export function offersConflictResolution(item: InboxItem): item is FailedTicketItem & { readonly repeated: RepeatedFailure & { readonly kind: "conflict" } } {
  return item.kind === "FailedTicket" && item.repeated?.kind === "conflict";
}

/** Whether this is the Base image's failed build item (no `targetRepo`), which every Run waits on, rather than a repo's. */
export function isBaseImageBuildItem(item: InboxItem): item is SandboxBuildFailedItem & { readonly targetRepo?: undefined } {
  return item.kind === "SandboxBuildFailed" && item.targetRepo === undefined;
}

/**
 * Whether a Surface offers this item's reject at all: every item but the
 * Base image's failed build, which has Retry only (a repo's has Use the
 * base image).
 */
export function offersReject(item: InboxItem): boolean {
  return !isBaseImageBuildItem(item);
}

/**
 * Whether this item's reject is a way on rather than a refusal, so every
 * Surface shows it plainly, not as a danger: Use the base image on a repo's
 * failed image build or its Dockerfile not in the short form, and Go on
 * anyway on a failed Readiness check.
 */
export function rejectIsAWayOn(item: InboxItem): boolean {
  return (item.kind === "SandboxBuildFailed" && !isBaseImageBuildItem(item)) || item.kind === "SandboxDockerfileOldForm" || item.kind === "ReadinessFailed";
}

/** What each choice on this item does, in the words every Surface shows next to its controls. */
export function choiceText(item: InboxItem): string {
  if (item.kind === "SandboxBuildFailed" && !isBaseImageBuildItem(item)) return REPO_BUILD_FAILED_CHOICE_TEXT;
  if (item.kind === "FailedTicket" && item.repeated !== undefined) {
    const anyway = "Retry anyway starts a fresh round of attempts; Take over leaves it to you.";
    return offersConflictResolution(item) ? `Resolve the conflict starts one more conflict pass with a fresh prompt; ${anyway}` : anyway;
  }
  // A multi-repo Order's Gate merges into its own repo's main.
  if (item.kind === "MergeGate" && item.targetRepo !== undefined && !isDeliveredItem(item)) {
    return `Merge it into ${item.targetRepo}'s main, or reject it back to Building or Grilling with a comment.`;
  }
  if (!isDeliveredItem(item)) return INBOX_CHOICE_TEXT[item.kind];
  const merge = `Merge the branch in your repo yourself; the factory notices, or press Done once you have.`;
  return item.kind === "MergeGate"
    ? `${merge} Reject deletes the branch and goes back to Building or Grilling with a comment.`
    : `${merge} Reject deletes the branch and onboards again with your comment.`;
}

/**
 * Whether a Surface asks for the owner's comment when they reject this kind of
 * item. A rejected spec, Onboarding or merge Gate needs one: it says what to change, and
 * the Run starts again with it. A rejected Brain change is asked for its
 * reason too, though the Foreman accepts it without one. Stopping or staying
 * paused on a cap pause, and denying real credentials, act straight away,
 * and taking over a failed Ticket takes an optional note.
 */
export function rejectionNeedsComment(kind: InboxItemKind): boolean {
  return kind === "SpecGate" || kind === "Onboarding" || kind === "BrainChange" || kind === "MergeGate";
}

/**
 * Whether rejecting this kind of item takes the owner's comment, by whether
 * the Foreman uses it: `required` where it says what to change (a spec,
 * Onboarding or merge Gate, a Brain change); `optional` where it goes
 * somewhere (a note on a Ticket taken over, the reason a Run is told its
 * credentials were denied); `none` where nothing reads it, so a Surface asks
 * the owner to confirm instead (rejectionConfirmation). Every Surface asks the same.
 */
export function rejectionComment(kind: DecisionItemKind): "required" | "optional" | "none" {
  if (rejectionNeedsComment(kind)) return "required";
  return kind === "FailedTicket" || kind === "CredentialRequest" || kind === "McpAsk" || kind === "IssueRequest" ? "optional" : "none";
}

/** What a Surface asks for when the owner rejects an item that takes a comment: what should change, or the optional note. */
export function rejectionPrompt(kind: DecisionItemKind): string {
  if (rejectionNeedsComment(kind)) return "What should change?";
  return kind === "FailedTicket" ? "A note for the Ticket (optional)" : "Why? (optional, the Run is told)";
}

/** What a Surface asks before a rejection that takes no comment: "Stop: Add a dark mode toggle?", confirmed by the reject label. */
export function rejectionConfirmation(
  item: InboxItem & { readonly kind: DecisionItemKind },
  subject: string,
): { readonly question: string; readonly action: string } {
  const action = decisionLabels(item).reject;
  if (item.kind === "ClaudeAccount") return { question: `${action} and abandon the held Orders: ${subject}?`, action };
  return { question: `${action}: ${subject}?`, action };
}

/** Where a rejected merge Gate can send the Order, in the words every Surface shows. */
export const MERGE_GATE_RETURN_LABELS: Readonly<Record<MergeGateReturn, string>> = {
  Building: "Back to Building: your comment becomes Tickets",
  Grilling: "Back to Grilling: the spec was wrong",
};

/** How each kind of item reads once the owner chose: "Approved", "Continued", … Every Surface uses the same words. */
export const INBOX_OUTCOME_WORDS: Readonly<Record<DecisionItemKind, { readonly Approved: string; readonly Rejected: string }>> = {
  SpecGate: { Approved: "Approved", Rejected: "Rejected" },
  Onboarding: { Approved: "Approved", Rejected: "Rejected" },
  BrainChange: { Approved: "Approved", Rejected: "Rejected" },
  OrderCap: { Approved: "Continued", Rejected: "Stopped" },
  MonthlyCeiling: { Approved: "Continued", Rejected: "Stayed paused" },
  VerifyingEscalation: { Approved: "Tried again", Rejected: "Stopped" },
  VerifierFailed: { Approved: "Retried", Rejected: "Stopped" },
  SpecConflict: { Approved: "Kept the spec", Rejected: "Changed the spec" },
  RunFailed: { Approved: "Retried", Rejected: "Abandoned" },
  CredentialRequest: { Approved: "Approved", Rejected: "Denied" },
  McpAsk: { Approved: "Approved", Rejected: "Rejected" },
  IssueRequest: { Approved: "Filed", Rejected: "Not filed" },
  FailedTicket: { Approved: "Retried", Rejected: "Taken over" },
  PlanLimit: { Approved: "Resumed now", Rejected: "Left to wait for the reset" },
  ClaudeAccount: { Approved: "Resumed", Rejected: "Stopped" },
  MergeGate: { Approved: "Merged", Rejected: "Rejected" },
  CreateRepo: { Approved: "Created", Rejected: "Cancelled" },
  DeliveryRefused: { Approved: "Tried now", Rejected: "Stopped" },
  PostMergeChecks: { Approved: "Went on", Rejected: "Stopped" },
  ReadinessFailed: { Approved: "Checked again", Rejected: "Went on anyway" },
  SandboxGatewayDown: { Approved: "Retried", Rejected: "Stopped" },
  SandboxBuildFailed: { Approved: "Retried", Rejected: "Using the base image" },
  SandboxDockerfileOldForm: { Approved: "Checked again", Rejected: "Using the base image" },
  UnknownSender: { Approved: "Noted", Rejected: "Dismissed" },
};

