import { randomUUID } from "node:crypto";
import { createBudget } from "./budget.ts";
import { createConnections, type ConnectionChangeReason, type ConnectionReport, type ConnectionView } from "./connections.ts";
import { createFinishChecks } from "./finish-checks.ts";
import { createMcpAsks, isMcpAskItem } from "./mcp-asks.ts";
import { createMcpConnections, isMcpConnectionCommand, type McpConnectionAccess, type McpConnectionView, type McpSignInFinish, type McpSignInStart } from "./mcp-connections.ts";
import {
  everyCallAsks,
  MCP_CALLS_KEPT,
  mcpAgentRoleOf,
  mcpPromptSection,
  mcpReposOf,
  runMcpConnections,
  shortMcpArgs,
  type McpCallReport,
  type McpRunGateway,
  type McpServerRefused,
  type McpRunSubject,
} from "./mcp-run-access.ts";
import type {
  AbandonOrder,
  Answer,
  AnswerQuestion,
  RebuildSandboxImage,
  CommandResult,
  DeleteOrder,
  ForemanCommand,
  LinkSlackThread,
  ResolveConflict,
  ResolveInboxItem,
  SetOrderCap,
  StartOrder,
  UpdateSettings,
  Drain,
  CancelDrain,
} from "./commands.ts";
import { createDrain, type DrainView } from "./drain.ts";
import { createOrderBlockedNotices } from "./order-blocked.ts";
import { createMcpTroubleNotices } from "./mcp-trouble-notices.ts";
import type { McpRefusal, McpServerAccess } from "./mcp-protocol.ts";
import { createBrainChanges, guardForemanWrites, isRepoLesson, withLessonEdit } from "./brain-changes.ts";
import { lessonReader, readBrainLessons, selectLessons, withLessons } from "./lessons.ts";
import { NO_COST, withCostRollup, type CostReport } from "./costs.ts";
import { dossierPath, isBeforeDossier, listDossierOnRepoPage, repoPagePath, startDossier } from "./dossier.ts";
import type { ForemanEvent } from "./events.ts";
import { holdoutRequest, readHoldoutPage, type HoldoutScenario } from "./holdout.ts";
import { PROPOSED_REPO_REQUEST, proposedRepoOf, takeProposedRepo, targetReposFixed } from "./proposed-repo.ts";
import { readOrderSuite } from "./holdout-suite.ts";
import {
  isAnswerItem,
  isTicketRunItem,
  withRecentlyResolved,
  isDeliveredItem,
  type DeliveredItem,
  type DecisionItemKind,
  type InboxItemKind,
  type BrainChangeItem,
  type FailedTicketItem,
  type InboxDecision,
  type InboxItem,
  type InboxResolution,
  type NewInboxItem,
  type OwnerResolution,
  type QuestionItem,
  type RunFailedItem,
  type RunFailedStep,
  type SeamCheckItem,
  RUN_FAILED_ACTIVITY_KEPT,
  RUN_FAILED_STEP_WORDS,
  offersConflictResolution,
  RESOLVE_CONFLICT_COMMENT,
  CLAUDE_ACCOUNT_REFUSAL_WORDS,
} from "./inbox.ts";
import { createLanding } from "./landing.ts";
import { createEvidenceChecks } from "./evidence-checks.ts";
import { acceptanceCriteria, describeEvidenceMap } from "./evidence-map.ts";
import { integrationBranchOf } from "./branches.ts";
import { createMergeGate } from "./merge-gate.ts";
import { createRepoQueue } from "./repo-queue.ts";
import { createFactoryIssues } from "./factory-issues.ts";
import { createRetro } from "./retro.ts";
import { createOnboarding, ONBOARDING_FILES } from "./onboarding.ts";
import { companionsSection } from "./run-recipe-companions.ts";
import { createOrderDeletion } from "./order-deletion.ts";
import { createMergeDetection, deliveredTargetRepo } from "./delivered-branches.ts";
import { newRunsStatus } from "./factory-summary.ts";
import { createPauses, ownerTime } from "./pauses.ts";
import { orderTracker, ticketName } from "./ticket-ids.ts";
import { CHECKPOINT_VERSION, LOST_WAITING_REASON, readCheckpoint, RESTARTED_REASON, ticketsFromTracker, type Checkpoint } from "./recovery.ts";
import { applySettings, DEFAULT_SETTINGS, type ModelRole, type Settings, type SettingsChange } from "./settings.ts";
import type { CarriedSettings } from "./owner-settings.ts";
import {
  latestAttempt,
  ORDER_PHASES,
  ticketRepo,
  withOrderRepos,
  withRun,
  type ConversationMessage,
  type FactoryStatus,
  type OrderOrigin,
  type OrderView,
  type ProposedRepo,
  type RunView,
  type SlackThread,
  type SpecView,
  type Surface,
  type TicketView,
} from "./orders.ts";
import type {
  CommitSummary,
  ForemanPorts,
  PlanLimit,
  ClaudeAccountCheckResult,
  ClaudeAccountRefusal,
  ReattachedRun,
  RunEvent,
  RunRequest,
  SyncStep,
  Ticket,
  Tracker,
} from "./ports/index.ts";
import { syncStep } from "./run-recipe.ts";
import { createIssueRequests, issuesSoFar } from "./issue-requests.ts";
import { choicesIn } from "./choices.ts";
import { createCitedTestChecks } from "./cited-test-checks.ts";
import { NEEDS_INFO, READY_FOR_AGENT, READY_FOR_HUMAN } from "./labels.ts";
import { PM_ROLE, VERIFIER_ROLE } from "./phase-roles.ts";
import { answerComment, questionComment, questionTitle, waitsOnlyOnQuestions } from "./questions.ts";
import { createRunSecrets } from "./secrets.ts";
import {
  failedAttempts,
  failedTicketTitle,
  failureMessage,
  gaveUpComment,
  repeatedStopText,
  type FailRunOptions,
  MAX_ATTEMPTS,
  retryBackoffMs,
  REVIEW_ENDED_REASON,
  RunWatchdog,
  STALLED_REASON,
  TICKET_DONE_REASON,
  withActivity,
} from "./retries.ts";
import { createDiffChecks, targetReposDiffCheckSettings, type TargetRepoDiffCheckSettings } from "./diff-checks.ts";
import { createLensRouting } from "./lens-routing.ts";
import { createReviews, DEFAULT_MAX_REVIEW_ROUNDS } from "./reviews.ts";
import { secondVendorPlan } from "./second-vendor.ts";
import { createSandboxFailures, nextAttempt } from "./sandbox-failures.ts";
import { failureSignature, previousAttemptSignature, sameSignature, type RepeatedFailure } from "./failure-signatures.ts";
import { createSandboxGateway } from "./sandbox-gateway.ts";
import { createSandboxImages, type SandboxImageView } from "./sandbox-images.ts";
import { GITHUB_IS_READ_ONLY, implementerPassRequest, implementerPrompt, type ImplementerPass } from "./roles.ts";
import { createSpecGate } from "./spec-gate.ts";
import { mayBeSmall, readSmallOrderPlan, smallOrderRequest, takeSmallOrderPlan } from "./small-orders.ts";
import { orderCapEstimate } from "./cap-estimate.ts";
import type { ForemanContext } from "./context.ts";
import { createKnowledgeSearch, type SearchHit, type SearchOptions } from "./search.ts";
import { chooseTargetRepo, chooseTargetRepos, type TargetRepoChoice } from "./target-repos.ts";
import { otherIntegrationBranches, otherTargetRepos, readOnlyReposNote } from "./read-only-repos.ts";
import { readyLocalRepo } from "./local-repos.ts";
import { createReadiness } from "./readiness.ts";
import { createRepoCreation } from "./create-repo.ts";
import { skillPrompt } from "./skills.ts";
import { orderLabel, parseProposedTickets, roleLabel, TICKET_AREAS, TICKET_RISKS, TICKET_ROLES, type ProposedTicket } from "./tickets.ts";
import { derivedEdges, SHARED_FILES } from "./touches.ts";
import { MERGE_ORDER_HEADING, mergeOrderLines, repoDependencies, specMergeOrder } from "./merge-order.ts";
import { openRepos, repoMerged } from "./repo-gates.ts";
import { createVerifying } from "./verifying.ts";
import { createChangelog } from "./changelog.ts";
import { createSupervision, type Hidden, type SupervisorOptions } from "./supervisor.ts";
import { errorText } from "./text.ts";
import { createUnknownSenders, type UnknownSender, type UnknownSenderReport } from "./unknown-senders.ts";
import { createSkillLibrary, type DeliveredSkill, type SkillLibrary } from "./skill-library.ts";

export type Unsubscribe = () => void;

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

function isSurface(value: unknown): value is Surface {
  return value === "slack" || value === "ui";
}


/**
 * What a PM Run is for. Grilling and writing the spec are separate Runs, each
 * started with its skill's slash command, since both skills are user-invocable only.
 */
type PmStep = "grilling" | "spec" | "tickets";

/** The owner's merge Gate comment a feedback Ticketing Run cuts into Tickets, and the repo whose Gate sent it back (multi-repo). */
interface Feedback {
  readonly comment: string;
  readonly targetRepo?: string;
}

/** The prompt that starts an Order's grilling, or resumes it after the owner rejected the spec. */
function grillingPrompt(order: OrderView, rejection?: { comment: string; spec: SpecView }): string {
  // Once the spec is approved, the Order's Target Repos are fixed, so the PM isn't asked for more.
  const requests = targetReposFixed(order) ? [holdoutRequest(order)] : [holdoutRequest(order), PROPOSED_REPO_REQUEST];
  if (mayBeSmall(order)) requests.push(smallOrderRequest(TICKET_RULES, ticketShape(false)));
  const prompt = `${skillPrompt("grill-with-docs", order.request)}\n\n${requests.join("\n\n")}`;
  if (!rejection) return prompt;
  return [
    prompt,
    "",
    "The owner rejected the spec written after the last grilling, saying:",
    rejection.comment,
    "",
    "Keep grilling until the spec can be fixed. The rejected spec:",
    rejection.spec.body,
    "",
    "The grilling so far:",
    transcript(order),
  ].join("\n");
}

/**
 * The prompt that carries on a grilling whose Run was cut off, e.g. by the
 * plan's usage limit, or stopped because the owner added a Target Repo.
 */
function resumedGrillingPrompt(order: OrderView, why = "The grilling was cut off before it finished."): string {
  if (order.conversation.length === 0) return grillingPrompt(order);
  return [grillingPrompt(order), "", `${why} Carry on from where it stopped; the grilling so far:`, transcript(order)].join("\n");
}

/** The prompt that carries on a grilling after the owner accepted the PM's proposed Target Repo, now in view with the others. */
function grillingWithAddedRepoPrompt(order: OrderView, targetRepo: string): string {
  return resumedGrillingPrompt(order, `The owner accepted adding ${targetRepo} as a Target Repo, so the grilling starts again with it in view.`);
}

/** The prompt that turns a finished grilling into a spec. The Foreman, not the agent, publishes it. */
function specPrompt(order: OrderView): string {
  return [
    skillPrompt("to-spec", order.request),
    "",
    "The grilling transcript:",
    transcript(order),
    "",
    ...(order.targetRepos.length > 1 ? mergeOrderRequest(order) : []),
    NO_GITHUB_WRITES,
    "Don't publish the spec yourself. End with the full spec in markdown as your final message, starting with a `# Title` line.",
  ].join("\n");
}

/** What a multi-repo Order's spec must say about the order its repos reach main in, which the spec Gate shows. */
function mergeOrderRequest(order: OrderView): string[] {
  return [
    "",
    `This Order changes several repos: ${order.targetRepos.join(", ")}. Each repo's change merges on its own, one repo after another.`,
    `Include a \`## ${MERGE_ORDER_HEADING}\` section: the repos in the order they reach main, as a numbered list naming each repo as owner/name, ` +
      "and for each, why its change is safe on its own when merged in that order (for example, the api's new endpoint is backward compatible, so it can ship before the web app calls it). " +
      "Repos that don't depend on each other can merge in any order; say so. The Tickets' blockers between repos will follow this order.",
    "",
  ];
}

/** What a PM is told of work only a GitHub write could do, in the spec and in the Tickets: every sandbox's GitHub is read-only (ADR-0012). */
const NO_GITHUB_WRITES =
  `${GITHUB_IS_READ_ONLY} So neither a spec nor a Ticket may ask an agent for any of that, or for something that needs it first. ` +
  "New issues in a Ticket's own Target Repo are the one exception: its Implementer hands them to the factory, which files them once the owner approves and gives it their numbers. So follow-ups worth an issue can be part of a Ticket: say what each is about, and keep whatever needs their numbers, such as a document that lists them, in that same Ticket. " +
  "This is only about what the agents do themselves: a Ticket for code that calls GitHub is fine.";

/** What a PM is told of the Tickets it writes, whichever Run it writes them in: what no Ticket may ask for, Roles, risk, areas and touches. */
const TICKET_RULES: readonly string[] = [
  NO_GITHUB_WRITES,
  "Don't publish the Tickets yourself. Give each Ticket one or more Roles from: " + TICKET_ROLES.join(", ") + ".",
  `Rate each Ticket's risk (${TICKET_RISKS.join(", ")}): how much harm wrong work could do. High risk brings the security and doubt Lenses, and the privacy Lens when the Ticket touches data; other Tickets normally go to their Role Reviewers alone. So rate with that in mind: work on sign-in, permissions, secrets, personal data, payments or irreversible data changes is high.`,
  `Name the areas each Ticket touches, any of: ${TICKET_AREAS.join(", ")}. At high risk, data brings the privacy Lens, and in a repo whose Run Recipe names its docs, api and ui bring the docs Lens at any risk.`,
  "Name the paths each Ticket will touch in \"touches\": repo-relative paths or globs (* stays within a folder, ** crosses folders). " +
    "Tickets whose touches overlap are built one after another, in the order you list them, so they never conflict when they land; Tickets that touch nothing in common run side by side. " +
    `Always list these shared files when a Ticket edits them: ${SHARED_FILES.join(", ")}.`,
];

/** One Ticket as JSON; a multi-repo Order's also names its repo. */
function ticketShape(multiRepo: boolean): string {
  return `{"key": "T1", ${multiRepo ? '"repo": "owner/name", ' : ""}"title": "…", "body": "markdown: what to build and acceptance criteria", "roles": ["backend"], "risk": "low|medium|high", "areas": ["api"], "touches": ["src/cart/**", "CLAUDE.md"], "blockedBy": ["keys of earlier Tickets"]}.`;
}

/** How a Ticketing Run ends: with its Tickets, as JSON. */
function ticketFormat(order: OrderView): readonly string[] {
  const multiRepo = order.targetRepos.length > 1;
  const format = [...TICKET_RULES, "End with the Tickets as your final message: a JSON array in a ```json block, blockers first, where each Ticket is", ticketShape(multiRepo)];
  if (!multiRepo) return format;
  return [
    ...format,
    `This Order changes several repos: ${order.targetRepos.join(", ")}. Give each Ticket the one repo it changes in "repo"; a Ticket never changes two repos, so split work that spans them. ` +
      "Touches are paths in the Ticket's own repo. A Ticket may be blocked by a Ticket in another repo, which makes that repo merge first: " +
      `keep blockers between repos to the spec's ${MERGE_ORDER_HEADING}, all pointing one way, so no two repos wait on each other.`,
  ];
}

/** How often a Ticketing Run whose Tickets were refused is sent back to re-split them, before the Order is left in Ticketing for the owner. */
export const MAX_TICKET_RESPLITS = 2;

/** The prompt that sends a Ticketing Run back to re-split Tickets the factory refused. */
function resplitPrompt(reason: string): string {
  return [
    `The factory refused your Tickets: ${reason}`,
    "Re-split them so they pass, and end again with every Ticket, not only the changed ones, as a JSON array in a ```json block, in the same format as before.",
  ].join("\n");
}

/** The prompt that cuts an approved spec into Tickets. The Foreman, not the agent, publishes them. */
function ticketingPrompt(order: OrderView, spec: SpecView): string {
  return [
    skillPrompt("to-tickets", `the approved spec, Ticket ${ticketName(order, spec.ticketId)}: ${spec.title}`),
    "",
    "The approved spec:",
    spec.body,
    "",
    "The owner has already approved this spec, so don't quiz them about the breakdown.",
    ...ticketFormat(order),
  ].join("\n");
}

/** The prompt that cuts the owner's comment at the merge Gate into more Tickets for the Order. */
function feedbackTicketingPrompt(order: OrderView, comment: string, targetRepo?: string): string {
  const merged = order.targetRepos.filter((repo) => repoMerged(order, repo));
  return [
    skillPrompt("to-tickets", "the owner's feedback at the merge Gate"),
    "",
    targetRepo === undefined
      ? "The owner reviewed the Order's PR at the merge Gate and sent it back to Building, saying:"
      : `The owner reviewed ${targetRepo}'s PR at its merge Gate and sent ${targetRepo} back to Building, saying:`,
    comment,
    "",
    ...(targetRepo === undefined ? [] : [`Cut Tickets in ${targetRepo} only ("repo": "${targetRepo}"); the Order's other repos stay as they are.`, ""]),
    ...(merged.length > 0 ? [`Already merged into main, so no Ticket may change them: ${merged.join(", ")}.`, ""] : []),
    ...(order.spec ? ["The approved spec, for context:", order.spec.body, ""] : []),
    "The Tickets already built:",
    ...order.tickets.map((ticket) => `- ${ticketName(order, ticket.id)} ${ticket.title}`),
    "",
    "Cut only the new work the feedback asks for. Don't quiz the owner; they have said what they want.",
    ...ticketFormat(order),
  ].join("\n");
}

/** A multi-repo Order's Tickets may not change a repo that already merged into main at its Gate (#210). */
function mergedRepoRefusal(order: OrderView, tickets: readonly { readonly repo: string }[]): { readonly error: string } | undefined {
  const merged = tickets.find((ticket) => repoMerged(order, ticket.repo));
  if (merged === undefined) return undefined;
  return { error: `a Ticket changes ${merged.repo}, which already merged into main; cut Tickets only in ${openRepos(order).join(", ")}.` };
}

/** The Order's conversation as plain text, oldest first. */
function transcript(order: OrderView): string {
  return order.conversation
    .map((message) => {
      const lines = [`${message.author}: ${message.text}`.trimEnd()];
      for (const question of message.round?.questions ?? []) {
        const recommended = question.recommendedAnswer === undefined ? "" : ` (recommended: ${question.recommendedAnswer})`;
        lines.push(`  ${question.number}. ${question.question}${recommended}`);
      }
      return lines.join("\n");
    })
    .join("\n");
}

/**
 * The coordinator every Surface talks to: one command interface in, one event
 * stream out. All state and rules live behind it (ADR-0005).
 */
export interface Foreman {
  execute<C extends ForemanCommand>(command: C): Promise<CommandResult<C>>;
  subscribe(listener: (event: ForemanEvent) => void): Unsubscribe;
  /** The Orders that exist now, oldest first, so a Surface can render before the next event. */
  orders(): readonly OrderView[];
  /** Open Orders by phase and the Inbox count, as the "status?" summary shows them. */
  status(): FactoryStatus;
  /** Everything waiting on the owner now, oldest first. Resolved items leave it. */
  inbox(): readonly InboxItem[];
  /**
   * The latest resolved Inbox items, newest first, each with its resolution,
   * so a Surface can show what was decided and where. Held in memory only: a
   * restart starts it empty.
   */
  resolvedInbox(): readonly InboxItem[];
  /** Full-text search over the Brain and every Target Repo's glossary and ADRs, best hits first. It changes nothing. */
  search(query: string, options?: SearchOptions): Promise<readonly SearchHit[]>;
  /** The factory's Cost today, this month and all time, and whether new Runs are paused. */
  costs(): CostReport;
  /** The restart the owner asked for when idle (Drain), while it waits for the work in flight; undefined when none. */
  drain(): DrainView | undefined;
  /**
   * What a typed Target Repo would resolve to if an Order started on it now
   * (`owner/name`, or a Local repo's `local/…`), or why StartOrder would
   * refuse it: the same checks. It changes nothing: no clone, no refresh, no
   * repo created.
   */
  previewTargetRepo(input: string): Promise<TargetRepoChoice>;
  /**
   * The Target Repo's sandbox image as its page shows it: which image its
   * Runs start in (its own, the base image, or the base image by the owner's
   * choice), when it was built, whether a build log is kept, and whether it
   * is building or failed. It changes nothing; SandboxImageChanged says when to ask again.
   */
  sandboxImage(targetRepo: string): Promise<SandboxImageView>;
  /** The caps, the Run limit and the model per Role, as the owner last set them. */
  settings(): Settings;
  /**
   * The effective Diff check settings of each Target Repo the factory has
   * Orders on, by name: read now from each Run Recipe on its default branch,
   * as the next Implementer pass would get them. It changes nothing.
   */
  diffCheckSettings(): Promise<readonly TargetRepoDiffCheckSettings[]>;
  /**
   * Each connection (Claude for the factory, Slack) and its state, as the server last reported it with setConnectionState.
   * Held in memory only: the server works it out again at each start.
   */
  connections(): readonly ConnectionView[];
  /**
   * The owner's MCP connections for Factory Runs (ADR-0023), in the order
   * they were added: each one's URL, sign-in method, agent roles, Target
   * Repos and tools with their switches and review state, never a
   * credential. Checkpointed; changed only by the UI's MCP connection commands.
   */
  mcpConnections(): readonly McpConnectionView[];
  /**
   * Starts an OAuth MCP connection's Connect (ADR-0023): reads where to sign
   * in, registers the factory as a client where the server offers that, and
   * keeps an attempt (state, PKCE verifier) in memory. Not a command: only
   * the web's start route calls it, and sends the owner's browser to `url`
   * with the attempt's id in a cookie.
   */
  startMcpSignIn(input: { readonly name: string; readonly redirectUri: string }): Promise<McpSignInStart>;
  /**
   * The OAuth callback (ADR-0023): checks its own attempt (unknown, reused or
   * expired ones are refused), trades the code for a refresh token kept only
   * in the Keychain, and lists the tools. Only the web's callback route calls it.
   */
  finishMcpSignIn(input: { readonly attemptId: string | undefined; readonly query: URLSearchParams }): Promise<McpSignInFinish>;
  /**
   * Records a connection's state as the server's connectors found it, and
   * tells the Surfaces why (ConnectionChanged). Only the server calls it:
   * it is no command, so no Surface can set a connection's state. With
   * `onlyIfChanged`, a report that changes nothing records nothing.
   */
  setConnectionState(
    report: ConnectionReport,
    reason: ConnectionChangeReason,
    options?: { readonly onlyIfChanged?: boolean },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * A chat Surface refused someone other than the owner (README "Slack"):
   * opens an UnknownSender Inbox item, at most one per sender per day
   * (`opened` says whether this one did). Only a Surface calls it, with who
   * and where, never what they said: it is no command.
   */
  reportUnknownSender(sender: UnknownSender): Promise<UnknownSenderReport>;
  /**
   * The Skill Library in the Brain: what the owner has added, who each Skill
   * is for and whether it is enabled, and which Skills reach a Run. Only
   * the owner's Surfaces change it; no agent ever does.
   */
  readonly skills: SkillLibrary;
  /**
   * What the sandbox gateway's `/mcp/<name>` route asks of the Foreman
   * (ADR-0023): a working Run's access to one of its MCP connections, with
   * the server's credential for the gateway's client, and each call to
   * report. Only the server wires it to the gateway; no Surface gets it.
   */
  readonly mcpGateway: McpRunGateway;
  /**
   * Resolves once the Foreman has recovered from its last checkpoint after a
   * (re)start (ADR-0009). Commands sent before then wait for it.
   */
  ready(): Promise<void>;
}

/**
 * The Foreman as a chat Surface (Slack) gets it: the Skill Library
 * list-only, since only the owner changes it, on Factory settings. The types
 * keep a Surface from adding, removing or switching a Skill.
 */
export type SurfaceForeman = Omit<Foreman, "skills" | "mcpGateway"> & { readonly skills: Pick<SkillLibrary, "list"> };

export interface ForemanOptions {
  /** How often the reconcile loop runs on its own, besides after events. Defaults to a minute; 0 turns it off. */
  readonly reconcileEveryMs?: number;
  /** The most Ticket Runs working at once, across every Order. Defaults to 3. Same as `settings.maxConcurrentRuns`. */
  readonly maxConcurrentRuns?: number;
  /** The Settings the Foreman starts with; the rest are DEFAULT_SETTINGS. The owner can change them later. */
  readonly settings?: SettingsChange;
  /** How many times a Ticket's Reviewers may send its work back to the Implementer before the Ticket fails. Defaults to 3. */
  readonly maxReviewRounds?: number;
  /**
   * Gives no Ticket a Role Reviewer or a Lens: its work lands once its finish
   * check, Diff check and evidence map hold up. For a Benchmark's Foreman, to
   * measure what review is worth. Not a Setting, so a live factory can't be
   * switched this way.
   */
  readonly withoutReviewers?: true;
  /** How often the Supervisor assesses a working Run, and its observation limits. Whether it does is in Settings. */
  readonly supervisor?: SupervisorOptions;
  /** The owner's IANA time zone. Defaults to UTC; the server passes the host's (TZ). */
  readonly timeZone?: string;
  /**
   * Owner Settings saved in another checkpoint (the server keeps canned and
   * real agents' apart), with when the owner changed each: those newer than
   * this checkpoint's are taken as the owner's at recovery (`latestOwnerSettings`).
   */
  readonly carriedSettings?: CarriedSettings;
  /**
   * FACTORY_SANDBOX_IMAGE: the image every Run, finish check and test run
   * uses, whatever its Target Repo, instead of the ones the factory builds
   * (ADR-0018). The factory then builds no image.
   */
  readonly sandboxImage?: string;
  /**
   * Exits the process for launchd to start it again (KeepAlive), once a
   * drain finds nothing at work. Without it the factory can't restart
   * itself, and Drain is refused.
   */
  readonly exitForRestart?: () => void;
  /**
   * The factory's own GitHub repo (`owner/name`), from the `origin` of the
   * checkout it runs from: where the Retro's issues about the factory go
   * (ADR-0028). Without it the Retro isn't asked for any.
   */
  readonly factoryRepo?: string;
}

export const DEFAULT_MAX_CONCURRENT_RUNS = DEFAULT_SETTINGS.maxConcurrentRuns;

/** How often the reconcile loop runs on its own, besides after every event. */
export const DEFAULT_RECONCILE_EVERY_MS = 60_000;

export function createForeman(ports: ForemanPorts, options: ForemanOptions = {}): Foreman {
  const initial = applySettings(DEFAULT_SETTINGS, {
    ...options.settings,
    ...(options.maxConcurrentRuns !== undefined && { maxConcurrentRuns: options.maxConcurrentRuns }),
  });
  if ("error" in initial) throw new Error(`Invalid Foreman settings: ${initial.error}`);
  const listeners = new Set<(event: ForemanEvent) => void>();
  const orders = new Map<string, OrderView>();
  /** Which Order each Run works for. */
  const runOrders = new Map<string, string>();
  /** What each PM Run is for. */
  const pmSteps = new Map<string, PmStep>();
  /** The owner's merge Gate comment that each feedback Ticketing PM Run cuts into Tickets, and the repo it sent back (multi-repo). */
  const feedback = new Map<string, Feedback>();
  /**
   * The summary of each Ticket's latest finished Implementer pass, by Order and
   * Ticket, so a restart can take the pass's next step again when it was held
   * (see `resumeHeldSteps`).
   */
  const passSummaries = new Map<string, { readonly runId: string; readonly summary: string }>();
  /** Open Inbox items, oldest first. */
  const inbox = new Map<string, InboxItem>();
  /** The latest resolved Inbox items, newest first. */
  let resolvedInbox: readonly InboxItem[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  /** Every working Run is watched for stalls; one that stalls is stopped and fails like any other. */
  /** What every module of the Foreman shares (ForemanContext); each adds its own deps. */
  const context: ForemanContext = {
    now: () => now(),
    order: (orderId) => orders.get(orderId)!,
    save: (order) => save(order),
    serially,
    emit: (event) => emit(event),
    post: (order, message) => post(order, message),
    openInboxItem: (fields) => openInboxItemReturning(fields),
    closeInboxItem: (item, fields) => closeInboxItem(item, fields),
    inbox: () => [...inbox.values()],
  };

  const watchdog = new RunWatchdog(ports.clock, (runId) => serially(() => stallRun(runId)));

  /** Items that stop an Order and are still open a minute later are announced once (OrderBlocked). */
  const orderBlocked = createOrderBlockedNotices({
    clock: ports.clock,
    openItem: (itemId) => inbox.get(itemId),
    orderOf: (orderId) => orders.get(orderId),
    serially: (task) => serially(task),
    emit: (event) => emit(event),
  });

  /** A connection in trouble mid-Run is told in the Order's conversation once per connection. */
  const mcpTroubleNotices = createMcpTroubleNotices({
    post: async (order, text) => void (await post(order, { author: "Factory", text })),
  });

  /** Restart when idle: no new Run starts, and the factory exits once nothing is at work. */
  const drain = createDrain({
    now: () => now(),
    emit: (event) => emit(event),
    inFlight: () => ({
      runs: [...orders.values()].reduce((count, order) => count + order.runs.filter((run) => run.status === "Running").length, 0),
      localTests: mergeGate.imagesInUse().length + citedTestChecks.imagesInUse().length,
      imageBuilds: sandboxImages.buildsInFlight(),
    }),
    ...(options.exitForRestart !== undefined && { exitForRestart: options.exitForRestart }),
    resume: () => budget.releaseHeld(),
  });

  const budget = createBudget(
    {
      ...context,
      clock: () => ports.clock.now(),
      order: (orderId) => orders.get(orderId),
      stopRun: (runId) => ports.agentRunner.stopRun(runId),
      failRun,
      abandon,
      reconcile,
      // An Order's Runs wait while any of its Target Repos' images does.
      newRunsWait: (order) =>
        drain.newRunsWait() ??
        pauses.newRunsWait() ??
        (order === undefined ? sandboxImages.newRunsWait() : order.targetRepos.map((targetRepo) => sandboxImages.newRunsWait(targetRepo)).find((wait) => wait !== undefined)),
      prepareRun: async (order) => {
        for (const targetRepo of order.targetRepos) await sandboxImages.prepare(targetRepo);
      },
      settingsChanged: () => pauses.settingsChanged(),
      released: (order) => pauses.joinClaudeAccountHold(order),
    },
    initial.settings,
  );
  /** What each connection's state is. Never checkpointed: the server reports it at each start. */
  const connections = createConnections(context);
  /** Someone other than the owner tried a chat Surface: at most one Inbox item per sender per day. */
  const unknownSenders = createUnknownSenders({
    now: () => now(),
    inbox: () => [...inbox.values()],
    resolvedInbox: () => resolvedInbox,
    openInboxItem: (fields) => openInboxItem(fields),
    closeInboxItem: (item, fields) => closeInboxItem(item, fields),
  });
  /** The sandbox image each Run starts in: its Target Repo's, on the Base image, which every Run waits for (ADR-0018). */
  const sandboxImages = createSandboxImages({
    ...context,
    images: ports.sandboxImages,
    repoHost: ports.repoHost,
    ...(options.sandboxImage !== undefined && { override: options.sandboxImage }),
    resume: () => budget.releaseHeld(),
    later: (delayMs, task) => {
      ports.clock.setTimer(delayMs, () => serially(task));
    },
    imagesInUse: () => [
      ...[...orders.values()].flatMap((order) =>
        order.runs.flatMap((run) => ((run.status === "Running" || run.status === "WaitingOnOwner") && run.image !== undefined ? [run.image] : [])),
      ),
      ...mergeGate.imagesInUse(),
      ...citedTestChecks.imagesInUse(),
      ...readiness.imagesInUse(),
    ],
  });
  /** Coding Hours and the plan limit: factory-wide pauses on new Runs. */
  const pauses = createPauses({
    ...context,
    clock: () => ports.clock.now(),
    setTimer: (delayMs, task) => ports.clock.setTimer(delayMs, () => serially(task)),
    settings: () => budget.settings(),
    orders: () => [...orders.values()],
    updateInboxItem: (item) => updateInboxItem(item),
    abandon: (order, from) => abandon(order, from),
    resume: () => budget.releaseHeld(),
  });

  /**
   * Commands and Run events change state one at a time, in arrival order, so
   * each event's view follows from the one before it.
   */
  function serially<T>(task: () => Promise<T>): Promise<T> {
    // After each step the state is checkpointed, so a restart picks up from the last finished one.
    const result = queue.then(async () => {
      try {
        return await task();
      } finally {
        await checkpoint();
        // Once a drain finds nothing at work, the factory exits, its state saved just above.
        await drain.settle();
      }
    });
    queue = result.catch(() => {});
    return result;
  }

  /** False until recovery read the last checkpoint, so an empty Foreman never overwrites it. */
  let checkpointing = false;
  let lastCheckpoint: string | undefined;

  /** Replaces the checkpoint with the state as it is now, if it changed (ADR-0009). */
  async function checkpoint(): Promise<void> {
    if (!checkpointing) return;
    const state: Omit<Checkpoint, "savedAt"> = {
      version: CHECKPOINT_VERSION,
      orders: [...orders.values()],
      inbox: [...inbox.values()],
      pmSteps: [...pmSteps].map(([runId, step]) => {
        const given = feedback.get(runId);
        return [runId, given === undefined ? step : { feedback: given.comment, ...(given.targetRepo !== undefined && { targetRepo: given.targetRepo }) }] as const;
      }),
      budget: budget.snapshot(),
      pauses: pauses.snapshot(),
      reviews: reviews.snapshot(),
      mergeGate: mergeGate.snapshot(),
      retro: retro.snapshot(),
      onboarding: onboarding.snapshot(),
      // Only a Ticket still being worked can have a step to take again.
      passSummaries: [...passSummaries].filter(([ticketKey]) => {
        // `<order id>#<ticket id>`; a Ticket of another repo's id has a # of its own.
        const at = ticketKey.indexOf("#");
        const state = orders.get(ticketKey.slice(0, at))?.tickets.find((ticket) => ticket.id === ticketKey.slice(at + 1))?.state;
        return state === "Running" || state === "InReview";
      }),
      deletedOrders: orderDeletion.snapshot(),
      sandboxImages: sandboxImages.snapshot(),
      orderBlocked: orderBlocked.snapshot(),
      factoryMcpConnections: mcpConnections.snapshot(),
      mcpTroubleNotices: mcpTroubleNotices.snapshot(),
      readiness: readiness.snapshot(),
    };
    const text = JSON.stringify(state);
    if (text === lastCheckpoint) return;
    try {
      await ports.stateStore.save({ ...state, savedAt: now() });
      lastCheckpoint = text;
    } catch (error) {
      console.error("Foreman could not save its checkpoint", error);
    }
  }

  const now = () => ports.clock.now().toISOString();
  /** The owner's MCP connections for Factory Runs (ADR-0023): checkpointed; their tokens only in the Keychain. */
  const mcpConnections = createMcpConnections({
    transport: ports.mcpTransport,
    secrets: ports.connectionSecrets,
    now,
    serially: (task) => serially(task),
    emit: (event) => emit(event),
  });
  /** The Brain as the Foreman writes it: a closed Dossier never changes, and the Skill Library is the owner's alone. */
  const brain = guardForemanWrites(ports.brainStore);
  const brainChanges = createBrainChanges({
    brain,
    now,
    orders: () => orders.values(),
    post: (order, message) => post(order, message),
    openInboxItem: (fields) => openInboxItem(fields),
    inboxItems: () => [...inbox.values(), ...resolvedInbox],
    prepareIssue: (order, run, proposal) => factoryIssues.prepare(order, run, proposal),
    keepForDossier(orderId, section) {
      const order = orders.get(orderId)!;
      // A section proposed again under the same heading replaces the earlier one, e.g. after the owner sent the spec back.
      const others = (order.earlyDossierSections ?? []).filter((kept) => kept.heading !== section.heading);
      save({ ...order, earlyDossierSections: [...others, section] });
    },
  });
  /** The Retro's issues for the factory's own repo, which the owner approves (ADR-0028). */
  const factoryIssues = createFactoryIssues({
    ...context,
    factoryRepo: options.factoryRepo,
    trackerOf: (repo) => ports.trackerFor?.(repo) ?? ports.tracker,
    brain,
    markIssue: (lessonId, url) => brainChanges.markIssue(lessonId, url),
    inboxItems: () => [...inbox.values(), ...resolvedInbox],
    updateInboxItem: (item) => updateInboxItem(item),
  });
  const search = createKnowledgeSearch({
    brain,
    repoDocs: ports.repoDocs,
    targetRepos: () => [...orders.values()].map((order) => order.targetRepo),
    now: () => ports.clock.now().getTime(),
    hidden: (path) => orderDeletion.isHidden(path),
  });

  async function emit(event: ForemanEvent): Promise<void> {
    await ports.eventLog.append(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken Surface must not stop the Foreman or the other Surfaces.
        console.error("Foreman event listener failed", error);
      }
    }
  }

  /** Stores the Order, with its Cost rolled up from its Runs, as every Surface will see it. */
  function save(order: OrderView): OrderView {
    const rolledUp = withCostRollup(order);
    orders.set(order.id, rolledUp);
    watchdog.sync(rolledUp.runs);
    supervision.sync(rolledUp.runs);
    return rolledUp;
  }

  /** Starts a PM Run for the Order. Returns the Order with the Run, or undefined if it couldn't start. */
  async function startPmRun(order: OrderView, step: PmStep, prompt: string): Promise<OrderView | undefined> {
    // A multi-repo Order's PM works in its first repo and reads the others, so its questions and its split see every side.
    const readOnlyRepos = otherTargetRepos(order, order.targetRepo);
    const started =
      readOnlyRepos.length === 0
        ? await launchRun(order, { role: PM_ROLE, prompt }, {}, "pm", step)
        : await launchRun(order, { role: PM_ROLE, prompt: `${prompt}\n\n${readOnlyReposNote(order, order.targetRepo, readOnlyRepos)}`, readOnlyRepos }, {}, "pm", step);
    if (started) pmSteps.set(started.runs.at(-1)!.id, step);
    return started;
  }

  /** Starts a Run for one of the Order's phases. Returns the Order with the Run last, or undefined if it couldn't start. */
  async function startPhaseRun(order: OrderView, role: string, prompt: string, targetRepo?: string): Promise<OrderView | undefined> {
    // A phase Run other than the PM's (Onboarding's) builds, so it runs on the implementer model.
    return launchRun(order, { role, prompt, ...(targetRepo !== undefined && { targetRepo }) }, {}, role === PM_ROLE ? "pm" : "implementer");
  }

  /**
   * Starts a Run for the Order, on the model `modelRole` runs on and with the
   * per-Run budget from Settings, and records it, with `view`'s fields, last
   * on the Order. Undefined if it couldn't start. Callers decide whether the
   * Order may start Runs (`budget.startWhenAllowed`, `budget.mayStartRuns`).
   */
  async function launchRun(
    order: OrderView,
    request: Omit<RunRequest, "orderId" | "model" | "budgetUsd" | "image">,
    view: Partial<RunView>,
    modelRole: ModelRole,
    pmStep?: PmStep,
  ): Promise<OrderView | undefined> {
    let runId: string;
    // Every Run reads the Brain lessons aimed at it, and no others.
    const ticket = request.ticketId === undefined ? undefined : order.tickets.find((candidate) => candidate.id === request.ticketId);
    const reader = lessonReader({ ...view, role: request.role }, ticket);
    // Except a Second-vendor Reviewer: what it reads goes to another company, which the owner allowed for the repo's code, not for the Brain.
    const isSecondVendor = request.secondVendor !== undefined;
    const lessons = isSecondVendor ? [] : selectLessons(await readBrainLessons(ports.brainStore), reader);
    // And the enabled Skills from the Skill Library aimed at it, the same way, at the versions they have now: available, never in its prompt.
    const delivered = isSecondVendor ? [] : await deliveredSkills(reader.audiences);
    if (delivered instanceof Error) return unreadableLibrary(order, request.role, view, delivered);
    // A Ticket's Runs work in its Target Repo; the Order's other Runs in its first, unless they name another (an Onboarding Run's).
    const targetRepo = request.targetRepo ?? ticketRepo(order, request.ticketId);
    // Chosen just before it starts; a Run that is working keeps the image it started in.
    const image = await sandboxImages.imageForRun(targetRepo);
    if (image === undefined) return withoutImage(order, targetRepo, request.role, view);
    // The MCP connections it may use as it starts (ADR-0023): named in its prompt and its --mcp-config; the gateway asks again on every call.
    const mcp = isSecondVendor ? [] : mcpAccessOf(order, { role: request.role, ...(request.ticketId !== undefined && { ticketId: request.ticketId }), ...pick(view) }, pmStep);
    const mcpSection = mcpPromptSection(mcp);
    // A Run on the Order's work may start from a branch that changed the repo's packages; the PM's reads the default branch, as the image does.
    const sync = request.ticketId !== undefined || request.role === VERIFIER_ROLE ? await syncOf(targetRepo) : undefined;
    try {
      ({ runId } = await ports.agentRunner.startRun(
        {
          ...request,
          prompt: withLessons(mcpSection === undefined ? request.prompt : `${request.prompt}\n\n${mcpSection}`, lessons),
          orderId: order.id,
          targetRepo,
          image,
          ...budget.runLimits(modelRole),
          ...(request.secondVendor !== undefined && { model: request.secondVendor.model }),
          ...(delivered.length > 0 && { skills: delivered }),
          ...(mcp.length > 0 && { mcpConnections: mcp.map((connection) => connection.name) }),
          ...(sync !== undefined && { sync }),
        },
        (event) => serially(() => onRunEvent(event)),
      ));
    } catch (error) {
      // Retry policy comes with the reconcile loop.
      console.error(`Foreman could not start a ${request.role} Run`, error);
      return undefined;
    }
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    const versions = delivered.map(({ name, version }) => ({ name, version }));
    return save({
      ...current,
      runs: [
        ...current.runs,
        {
          ...view,
          id: runId,
          role: request.role,
          status: "Running",
          startedAt: now(),
          image,
          ...(versions.length > 0 && { skills: versions }),
          ...(mcp.length > 0 && { mcpConnections: runMcpConnections(mcp) }),
          // A Run started for one of the Order's repos without a Ticket (Onboarding) has its Cost counted under that repo.
          // Not a Verifier's: it works in one repo but checks the whole Order (#212).
          ...(request.ticketId === undefined && request.targetRepo !== undefined && request.role !== VERIFIER_ROLE && { targetRepo: request.targetRepo }),
          ...(request.role === VERIFIER_ROLE && request.targetRepo !== undefined && { worksIn: request.targetRepo }),
        },
      ],
    });
  }

  /** The repo's Sync step, from its Run Recipe on the default branch, so no branch can change what runs. A recipe that can't be read gives none: the Run starts all the same. */
  async function syncOf(targetRepo: string): Promise<SyncStep | undefined> {
    try {
      const recipe = await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
      return recipe === undefined ? undefined : syncStep(recipe);
    } catch (error) {
      console.error(`Foreman could not read ${targetRepo}'s Run Recipe for its Sync step`, error);
      return undefined;
    }
  }

  /**
   * The one place a Run's MCP access is worked out (ADR-0023): the
   * connections that tick its agent role and serve its Ticket's repo (a PM
   * or Onboarding Run: one of its Order's Target Repos), with their tools not
   * Off; the grilling PM's all Ask. A runner whose agents reach no
   * connection (pretend, canned) gets none, and so do the Verifier, the
   * Retro and the Changelog Runs.
   */
  function mcpAccessOf(order: OrderView, run: McpRunSubject, pmStep: PmStep | undefined): McpConnectionAccess[] {
    if (ports.agentRunner.reachesMcpConnections !== true) return [];
    const role = mcpAgentRoleOf(run);
    if (role === undefined) return [];
    const access = mcpConnections.access(role, mcpReposOf(order, run));
    return role === "pm" && pmStep === "grilling" ? everyCallAsks(access) : access;
  }

  /** The working Run, and its Order, the gateway asks about; none for a Run that isn't working. */
  function workingRun(runId: string): { order: OrderView; run: RunView } | undefined {
    const orderId = runOrders.get(runId);
    const order = orderId === undefined ? undefined : orders.get(orderId);
    const run = order?.runs.find((candidate) => candidate.id === runId);
    return order !== undefined && run?.status === "Running" ? { order, run } : undefined;
  }

  /** The sandbox gateway's questions about Runs' MCP connections, and its reports of their calls. */
  const mcpGateway: McpRunGateway = {
    connection(runId, name) {
      const working = workingRun(runId);
      if (working === undefined) return undefined;
      const access = mcpAccessOf(working.order, working.run, pmSteps.get(runId)).find((connection) => connection.name === name);
      const url = access === undefined ? undefined : mcpConnections.server(name)?.url;
      if (access === undefined || url === undefined) return undefined;
      return {
        tools: access.tools,
        url,
        useServer: (run) => runUseServer(runId, name, run),
      };
    },
    report(call) {
      return serially(() => mcpCallReported(call));
    },
    ask(call) {
      return serially(() => mcpAsks.ask(call));
    },
  };

  /**
   * The connection's server, signed in, for a call or listing of the Run's:
   * the module puts any trouble on the card; the Run's Order hears of it
   * once. The Run carries on. Outside the queue (it enters it itself).
   */
  async function runUseServer<T extends { readonly ok: boolean }>(
    runId: string,
    name: string,
    run: (server: McpServerAccess) => Promise<T | McpServerRefused>,
  ): Promise<T | McpServerRefused> {
    const result = await mcpConnections.useServer(name, run);
    const refused = result as { readonly ok: boolean; readonly refusal?: McpRefusal };
    if (!refused.ok && refused.refusal !== undefined) await serially(() => mcpTroubled(runId, name, refused.refusal!));
    return result;
  }

  /** A working Run found its connection `name` in trouble: its Order is told, once per connection. */
  async function mcpTroubled(runId: string, name: string, refusal: McpRefusal): Promise<void> {
    const working = workingRun(runId);
    if (working !== undefined) await mcpTroubleNotices.troubled(working.order, name, refusal);
  }

  /** Ask calls (ADR-0023): Ask items, the Runs waiting on them, and the owner's decisions. */
  const mcpAsks = createMcpAsks({
    ...context,
    ports,
    runOf: (runId) => {
      const order = orders.get(runOrders.get(runId) ?? "");
      const run = order?.runs.find((candidate) => candidate.id === runId);
      return order === undefined || run === undefined ? undefined : { order, run };
    },
    access: (order, run) => mcpAccessOf(order, run, pmSteps.get(run.id)),
    serverUrl: (name) => mcpConnections.server(name)?.url,
    useServer: (runId, name, run) => runUseServer(runId, name, run),
    recordCall: (runId, call) => recordMcpCall({ ...call, runId }),
    failRun: (runId, reason) => failRun(runId, reason),
    reconcile: () => reconcile(),
  });

  /**
   * A Run's MCP call, as the gateway reported it: in its activity, and kept
   * on its view, whatever the Run's status. The runner leaves MCP calls out
   * of the activity it reports, so this is the only record of a call, and
   * one that reached the server may finish after its Run stopped working
   * (a parallel Ask call held it). Only a working Run's stall timer restarts.
   */
  async function mcpCallReported(call: McpCallReport): Promise<void> {
    if (workingRun(call.runId) !== undefined) watchdog.touch(call.runId);
    await recordMcpCall(call);
  }

  /** A Run's MCP call in its activity, and kept on its view, whatever the Run's status (an Ask call's decision comes while it waits). */
  async function recordMcpCall(call: McpCallReport): Promise<void> {
    const order = orders.get(runOrders.get(call.runId) ?? "");
    const run = order?.runs.find((candidate) => candidate.id === call.runId);
    if (order === undefined || run === undefined) return;
    const at = now();
    const outcome = {
      connection: call.connection,
      tool: call.tool,
      args: shortMcpArgs(call.args),
      outcome: call.outcome,
      ...(call.reason !== undefined && { reason: call.reason }),
    };
    const calls = [...(run.mcpCalls ?? []), { ...outcome, at }].slice(-MCP_CALLS_KEPT);
    const progressed = save(withRun(order, run.id, { ...withActivity(run, { kind: "mcpCall", ...outcome }, at), mcpCalls: calls }));
    await emit({ type: "RunProgressed", at, order: progressed, runId: run.id });
  }

  /** The library Skills a Run of these audiences gets, with their files, or why the Skill Library couldn't be read. Never throws. */
  async function deliveredSkills(audiences: readonly string[]): Promise<readonly DeliveredSkill[] | Error> {
    try {
      return await skills.deliver({ audiences });
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  /**
   * A Run never starts without its Skills: when the Skill Library can't be
   * read, the Run is recorded as started and then fails, saying why, just as
   * the runner fails a Run whose sandbox didn't load them. Its failure is a
   * Run event of its own, so whatever started the Run finishes first.
   */
  function unreadableLibrary(order: OrderView, role: string, view: Partial<RunView>, error: Error): OrderView {
    const runId = randomUUID();
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    const reason = `Couldn't read the Skill Library: ${errorText(error)}`;
    void serially(() => onRunEvent({ type: "RunFailed", runId, reason })).catch((failure: unknown) => console.error(`Foreman could not fail the ${role} Run ${runId}`, failure));
    return save({ ...current, runs: [...current.runs, { ...view, id: runId, role, status: "Running", startedAt: now() }] });
  }

  /**
   * A Run that reached its start with no image to start in (every Run waits
   * for one, so only a start that didn't): recorded as started, then failed
   * as its sandbox failing to start would, which isn't a failed attempt and
   * starts it again after a backoff.
   */
  function withoutImage(order: OrderView, targetRepo: string, role: string, view: Partial<RunView>): OrderView {
    const runId = randomUUID();
    runOrders.set(runId, order.id);
    const current = orders.get(order.id)!;
    const reason = sandboxImages.noImageReason(targetRepo);
    // Its repo's image is being built, or waited for: not even a sandbox that failed, so it never counts toward the slot's limit.
    const waited = sandboxImages.newRunsWait(targetRepo) !== undefined;
    void serially(() => onRunEvent({ type: "RunFailed", runId, reason, sandbox: true })).catch((failure: unknown) =>
      console.error(`Foreman could not fail the ${role} Run ${runId}`, failure),
    );
    return save({ ...current, runs: [...current.runs, { ...view, id: runId, role, status: "Running", startedAt: now(), ...(waited && { waitedForImage: true }) }] });
  }

  /** Moves the Order to Grilling with a new grilling PM Run. The Order stays where it was if the Run can't start. */
  async function startGrilling(order: OrderView, prompt: string): Promise<void> {
    const started = await startPmRun(order, "grilling", prompt);
    if (!started) return;
    const { specRejection: _, ...rest } = started;
    const grilling = save({ ...rest, phase: "Grilling" });
    const at = now();
    await emit({ type: "OrderPhaseChanged", at, order: grilling });
    await emit({ type: "RunStarted", at, order: grilling, runId: grilling.runs.at(-1)!.id });
  }

  /**
   * Grilling is over. Its Holdout Scenarios are kept, then a small Order's
   * plan is taken out: neither is ever said. A plan that can be used goes to
   * the spec Gate; without one, a to-spec Run writes the spec.
   */
  async function finishGrilling(order: OrderView, runId: string, summary: string): Promise<void> {
    const hidden = await holdout.scenariosToHide(order, summary);
    const { order: kept, rest: said } = await holdout.keepScenarios(order, summary);
    const { rest, written } = takeSmallOrderPlan(said);
    const finished = rest === "" ? kept : await post(kept, { author: "PM", text: rest });
    await emit({ type: "RunFinished", at: now(), order: finished, runId });
    if (written !== undefined) {
      const read = readSmallOrderPlan(finished, written, said, hidden);
      if ("plan" in read) {
        await specGate.publish(finished, read.plan.spec, read.plan.ticket);
        return;
      }
      await post(finished, { author: "Factory", text: `The PM planned this as a small Order, but its plan can't be used: ${read.refused} The Order is planned in full instead.` });
    }
    await budget.startWhenAllowed(orders.get(order.id)!, () => startSpec(orders.get(order.id)!));
  }

  /** Grilling is over without a small Order's plan: a PM Run writes the spec from its transcript. */
  async function startSpec(order: OrderView): Promise<void> {
    const started = await startPmRun(order, "spec", specPrompt(order));
    if (started) await emit({ type: "RunStarted", at: now(), order: started, runId: started.runs.at(-1)!.id });
  }

  /** The spec is approved: a PM Run cuts it into Tickets. */
  async function startTicketing(order: OrderView, spec: SpecView): Promise<void> {
    const started = await startPmRun(order, "tickets", ticketingPrompt(order, spec));
    if (started) await emit({ type: "RunStarted", at: now(), order: started, runId: started.runs.at(-1)!.id });
  }

  /**
   * The approved spec becomes Tickets. A small Order's one Ticket was approved
   * with it: publishing that starts no Run, so nothing holds it. Any other
   * spec is cut by a PM Run, once the Order may start Runs.
   */
  async function ticketApprovedSpec(order: OrderView): Promise<void> {
    if (order.smallOrderPlan !== undefined) return publishPlannedTicket(order.id);
    const { spec } = order;
    if (spec !== undefined) await budget.startWhenAllowed(order, () => startTicketing(orders.get(order.id)!, spec));
  }

  /** The owner rejected the spec at its Gate: grilling carries on from their comment, once the Order may start Runs. */
  async function regrillRejected(order: OrderView): Promise<void> {
    const { spec, specRejection } = order;
    if (spec === undefined || specRejection === undefined) return;
    await budget.startWhenAllowed(order, () => startGrilling(orders.get(order.id)!, grillingPrompt(order, { comment: specRejection.comment, spec })));
  }

  const specGate = createSpecGate({
    ...context,
    trackerOf: (order) => trackerOf(order),
    writeDossier: (order, spec, approval) => writeDossier(order, spec, approval),
    startTicketing: (order) => ticketApprovedSpec(order),
    estimateCap: (order) => orderCapEstimate(orders.values(), order.targetRepos, budget.settings().orderCapUsd),
    approveBudget: (order, estimate, capUsd, from) => budget.approveSpec(order, estimate, capUsd, from),
    regrill: (order) => regrillRejected(order),
  });

  async function openInboxItem(fields: NewInboxItem): Promise<void> {
    await openInboxItemReturning(fields);
  }

  async function openInboxItemReturning(fields: NewInboxItem): Promise<InboxItem> {
    const at = now();
    const item = { id: randomUUID(), openedAt: at, ...fields } as InboxItem;
    inbox.set(item.id, item);
    const order = item.orderId === undefined ? undefined : orders.get(item.orderId);
    await emit({ type: "InboxItemOpened", at, item, ...(order && { order }) });
    orderBlocked.opened(item);
    return item;
  }

  async function closeInboxItem<F extends Omit<InboxResolution, "at">>(item: InboxItem, fields: F): Promise<F & { readonly at: string }> {
    const at = now();
    inbox.delete(item.id);
    orderBlocked.resolved(item.id);
    const order = item.orderId === undefined ? undefined : orders.get(item.orderId);
    const resolution = { ...fields, at };
    resolvedInbox = withRecentlyResolved(resolvedInbox, { ...item, resolution });
    await emit({ type: "InboxItemResolved", at, item: { ...item, resolution }, ...(order && { order }) });
    if (fields.outcome === "Approved" && isDeliveredItem(item)) await forgetDelivered(item);
    return resolution;
  }

  /**
   * A Delivered branch's item closed as merged or Done: the host forgets the
   * commit it delivered (Reject already did, deleting the branch). The branch
   * itself stays the owner's.
   */
  async function forgetDelivered(item: DeliveredItem): Promise<void> {
    const targetRepo = deliveredTargetRepo(item, (orderId) => orders.get(orderId)!.targetRepo);
    try {
      await ports.repoHost.forgetPullRequest(targetRepo, item.pullRequest.number);
    } catch (error) {
      console.error(`Foreman could not forget the delivered ${item.pullRequest.number} in ${targetRepo}`, error);
    }
  }

  /** An open item changed while it waits, e.g. its merge Gate's local tests ended: every Surface shows its newer self. */
  async function updateInboxItem(item: InboxItem): Promise<void> {
    if (!inbox.has(item.id)) return;
    inbox.set(item.id, item);
    const order = item.orderId === undefined ? undefined : orders.get(item.orderId);
    await emit({ type: "InboxItemUpdated", at: now(), item, ...(order && { order }) });
  }

  const skills = createSkillLibrary({ brain: ports.brainStore, source: ports.skillSource, now: () => ports.clock.now() });
  /**
   * The Order's Target Repo `targetRepo`'s tracker, where the issues of that
   * repo's Tickets live, as the Order names them (ticket-ids.ts: `owner/name#n`
   * for a repo other than its first).
   */
  const repoTracker = (order: Pick<OrderView, "targetRepo">, targetRepo: string): Tracker =>
    orderTracker(order, targetRepo, ports.trackerFor?.(targetRepo) ?? ports.tracker);
  /** Where an Order's spec lives: its first Target Repo's tracker. */
  const trackerOf = (order: { readonly targetRepo: string }): Tracker => repoTracker(order, order.targetRepo);
  /** Where the Order's Ticket `ticketId` lives: its own Target Repo's tracker (`ticketRepo`). */
  const ticketTracker = (order: OrderView, ticketId: string): Tracker => repoTracker(order, ticketRepo(order, ticketId));

  const finishChecks = createFinishChecks({ ...context, ports, ticketTracker });

  const lensRouting = createLensRouting({ repoHost: ports.repoHost, repo: ports.repo, ticketTracker, changeTicket });

  /** Starts a read-only Reviewer Run of a Ticket's current attempt, on the reviewer model. Returns its Run's id, or undefined. */
  function startReviewerRun(order: OrderView, request: Omit<RunRequest, "orderId" | "targetRepo" | "model" | "budgetUsd" | "image">, view: Partial<RunView>) {
    return startTicketPass(order, { ...request, readOnly: true }, view, undefined);
  }

  /**
   * Starts another Implementer pass of `tracked`'s current attempt for this
   * reason, on the implementer model, put together like the first
   * (`implementerPassRequest`, `implementerPassPrompt`), with the dev secrets,
   * the finish check and the Diff check: every Implementer pass is
   * Diff-checked (ADR-0014), so the Ticket isn't optional. Returns its Run's id, or undefined.
   */
  async function startImplementerPass(order: OrderView, tracked: Ticket, pass: ImplementerPass): Promise<string | undefined> {
    const { roles } = order.tickets.find((candidate) => candidate.id === tracked.id)!;
    const request = await readingOtherRepos(
      order,
      ticketRepo(order, tracked.id),
      implementerPassRequest(roles, tracked.id, await implementerPassPrompt(order, tracked, roles, pass), order.integrationBranch),
    );
    // A conflict pass starts with the Integration Branch's merge in progress (see landing.ts).
    const conflict = pass.conflict;
    return startTicketPass(
      order,
      { ...request, ...(conflict !== undefined && { mergeAtStart: conflict.integrationBranch }) },
      { role: request.role, ticketId: tracked.id, ...(conflict !== undefined && { conflicts: conflict.paths, conflictsWith: conflict.tickets.map((other) => other.id) }) },
      tracked,
    );
  }

  /**
   * An Implementer pass of a multi-repo Order, given read-only copies of the
   * Order's other repos' Integration Branches, pinned where they stand as it
   * starts, and told where they are. A one-repo Order's pass is as it was.
   */
  async function readingOtherRepos<Request extends { readonly prompt: string }>(order: OrderView, ownRepo: string, request: Request): Promise<Request> {
    if (order.targetRepos.length < 2) return request;
    const readOnlyRepos = await otherIntegrationBranches(order, ownRepo, (repo, branch) => ports.repo.tip(repo, branch));
    return { ...request, prompt: `${request.prompt}\n\n${readOnlyReposNote(order, ownRepo, readOnlyRepos)}`, readOnlyRepos };
  }

  /**
   * Every Implementer pass's prompt, first or later: its Roles' skill packs
   * less the Role-pack Built-in skills the owner disabled now. A library that
   * can't be read disables none.
   */
  async function implementerPassPrompt(order: OrderView, ticket: Ticket, roles: readonly string[], pass: ImplementerPass = {}): Promise<string> {
    let disabled: ReadonlySet<string> = new Set();
    try {
      disabled = await skills.disabledBuiltIns();
    } catch (error) {
      console.error("Foreman could not read which Built-in skills are disabled; the Implementer gets its full Role packs", error);
    }
    const asked = issuesSoFar(order.tickets.find((candidate) => candidate.id === ticket.id)?.issues);
    return [implementerPrompt(ticket, roles, pass, disabled, ticketName(order, ticket.id)), ...(asked === undefined ? [] : [asked])].join("\n\n");
  }

  /** A later Run of a Ticket's current attempt: an Implementer pass of `implementing`, or a read-only Reviewer when none. */
  async function startTicketPass(
    order: OrderView,
    request: Omit<RunRequest, "orderId" | "targetRepo" | "model" | "budgetUsd" | "image">,
    view: Partial<RunView>,
    implementing: Ticket | undefined,
  ): Promise<string | undefined> {
    const attempt = request.ticketId === undefined ? undefined : latestAttempt(order, request.ticketId);
    const implementer = implementing !== undefined;
    const secrets = implementer ? await runSecrets.devValues(order, ticketRepo(order, request.ticketId)) : {};
    const finishCheck = implementer ? await finishChecks.plan(order, request.ticketId) : undefined;
    const diffCheck = implementer ? await diffChecks.forPass(order, implementing) : undefined;
    const started = await launchRun(
      orders.get(order.id)!,
      {
        ...request,
        ...(Object.keys(secrets).length > 0 && { secrets }),
        ...(finishCheck?.request && { finishCheck: finishCheck.request }),
        ...(diffCheck !== undefined && { diffCheck: diffCheck.rules }),
        ...(implementing !== undefined && { criteriaCount: acceptanceCriteria(implementing.body).length }),
      },
      {
        ...view,
        ...(attempt !== undefined && attempt > 0 && { attempt }),
        ...(diffCheck?.problem !== undefined && { diffCheckProblem: diffCheck.problem }),
      },
      implementer ? "implementer" : "reviewer",
    );
    if (!started) return undefined;
    const runId = started.runs.at(-1)!.id;
    await emit({ type: "RunStarted", at: now(), order: started, runId });
    if (finishCheck) await finishChecks.started(orders.get(order.id)!, runId, finishCheck);
    return runId;
  }

  const reviews = createReviews({
    ...context,
    ticketTracker,
    lensesFor: (order, ticketId, implementerRunId) => lensRouting.lensesFor(order, ticketId, implementerRunId),
    secondVendorFor: (ticket) =>
      secondVendorPlan(
        ticket,
        budget.settings().secondVendor,
        ports.agentRunner.secondVendorProblem === undefined ? "this factory's agent runner has no second vendor" : ports.agentRunner.secondVendorProblem(),
      ),
    maxRounds: options.maxReviewRounds ?? DEFAULT_MAX_REVIEW_ROUNDS,
    withoutReviewers: options.withoutReviewers === true,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    startReviewer: startReviewerRun,
    startPass: startImplementerPass,
    changeTicket,
    failRun,
    land: (order, ticketId, implementerRunId, branch, summary) => landing.land(order, ticketId, implementerRunId, branch, summary),
  });

  const landing = createLanding({
    ...context,
    repo: ports.repo,
    ticketTracker,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    startPass: startImplementerPass,
    changeTicket,
    failRun,
    complete: completeTicket,
  });

  const evidenceChecks = createEvidenceChecks({
    ...context,
    repo: ports.repo,
    ticketTracker,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    startPass: startImplementerPass,
    changeTicket,
    failRun,
  });

  const citedTestChecks = createCitedTestChecks({
    ...context,
    ports,
    testImage: (targetRepo) => sandboxImages.testImage(targetRepo),
    changeTicket,
  });

  const diffChecks = createDiffChecks({
    ...context,
    repoHost: ports.repoHost,
    ticketTracker,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    startPass: startImplementerPass,
    changeTicket,
    failRun,
    // A clean pass goes on: its evidence map is checked, then its Reviewers start.
    async clean(order, runId, ticketId, branch, summary, again) {
      const proven = await evidenceChecks.implementerFinished(order, runId, ticketId, summary, again);
      if (proven === undefined) return;
      const choices = choicesIn(proven);
      if (choices !== undefined) await changeTicket(orders.get(order.id)!, ticketId, { choices });
      // Reviewers see the work as it would land: refreshed on the Integration Branch, or a conflict pass first.
      if (!(await landing.beforeReview(orders.get(order.id)!, ticketId, runId, branch))) return;
      // Whether the cited tests failed before the change is known before the Reviewers start; it never holds the work back.
      await citedTestChecks.beforeReview(orders.get(order.id)!, runId, ticketId, branch, () =>
        reviews.implementerFinished(orders.get(order.id)!, runId, ticketId, branch, proven),
      );
    },
  });

  const sandboxFailures = createSandboxFailures({
    ...context,
    clock: ports.clock,
    changeTicket,
    failRun,
    endReview,
    retryTicket,
    retryReviewer: (orderId, ticketId, failedRunId) => reviews.retryReviewer(orderId, ticketId, failedRunId),
    reconcile,
    startAgain: startOrderRunAgain,
  });

  /** Starts the work of a Run of no Ticket again, unless its Order moved on. */
  async function startOrderRunAgain(orderId: string, run: RunView): Promise<void> {
    const order = orders.get(orderId);
    if (!order || order.phase === "Abandoned" || order.phase === "Closed") return;
    if (onboarding.owns(run.id) && order.phase !== "Onboarding") return;
    await startWorkAgain(orderId, run);
  }

  const sandboxGateway = createSandboxGateway({
    ...context,
    changeTicket,
    failRun,
    endReview,
    retryTicket,
    retryReviewer: (orderId, ticketId, failedRunId) => reviews.retryReviewer(orderId, ticketId, failedRunId),
    startAgain: startOrderRunAgain,
  });

  const onboarding = createOnboarding({
    ...context,
    ports,
    order: (id) => orders.get(id),
    orders: () => [...orders.values()],
    startRun: startPhaseRun,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    // An Order onboarding a repo the owner added during grilling carries on its grilling from the transcript.
    startGrilling: (order) =>
      goOnToGrilling(order, order.conversation.some((message) => message.round) ? grillingWithAddedRepoPrompt(order, order.targetRepos.at(-1)!) : grillingPrompt(order)),
    sandboxBase: () => sandboxImages.buildBase(),
    testsPassed: (proven) => readiness.remember(proven, "tests"),
    updateInboxItem: (item) => updateInboxItem(item),
    continueRun: continueFinishedRun,
    failRun: (runId, reason) => failRun(runId, reason),
    later: (delayMs, task) => {
      ports.clock.setTimer(delayMs, () => serially(task));
    },
  });

  /** How many times each Ticketing Run was sent back to re-split refused Tickets. Held in memory: a restart starts the Ticketing afresh anyway. */
  const resplits = new Map<string, number>();

  /** A finished Run works again in its same session with `prompt` (an Onboarding whose check failed). False if the runner couldn't, and the Run failed. */
  async function continueFinishedRun(order: OrderView, runId: string, prompt: string): Promise<boolean> {
    save(withRun(orders.get(order.id)!, runId, { status: "Running" }));
    try {
      await ports.agentRunner.continueRun(runId, prompt);
      return true;
    } catch (error) {
      await failRun(runId, `Could not resume the Run: ${errorText(error)}`);
      return false;
    }
  }

  const runSecrets = createRunSecrets({
    ports,
    order: (id) => orders.get(id),
    save,
    post,
    openInboxItem,
    closeInboxItem,
    failRun,
  });

  /** Issues an Implementer wants filed, which the owner approves (#362). */
  const issueRequests = createIssueRequests({
    ports,
    order: (id) => orders.get(id),
    save,
    post,
    trackerOf: (repo) => ports.trackerFor?.(repo) ?? ports.tracker,
    openInboxItem,
    closeInboxItem,
    updateInboxItem: (item) => updateInboxItem(item),
    failRun,
  });

  /** The Supervisor watches working Ticket and Verifier Runs and steers, stops or asks about them by the policy in Settings. */
  const supervision = createSupervision(
    {
      ...context,
      ports,
      orderOfRun: (runId) => orders.get(runOrders.get(runId) ?? ""),
      settings: () => budget.settings(),
      ticket: (order, ticketId) => ticketTracker(order, ticketId).getTicket(ticketId),
      hidden: hiddenFromSupervisor,
      failRun: (runId, reason) => failRun(runId, reason),
      askOwner: (order, run, ticketId, asked) => askOwner(order, run, ticketId, asked),
      onCost: (order, runId, added) => budget.onSupervisorCost(order, runId, added),
    },
    options.supervisor,
  );

  /** What the Supervisor must never see of the Order: its Holdout Scenarios, its repos' Holdout Suite (cross-repo scenarios included) and its Runs' secret values. */
  async function hiddenFromSupervisor(order: OrderView): Promise<Hidden> {
    const read = async (path: string) => {
      try {
        return await brain.read(path);
      } catch {
        return undefined;
      }
    };
    const own = order.holdout === undefined ? [] : readHoldoutPage((await read(order.holdout.path)) ?? "");
    const { scenarios: suite } = await readOrderSuite(read, order.targetRepos);
    const scenarios = [...own, ...suite];
    let secrets: string[] = [];
    try {
      secrets = Object.values(await runSecrets.devValues(order, order.targetRepo));
      // Every other repo whose dev secrets a Run of the Order may hold: each Target Repo, a repo a scenario needs running, and their Companion repos.
      for (const repo of await secretHoldingRepos(order, scenarios)) {
        if (repo !== order.targetRepo) secrets.push(...Object.values(await runSecrets.devValues(order, repo, { quiet: true })));
      }
    } catch (error) {
      console.error(`The Supervisor could not read the secret values to withhold for Order ${order.id}`, error);
    }
    return { scenarios, secrets };
  }

  /** The Order's Target Repos, the repos its scenarios need running, and every Companion repo their Run Recipes name (#212). */
  async function secretHoldingRepos(order: OrderView, scenarios: readonly HoldoutScenario[]): Promise<string[]> {
    const needed = [...new Set([...order.targetRepos, ...scenarios.flatMap((scenario) => scenario.repos ?? [])])];
    const repos = new Set(needed);
    for (const repo of needed) {
      let recipe: string | undefined;
      try {
        recipe = await ports.repoHost.readFile(repo, ONBOARDING_FILES.runRecipe);
      } catch {
        continue;
      }
      if (recipe !== undefined) for (const companion of companionsSection(recipe, repo).companions ?? []) repos.add(companion.repo);
    }
    return [...repos];
  }

  /**
   * Starts the Order's Dossier in the Brain with the verbatim grilling
   * transcript and the approved spec's link, and lists it on the Target Repo's
   * page, in one commit. A Dossier write is mechanical, so it needs no approval
   * (ADR-0003). If the Brain can't be written the Order still moves on, and the
   * owner is told.
   */
  async function writeDossier(order: OrderView, spec: SpecView, approval: OwnerResolution): Promise<void> {
    const dossier = startDossier(order, spec, approval);
    try {
      const repoPages = [];
      for (const targetRepo of order.targetRepos) repoPages.push(listDossierOnRepoPage(await brain.read(repoPagePath(targetRepo)), order, targetRepo));
      await brain.commit({
        message: `Start the Dossier for "${order.request}": grilling transcript and spec`,
        pages: [dossier, ...repoPages],
      });
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't write the Order's Dossier to the Brain: ${errorText(error)}` });
      return;
    }
    dossierWritten(order.id, dossier.path);
  }

  /** The Order's Dossier is in the Brain at `path`, with the sections proposed before it. */
  function dossierWritten(orderId: string, path: string): void {
    const { earlyDossierSections: _written, ...order } = orders.get(orderId)!;
    save({ ...order, dossier: path });
  }

  /** Adds a message to the Order's conversation and tells every Surface. */
  async function post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView> {
    const at = now();
    const posted: ConversationMessage = { id: String(order.conversation.length + 1), at, ...message };
    const updated = save({ ...order, conversation: [...order.conversation, posted] });
    await emit({ type: "MessagePosted", at, order: updated, message: posted });
    return updated;
  }

  const holdout = createVerifying({
    ...context,
    ports,
    startRun: startOrderRun,
    reconcile: () => reconcile(),
    abandon: (order, from) => abandon(order, from),
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    reachedMergeGate: (orderId) => mergeGate.prepare(orderId),
    companionImage: (repo) => sandboxImages.testImage(repo),
    companionSecrets: (order, repo) => runSecrets.devValues(order, repo),
  });

  /** The Order's one changelog entry, written before its first Verifying round (#196). */
  const changelog = createChangelog({
    ...context,
    ports,
    async startRun(order, request) {
      const started = await launchRun(orders.get(order.id)!, request, {}, "implementer");
      if (!started) return undefined;
      const runId = started.runs.at(-1)!.id;
      await emit({ type: "RunStarted", at: now(), order: started, runId });
      return runId;
    },
    verify: (orderId) => budget.startWhenAllowed(orders.get(orderId)!, () => holdout.startRound(orderId)),
  });

  const mergeGate = createMergeGate({
    ...context,
    ports,
    testImage: (targetRepo) => sandboxImages.testImage(targetRepo),
    whenImageReady: (targetRepo, task) => sandboxImages.whenReady(targetRepo, task),
    orders: () => [...orders.values()],
    reconcile: () => reconcile(),
    later: (delayMs, task) => {
      ports.clock.setTimer(delayMs, () => serially(task));
    },
    updateInboxItem,
    ticketFeedback: (order, comment, targetRepo) => budget.startWhenAllowed(order, () => startFeedbackTicketing(order, comment, targetRepo)),
    regrill: (order, comment) =>
      budget.startWhenAllowed(order, () => startGrilling(order, grillingPrompt(order, { comment, spec: order.spec! }))),
    repoFreed: (targetRepo) => repoQueue.release(targetRepo),
    abandon: (order, from) => abandon(order, from),
    merged: (orderId) => retro.start(orderId),
  });

  /** After the merge: the Retro Run, then the Order closes into its frozen Dossier and grows its repo's Holdout Suite. */
  const retro = createRetro({
    ...context,
    ports,
    brain,
    brainChanges,
    startWhenAllowed: (order, start) => budget.startWhenAllowed(order, start),
    orderClosed: (orderId) => budget.orderClosed(orderId),
    factoryRepo: options.factoryRepo,
    promoteAfter: () => budget.settings().promoteAfter,
    async startRun(order, request) {
      const started = await launchRun(orders.get(order.id)!, request, {}, "pm");
      if (!started) return undefined;
      const runId = started.runs.at(-1)!.id;
      await emit({ type: "RunStarted", at: now(), order: started, runId });
      return runId;
    },
  });

  /** Before an Order builds on a Target Repo: proof that it still works, by code, while the owner is grilled (spec #290). */
  const readiness = createReadiness({
    ...context,
    ports,
    testImage: (targetRepo) => sandboxImages.testImage(targetRepo),
    whenImageReady: (targetRepo, task) => sandboxImages.whenReady(targetRepo, task),
    devSecrets: (targetRepo) => runSecrets.devSecrets(targetRepo),
    ownerTime: (at) => ownerTime(new Date(at), budget.settings().codingHours.timeZone),
    later: (delayMs, task) => {
      ports.clock.setTimer(delayMs, () => serially(task));
    },
    reconcile: () => reconcile(),
  });

  /** The Order's Target Repos are onboarded: those not checked for it yet are now, whatever holds its Runs, and grilling as soon as it may. */
  async function goOnToGrilling(order: OrderView, prompt: string): Promise<void> {
    await readiness.start(order.id);
    await budget.startWhenAllowed(order, () => startGrilling(orders.get(order.id)!, prompt));
  }

  /** New Orders wait in Intake while their Target Repo has as many open Orders as the Settings allow. */
  const repoQueue = createRepoQueue({
    orders: () => [...orders.values()],
    limit: () => budget.settings().maxOpenOrdersPerRepo,
    now,
    save,
    post,
    start: (order) => admit(order),
  });

  /** A new Order's GitHub repo that doesn't exist waits on the owner's Create or Cancel. */
  const repoCreation = createRepoCreation({
    ...context,
    repoHost: ports.repoHost,
    start: async (order) => {
      if (!(await repoQueue.waits(order))) await admit(order);
    },
    abandon: (order, from) => abandon(order, from),
  });

  /** Starts a new Order: Onboarding first if its repo needs it, else grilling. */
  async function admit(order: OrderView): Promise<void> {
    if (!(await onboarding.admit(order))) await goOnToGrilling(order, grillingPrompt(order));
  }

  /** The owner rejected the merge Gate back to Building: a PM Run cuts their comment into more Tickets. */
  async function startFeedbackTicketing(order: OrderView, comment: string, targetRepo?: string): Promise<void> {
    const ticketing = save({ ...orders.get(order.id)!, phase: "Ticketing" });
    await emit({ type: "OrderPhaseChanged", at: now(), order: ticketing });
    const started = await startPmRun(ticketing, "tickets", feedbackTicketingPrompt(ticketing, comment, targetRepo));
    if (!started) return;
    feedback.set(started.runs.at(-1)!.id, { comment, ...(targetRepo !== undefined && { targetRepo }) });
    await emit({ type: "RunStarted", at: now(), order: started, runId: started.runs.at(-1)!.id });
  }

  /** Starts a Run that works for the whole Order rather than one Ticket, e.g. the Verifier's, on its Role's model. */
  async function startOrderRun(
    order: OrderView,
    request: Pick<RunRequest, "prompt" | "baseBranch" | "collectsEvidence" | "companions" | "targetRepo" | "readOnlyRepos"> & { readonly role: ModelRole },
  ): Promise<string | undefined> {
    // A Verifier exercises the app, so it gets the dev secrets like an Implementer: those of the repo it works in.
    const secrets = request.role === VERIFIER_ROLE ? await runSecrets.devValues(order, request.targetRepo ?? order.targetRepo) : {};
    const started = await launchRun(
      orders.get(order.id)!,
      { ...request, ...(Object.keys(secrets).length > 0 && { secrets }) },
      {},
      request.role,
    );
    if (!started) return undefined;
    const runId = started.runs.at(-1)!.id;
    await emit({ type: "RunStarted", at: now(), order: started, runId });
    return runId;
  }

  async function onRunEvent(event: RunEvent): Promise<void> {
    const orderId = runOrders.get(event.runId);
    const order = orderId === undefined ? undefined : orders.get(orderId);
    const run = order?.runs.find((candidate) => candidate.id === event.runId);
    // A stopped Run's late words, or an unknown Run's, change nothing.
    if (!order || run?.status !== "Running") return;

    switch (event.type) {
      case "RunAsked": {
        if (run.ticketId !== undefined) {
          await askOwner(order, run, run.ticketId, event);
          return;
        }
        if (pmSteps.get(run.id) === "spec") {
          await openSeamCheck(order, run, event);
          return;
        }
        // Holdout Scenarios written early are kept all the same, and never said.
        const { order: kept, rest: said } = await holdout.keepScenarios(order, event.preamble ?? "");
        // A small Order's plan counts only in the PM's last message; one written early isn't shown either.
        const { rest: preamble, proposed } = takeProposedRepo(takeSmallOrderPlan(said).rest);
        const { order: asking, proposedRepo } = await checkProposedRepo(kept, proposed);
        const rounds = asking.conversation.filter((message) => message.round).length;
        await post(withRun({ ...asking, awaitingAnswer: true }, run.id, { status: "WaitingOnOwner" }), {
          author: "PM",
          text: preamble,
          round: {
            number: rounds + 1,
            questions: event.questions.map(({ question, recommendedAnswer }, index) => ({
              number: index + 1,
              question,
              ...(recommendedAnswer !== undefined && { recommendedAnswer }),
            })),
            ...(proposedRepo && { proposedRepo }),
          },
        });
        return;
      }
      case "RunFinished": {
        const summary = event.summary?.trim() ?? "";
        if (run.ticketId !== undefined && run.reviewer) {
          await reviews.reviewerFinished(order, run, event, summary);
          return;
        }
        if (run.ticketId !== undefined) {
          await finishTicketRun(order, run.id, run.ticketId, event, summary);
          return;
        }
        let finished = save(
          withRun(order, run.id, {
            status: "Finished",
            ...(event.branch !== undefined && { branch: event.branch }),
            ...(event.commits !== undefined && { commits: [...event.commits] }),
          }),
        );
        if (retro.owns(run.id)) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await retro.finished(order.id, run.id, summary);
          return;
        }
        if (holdout.verifies(finished, run.id)) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await holdout.finishRound(order.id, run.id, summary);
          return;
        }
        if (changelog.owns(finished, run.id)) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await changelog.finished(order.id, run.id, event.branch, event.commits);
          return;
        }
        if (onboarding.owns(run.id)) {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await onboarding.runFinished(finished, event);
          return;
        }
        if (pmSteps.get(run.id) === "spec") {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          if (summary === "") await post(finished, { author: "Factory", text: "The PM finished without writing a spec." });
          else await specGate.publish(finished, summary);
          return;
        }
        if (pmSteps.get(run.id) === "tickets") {
          await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
          await cutTickets(finished, summary, run.id);
          return;
        }
        if (pmSteps.get(run.id) === "grilling") {
          await finishGrilling(finished, run.id, summary);
          return;
        }
        if (summary !== "") finished = await post(finished, { author: "PM", text: summary });
        await emit({ type: "RunFinished", at: now(), order: finished, runId: run.id });
        return;
      }
      case "RunRequestedCredentials":
        await runSecrets.requested(order, run, event);
        return;
      case "RunRequestedIssues":
        await issueRequests.requested(order, run, event);
        return;
      case "RunFailed":
        if (event.planLimit) await pauseAtPlanLimit(order, run, event.reason, event.planLimit);
        else if (event.account) await holdAtClaudeAccount(order, run, event.reason, event.account);
        else if (event.sandbox) await sandboxFailures.failed(order, run, event.reason);
        // A second vendor's Run waits for nobody: it is tried again or let go, like any it couldn't do (ADR-0024).
        else if (event.gatewayDown && run.secondVendor === undefined) await sandboxGateway.down(order, run, event.reason);
        else await failRun(run.id, event.reason, event.retry === false ? { retry: false } : {});
        return;
      case "RunCostUpdated":
        watchdog.touch(run.id);
        await budget.onRunCost(order, run, event.cost);
        return;
      case "RunProposedBrainChange":
        watchdog.touch(run.id);
        await brainChanges.propose(order, run, event.proposal);
        return;
      case "RunProgressed": {
        watchdog.touch(run.id);
        const current = orders.get(order.id)!;
        if (event.activity.kind === "finishCheck") {
          await finishChecks.reported(current, run, event.activity.check);
          return;
        }
        if (event.activity.kind === "skillLoaded") {
          await skillLoaded(current, run, event.activity.name);
          return;
        }
        const progressed = save(withRun(current, run.id, withActivity(run, event.activity, now())));
        await emit({ type: "RunProgressed", at: now(), order: progressed, runId: run.id });
        return;
      }
    }
  }

  /**
   * A Run's agent loaded a library Skill: the first time, it joins the Run's
   * Skills used at the version the Run started with. A name the Run wasn't
   * given (the runner only reads what the agent asked for) is no Skill of its.
   */
  async function skillLoaded(order: OrderView, run: RunView, name: string): Promise<void> {
    const skill = run.skills?.find((given) => given.name === name);
    if (skill === undefined || run.skillsUsed?.some((used) => used.name === name)) return;
    const used = save(withRun(order, run.id, { skillsUsed: [...(run.skillsUsed ?? []), skill] }));
    await emit({ type: "RunProgressed", at: now(), order: used, runId: run.id, skill });
  }

  /**
   * A Run hit the plan's usage limit. That isn't the Run's fault, so it isn't
   * a failed attempt: the Orders pause until the reset, and then the Run's
   * work starts again. A Ticket's attempt (Implementer or Reviewer) starts
   * over from Ready, for the reconcile loop; a PM, Onboarding or Verifying
   * step starts afresh.
   */
  async function pauseAtPlanLimit(order: OrderView, run: RunView, reason: string, limit: PlanLimit): Promise<void> {
    await interruptRun(order, run, reason, `The ${run.role.toUpperCase()} Run stopped at Claude's plan limit (${reason}). Its work starts again after the reset.`);
    await pauses.planLimitHit(limit);
    await startCutOffWork(order, run);
  }

  /**
   * Claude's account refused a Run's work (credit ran out, or the credential
   * was refused). That isn't the Run's fault either, so it isn't a failed
   * attempt: every open Order holds until the owner resumes, and then the
   * Run's work starts again, as after the plan limit.
   */
  async function holdAtClaudeAccount(order: OrderView, run: RunView, reason: string, refusal: ClaudeAccountRefusal): Promise<void> {
    const { refused } = CLAUDE_ACCOUNT_REFUSAL_WORDS[refusal.kind];
    await interruptRun(order, run, reason, `The ${run.role.toUpperCase()} Run stopped because ${refused} (${reason}). Its work starts again once you resume from the Inbox.`);
    await pauses.claudeAccountRefused(refusal);
    await startCutOffWork(order, run);
  }

  /** The Run was cut off through no fault of its own: it is Interrupted, not Failed, and the owner is told why. */
  async function interruptRun(order: OrderView, run: RunView, reason: string, text: string): Promise<void> {
    const failed = save(withRun({ ...order, awaitingAnswer: false }, run.id, { status: "Interrupted", failure: reason }));
    await emit({ type: "RunFailed", at: now(), order: failed, runId: run.id, reason });
    await post(failed, { author: "Factory", text });
  }

  /** An interrupted Run's work starts again once the Order may start Runs: a Verifier's round from scratch, anything else as startWorkAgain does. */
  async function startCutOffWork(order: OrderView, run: RunView): Promise<void> {
    if (holdout.verifies(orders.get(order.id)!, run.id)) {
      holdout.dropRound(order.id, run.id);
      await budget.startWhenAllowed(orders.get(order.id)!, () => holdout.startRound(order.id));
      return;
    }
    await startWorkAgain(order.id, run);
    if (run.ticketId !== undefined) await reconcile();
  }

  /**
   * The Run was cut off through no fault of its own (the plan limit, a
   * restart of the factory), so it isn't a failed attempt: its work starts
   * again once the Order may start Runs. A Ticket's attempt (Implementer or
   * Reviewer) goes back to Ready, for the reconcile loop; a PM, Onboarding,
   * Verifying or Retro step starts afresh.
   */
  async function startWorkAgain(orderId: string, run: RunView): Promise<void> {
    const current = orders.get(orderId)!;
    if (run.ticketId !== undefined) {
      const state = current.tickets.find((ticket) => ticket.id === run.ticketId)?.state;
      if (state !== "Running" && state !== "InReview" && state !== "NeedsInfo") return;
      await endReview(orderId, run.ticketId);
      await changeTicket(orders.get(orderId)!, run.ticketId, { state: "Ready" });
    } else if (holdout.verifies(current, run.id)) {
      await holdout.recover(orderId);
    } else if (onboarding.owns(run.id)) {
      await onboarding.restart(current);
    } else if (retro.owns(run.id)) {
      await retro.restart(orderId, run.id);
    } else if (changelog.owns(current, run.id)) {
      await changelog.restart(orderId, run.id);
    } else {
      const step = pmSteps.get(run.id);
      if (step !== undefined) await startPmStepAgain(orderId, step, feedback.get(run.id));
    }
  }

  /**
   * A PM step starts again once the Order may start Runs: grilling carries on
   * from its conversation; the spec, or the Tickets (from the owner's merge
   * Gate feedback, if that was what they were cut from), start afresh.
   */
  async function startPmStepAgain(orderId: string, step: PmStep, given: Feedback | undefined): Promise<void> {
    const current = orders.get(orderId)!;
    // The step's phase is over, e.g. its Tickets were found on the tracker after a restart.
    if (current.phase !== (step === "tickets" ? "Ticketing" : "Grilling")) return;
    if (step === "grilling") await budget.startWhenAllowed(current, () => startGrilling(orders.get(orderId)!, resumedGrillingPrompt(current)));
    if (step === "spec") await budget.startWhenAllowed(current, () => startSpec(orders.get(orderId)!));
    if (step === "tickets" && given !== undefined) {
      await budget.startWhenAllowed(current, () => startFeedbackTicketing(orders.get(orderId)!, given.comment, given.targetRepo));
    } else if (step === "tickets") await ticketApprovedSpec(current);
  }

  /** A working Run said nothing for too long: it is stopped and fails, which counts as a failed attempt. */
  async function stallRun(runId: string): Promise<void> {
    const order = orders.get(runOrders.get(runId) ?? "");
    if (order?.runs.find((run) => run.id === runId)?.status !== "Running") return;
    try {
      await ports.agentRunner.stopRun(runId);
    } catch (error) {
      console.error(`Foreman could not stop the stalled Run ${runId}`, error);
    }
    await failRun(runId, STALLED_REASON);
  }

  /**
   * A Ticket's Implementer Run finished: its Diff check, then its Reviewers,
   * judge the work before anything lands (see diff-checks.ts and reviews.ts).
   */
  async function finishTicketRun(
    order: OrderView,
    runId: string,
    ticketId: string,
    event: Extract<RunEvent, { type: "RunFinished" }>,
    summary: string,
  ): Promise<void> {
    const finished = save(
      withRun(order, runId, {
        status: "Finished",
        ...(event.branch !== undefined && { branch: event.branch }),
        ...(event.commits !== undefined && { commits: [...event.commits] }),
        ...(event.diffCheck !== undefined && { diffCheck: event.diffCheck }),
      }),
    );
    await emit({ type: "RunFinished", at: now(), order: finished, runId });
    passSummaries.set(`${order.id}#${ticketId}`, { runId, summary });
    await diffChecks.finished(finished, finished.runs.find((run) => run.id === runId)!, event.branch, summary);
  }

  /**
   * Marks a Run failed and tells the owner in the Order's conversation. A
   * failed Ticket Run fails its attempt at the Ticket, and so does work that
   * couldn't land or that its Reviewers still reject after the last review
   * round (their Implementer Run fails): the attempt's review ends, its
   * Reviewers stop, and the Ticket is retried after a backoff, up to
   * MAX_ATTEMPTS attempts; then the Ticket fails, is labelled
   * ready-for-human and goes to the Inbox. `retry: false` hands a failed
   * Ticket straight to the owner, for a failure a retry can't fix, such as the
   * owner denying the Run real credentials, saying why in `options.reason`.
   *
   * A failed Ticket Run keeps its failure signature (failure-signatures.ts),
   * `options.signature` or the one its failure shows. An attempt that fails
   * with the same signature as the attempt before it, or one the caller says
   * repeated (`options.repeated`: a conflict pass left the same conflict),
   * stops the Ticket at once, its remaining attempts unused (spec #175, change 2).
   */
  async function failRun(runId: string, reason: string, options: FailRunOptions = {}): Promise<void> {
    const order = orders.get(runOrders.get(runId) ?? "");
    if (!order) return;
    const before = order.runs.find((candidate) => candidate.id === runId);
    // A second vendor that can't review never fails the Ticket's attempt (ADR-0024).
    if (before?.secondVendor !== undefined) {
      // One that spent its budget would only spend as much once more.
      const spent = (before.cost?.estimatedUsd ?? 0) >= budget.settings().runBudgetUsd;
      await reviews.secondVendorFailed(order, before, reason, { retry: options.retry !== false && !spent });
      return;
    }
    const signature =
      before?.ticketId === undefined ? undefined : (options.signature ?? failureSignature(before, reason));
    const failed = save(
      withRun({ ...order, awaitingAnswer: false }, runId, { status: "Failed", failure: reason, ...(signature !== undefined && { failureSignature: signature }) }),
    );
    await emit({ type: "RunFailed", at: now(), order: failed, runId, reason });
    const run = failed.runs.find((candidate) => candidate.id === runId)!;
    const ticket = failed.tickets.find((candidate) => candidate.id === run.ticketId);
    if (!ticket && holdout.verifies(failed, runId)) {
      await holdout.runFailed(order.id, runId, reason, options);
      return;
    }
    if (!ticket && changelog.owns(failed, runId)) {
      await changelog.failed(order.id, runId, reason);
      return;
    }
    if (!ticket) {
      const step = retro.owns(runId) ? undefined : orderRunStep(runId);
      if (step !== undefined) {
        await runFailed(failed, run, step, reason);
        return;
      }
      await post(failed, { author: "Factory", text: `The ${roleOf(failed, runId)} Run failed: ${reason}` });
      if (retro.owns(runId)) await retro.failed(order.id, runId, reason);
      return;
    }
    // A Run of an attempt that already failed (a sibling Reviewer, say) is noted, not counted as another failure.
    const over = ["Failed", "Stopped", "Done"].includes(ticket.state) || (run.attempt ?? 1) < latestAttempt(failed, ticket.id);
    if (over) {
      await post(failed, { author: "Factory", text: `The ${roleOf(failed, runId)} Run failed: ${reason} Its attempt at Ticket ${ticketName(failed, ticket.id)} had already failed, so this isn't counted again.` });
      return;
    }
    await endReview(order.id, ticket.id);
    const failures = (ticket.failures ?? 0) + 1;
    // A stall is exempt (owner's decision on #177): a Ticket that stalls keeps all its attempts.
    const previous =
      (ticket.failures ?? 0) > 0 && reason !== STALLED_REASON ? previousAttemptSignature(failed.runs, ticket.id, run.attempt ?? 1) : undefined;
    const repeated =
      signature !== undefined && (options.repeated === true || (previous !== undefined && sameSignature(previous, signature))) ? { ...signature, reason, ...(options.times !== undefined && { times: options.times }) } : undefined;
    if (options.retry === false) {
      const text = `The ${roleOf(failed, runId)} Run failed: ${reason} Ticket ${ticketName(failed, ticket.id)} ${options.reason ?? "isn't retried"}, so it's marked ${READY_FOR_HUMAN} and waits for you in the Inbox.`;
      const posted = await post(orders.get(order.id)!, { author: "Factory", text });
      await handOver(await changeTicket(posted, ticket.id, { state: "Failed", failures }), ticket.id);
    } else if (repeated !== undefined) {
      const text = `The ${roleOf(failed, runId)} Run failed: ${reason} ${repeatedStopText(ticket.id, repeated, ticketName(failed, ticket.id))}`;
      const posted = await post(orders.get(order.id)!, { author: "Factory", text });
      await handOver(await changeTicket(posted, ticket.id, { state: "Failed", failures }), ticket.id, repeated);
    } else if (failures < MAX_ATTEMPTS) {
      const backoff = retryBackoffMs(failures);
      const posted = await post(orders.get(order.id)!, { author: "Factory", text: failureMessage(run, reason, ticket, backoff, ticketName(failed, ticket.id)) });
      const retryAt = new Date(ports.clock.now().getTime() + backoff).toISOString();
      await changeTicket(posted, ticket.id, { state: "Retrying", failures, retryAt });
      ports.clock.setTimer(backoff, () => serially(() => retryTicket(order.id, ticket.id)));
    } else {
      const posted = await post(orders.get(order.id)!, { author: "Factory", text: failureMessage(run, reason, ticket, undefined, ticketName(failed, ticket.id)) });
      await handOver(await changeTicket(posted, ticket.id, { state: "Failed", failures }), ticket.id);
    }
    await resumeUnlessWaitingOnQuestions(order.id);
    await reconcile();
  }

  /** Whether nothing in the Order can move until the owner answers a Question or decides on an MCP call (an Ask item). */
  function waitsOnlyOnTheOwner(order: OrderView): boolean {
    return waitsOnlyOnQuestions(order, (ticketId) => mcpAsks.waitsOnAsk(order, ticketId));
  }

  /** An Order paused on Questions builds again once its Tickets no longer wait only on them, e.g. when one's attempt failed and withdrew them. */
  async function resumeUnlessWaitingOnQuestions(orderId: string): Promise<void> {
    const current = orders.get(orderId)!;
    if (current.phase !== "Paused" || waitsOnlyOnTheOwner(current)) return;
    const building = save({ ...current, phase: "Building" });
    await emit({ type: "OrderPhaseChanged", at: now(), order: building });
  }

  /** The Order-level step a Run of no Ticket works on, when its failure opens a Run failed item: a PM step, or Onboarding. */
  function orderRunStep(runId: string): RunFailedStep | undefined {
    return onboarding.owns(runId) ? "onboarding" : pmSteps.get(runId);
  }

  /**
   * A PM or Onboarding Run failed, and its Order has no other way on: the
   * owner is told in the conversation, and a Run failed item waits for their
   * Retry or Abandon. Nothing retries on its own.
   */
  async function runFailed(order: OrderView, run: RunView, step: RunFailedStep, reason: string): Promise<void> {
    const role = run.role.toUpperCase();
    const posted = await post(order, { author: "Factory", text: `The ${role} Run failed: ${reason} It waits for you in the Inbox.` });
    await openInboxItem({
      kind: "RunFailed",
      orderId: posted.id,
      step,
      runId: run.id,
      role: run.role,
      reason,
      lastActivity: (run.activity ?? []).slice(-RUN_FAILED_ACTIVITY_KEPT),
      title: `The ${role} Run failed while ${RUN_FAILED_STEP_WORDS[step]}: ${posted.request}`,
    });
  }

  /** The owner's Retry starts the failed step again once the Order may start Runs; Abandon abandons the Order. */
  async function resolveRunFailed(item: RunFailedItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
    if (command.decision === "reject") {
      await closeInboxItem(item, { outcome: "Rejected", from: command.from });
      await abandon(orders.get(item.orderId)!, command.from);
      return { ok: true, orderId: item.orderId };
    }
    await closeInboxItem(item, { outcome: "Approved", from: command.from });
    const order = orders.get(item.orderId)!;
    // The item carries its step, so Retry starts it even if its Run is no longer known.
    if (item.step === "onboarding") await onboarding.retry(order);
    else await startPmStepAgain(item.orderId, item.step, feedback.get(item.runId));
    return { ok: true, orderId: item.orderId };
  }

  /**
   * The Ticket's attempt failed: its review, if any, is over, and its other
   * Reviewers stop, those working and those waiting on the owner alike, so
   * none of them fails the attempt again. What they asked the owner is
   * withdrawn from the Inbox.
   */
  async function endReview(orderId: string, ticketId: string): Promise<void> {
    reviews.forget(orderId, ticketId);
    const working = orders
      .get(orderId)!
      .runs.filter((run) => run.ticketId === ticketId && run.reviewer === true && (run.status === "Running" || run.status === "WaitingOnOwner"))
      .map((run) => run.id);
    if (working.length === 0) return;
    for (const runId of working) {
      try {
        await ports.agentRunner.stopRun(runId);
      } catch (error) {
        console.error(`Foreman could not stop the Reviewer Run ${runId}`, error);
      }
    }
    const current = orders.get(orderId)!;
    save({ ...current, runs: current.runs.map((run) => (working.includes(run.id) ? { ...run, status: "Stopped" } : run)) });
    const asked = [...inbox.values()].filter(
      (item) => isTicketRunItem(item) && working.includes(item.runId),
    );
    for (const item of asked) await closeInboxItem(item, { outcome: "Withdrawn", comment: REVIEW_ENDED_REASON });
    if (asked.some((item) => item.kind === "Question")) await untagNeedsInfo(orders.get(orderId)!, ticketId);
  }

  /**
   * Nothing waits on the owner for a Ticket that is done: its Runs still
   * working or waiting stop, and what they asked is withdrawn from the Inbox.
   * A Ticket gets there with a Run left over when the owner closes it on the
   * tracker. Answering then would set the finished Ticket to work again.
   */
  async function withdrawForDoneTickets(orderId: string): Promise<void> {
    const done = new Set(orders.get(orderId)!.tickets.filter((ticket) => ticket.state === "Done").map((ticket) => ticket.id));
    const isDone = (ticketId: string | undefined) => ticketId !== undefined && done.has(ticketId);
    const left = orders.get(orderId)!.runs.filter((run) => isDone(run.ticketId) && (run.status === "Running" || run.status === "WaitingOnOwner"));
    for (const run of left) {
      reviews.forget(orderId, run.ticketId!);
      try {
        await ports.agentRunner.stopRun(run.id);
      } catch (error) {
        console.error(`Foreman could not stop Run ${run.id} of a Ticket that is done`, error);
      }
    }
    if (left.length > 0) {
      const current = orders.get(orderId)!;
      save({ ...current, runs: current.runs.map((run) => (left.some(({ id }) => id === run.id) ? { ...run, status: "Stopped" } : run)) });
    }
    for (const item of [...inbox.values()]) {
      if (!isTicketRunItem(item)) continue;
      if (item.orderId !== orderId || !isDone(item.ticketId)) continue;
      await closeInboxItem(item, { outcome: "Withdrawn", comment: TICKET_DONE_REASON });
      if (item.kind === "Question") await untagNeedsInfo(orders.get(orderId)!, item.ticketId);
    }
  }

  /** A Ticket whose Question is open is done once the owner closes it on the tracker: that is how they say it needs no answer. */
  async function takeClosedTicketsWithQuestions(): Promise<void> {
    for (const item of [...inbox.values()]) {
      if (item.kind !== "Question" || !inbox.has(item.id)) continue;
      const order = orders.get(item.orderId)!;
      if (order.tickets.find((ticket) => ticket.id === item.ticketId)?.state !== "NeedsInfo") continue;
      let tracked: Ticket | undefined;
      try {
        tracked = await ticketTracker(order, item.ticketId).getTicket(item.ticketId);
      } catch (error) {
        console.error(`Foreman could not read Ticket ${item.ticketId}, whose Question is open`, error);
        continue;
      }
      if (tracked?.state !== "closed") continue;
      await changeTicket(orders.get(order.id)!, item.ticketId, { state: "Done" });
      await withdrawForDoneTickets(order.id);
      await post(orders.get(order.id)!, { author: "Factory", text: `Ticket ${ticketName(order, item.ticketId)} was closed on the tracker, so it counts as done and its Question is withdrawn.` });
      await resumeUnlessWaitingOnQuestions(order.id);
      await verifyIfAllDone(order.id);
    }
  }

  /** A Retrying Ticket's backoff is over: it is Ready again, for the reconcile loop to dispatch its next attempt. */
  async function retryTicket(orderId: string, ticketId: string): Promise<void> {
    const order = orders.get(orderId);
    const ticket = order?.tickets.find((candidate) => candidate.id === ticketId);
    // An Order abandoned meanwhile stopped the Ticket.
    if (!order || ticket?.state !== "Retrying") return;
    const { retryAt: _, ...rest } = ticket;
    await changeTicket(
      { ...order, tickets: order.tickets.map((candidate) => (candidate.id === ticketId ? rest : candidate)) },
      ticketId,
      { state: "Ready" },
    );
    await reconcile();
  }

  /** Every attempt failed: the Ticket is handed to the owner as ready-for-human, with an Inbox item to retry it. */
  async function handOver(order: OrderView, ticketId: string, repeated?: RepeatedFailure): Promise<void> {
    // One FailedTicket item per Ticket: a Ticket already waiting for the owner isn't handed over again.
    if (openFailedTicketItems(order.id, ticketId).length > 0) return;
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const attempts = failedAttempts(order.runs, ticketId);
    try {
      await ticketTracker(order, ticketId).removeLabels(ticketId, [READY_FOR_AGENT]);
      await ticketTracker(order, ticketId).addLabels(ticketId, [READY_FOR_HUMAN]);
      await ticketTracker(order, ticketId).comment(ticketId, gaveUpComment(attempts, repeated));
    } catch (error) {
      console.error(`Foreman could not mark Ticket ${ticketId} ready-for-human`, error);
    }
    await openInboxItem({
      kind: "FailedTicket",
      title: failedTicketTitle(ticket, repeated, ticketName(order, ticketId)),
      orderId: order.id,
      ticketId,
      attempts,
      ...(repeated !== undefined && { repeated }),
    });
  }

  /**
   * A Ticket's Run is stuck and asks the owner: the Ticket is marked
   * needs-info and the Question goes to the Inbox. The Run waits in its
   * session; the Order's other Tickets keep going.
   */
  async function askOwner(order: OrderView, run: RunView, ticketId: string, asked: Extract<RunEvent, { type: "RunAsked" }>): Promise<void> {
    const ticket = order.tickets.find((candidate) => candidate.id === ticketId)!;
    const question = {
      ...(asked.preamble !== undefined && asked.preamble.trim() !== "" && { preamble: asked.preamble }),
      questions: asked.questions.map(({ question, recommendedAnswer }) => ({
        question,
        ...(recommendedAnswer !== undefined && { recommendedAnswer }),
      })),
    };
    try {
      await ticketTracker(order, ticketId).addLabels(ticketId, [NEEDS_INFO]);
      await ticketTracker(order, ticketId).comment(ticketId, questionComment(question));
    } catch (error) {
      console.error(`Foreman could not mark Ticket ${ticketId} needs-info`, error);
    }
    const waiting = save(withRun(order, run.id, { status: "WaitingOnOwner" }));
    await changeTicket(waiting, ticketId, { state: "NeedsInfo" });
    await openInboxItem({
      kind: "Question",
      title: questionTitle(run.role, ticket, run.reviewer === true, ticketName(order, ticketId)),
      orderId: order.id,
      ticketId,
      runId: run.id,
      ...question,
    });
    await reconcile();
  }

  /** to-spec's seam check goes to the Inbox, not the conversation; its Run waits for the owner's answer. */
  async function openSeamCheck(order: OrderView, run: RunView, asked: Extract<RunEvent, { type: "RunAsked" }>): Promise<void> {
    // The item's event carries the Order, so every Surface sees the Run waiting.
    save(withRun(order, run.id, { status: "WaitingOnOwner" }));
    await openInboxItem({
      kind: "SeamCheck",
      title: `Answer the PM's seam check on the spec for "${order.request}"`,
      orderId: order.id,
      runId: run.id,
      ...(asked.preamble !== undefined && asked.preamble.trim() !== "" && { preamble: asked.preamble }),
      questions: asked.questions.map(({ question, recommendedAnswer }) => ({
        question,
        ...(recommendedAnswer !== undefined && { recommendedAnswer }),
      })),
    });
  }

  /** The owner answered the seam check: the to-spec Run resumes in the same session. */
  async function resumeAfterSeamCheck(item: SeamCheckItem, text: string, from: Surface): Promise<CommandResult> {
    const order = save(withRun(orders.get(item.orderId)!, item.runId, { status: "Running" }));
    await closeInboxItem(item, { outcome: "Answered", from, comment: text });
    try {
      await ports.agentRunner.resumeRun(item.runId, text);
    } catch (error) {
      await failRun(item.runId, `Could not resume the Run: ${errorText(error)}`);
    }
    return { ok: true, orderId: order.id };
  }

  /**
   * Reads the Tickets the Ticketing Run proposed and publishes them (`publishTickets`).
   * Tickets that can't be read or are refused (a repo outside the Order,
   * repos waiting on each other) send the PM back to re-split them, in the
   * same session, up to MAX_TICKET_RESPLITS times.
   */
  async function cutTickets(order: OrderView, summary: string, runId: string): Promise<void> {
    const mergeOrder = order.spec === undefined ? undefined : specMergeOrder(order.spec.body, order.targetRepos);
    const parsed = parseProposedTickets(summary, { targetRepos: order.targetRepos, ...(mergeOrder !== undefined && { mergeOrder: mergeOrder.repos }) });
    const proposal = "error" in parsed ? parsed : (mergedRepoRefusal(order, parsed.tickets) ?? parsed);
    if ("error" in proposal) {
      const done = resplits.get(runId) ?? 0;
      if (done >= MAX_TICKET_RESPLITS) {
        resplits.delete(runId);
        await post(order, { author: "Factory", text: `Couldn't read the Tickets from the Ticketing Run: ${proposal.error}` });
        return;
      }
      resplits.set(runId, done + 1);
      if (!(await continueFinishedRun(order, runId, resplitPrompt(proposal.error)))) return;
      await post(orders.get(order.id)!, {
        author: "Factory",
        text: `Couldn't read the Tickets from the Ticketing Run: ${proposal.error} The PM re-splits them (${done + 1} of ${MAX_TICKET_RESPLITS}).`,
      });
      return;
    }
    resplits.delete(runId);
    await publishTickets(order, proposal.tickets);
  }

  /**
   * Publishes a small Order's approved Ticket, exactly once however often it
   * is asked to: at the approval, after a restart, and again on the Foreman's
   * timer while the tracker refuses it. Any other Order has none to publish.
   */
  async function publishPlannedTicket(orderId: string): Promise<void> {
    const order = orders.get(orderId)!;
    const plan = order.smallOrderPlan;
    if (order.phase !== "Ticketing" || plan === undefined) return;
    // The approval is on disk before the tracker hears of the Ticket: a restart then never finds the Gate open
    // again with its Ticket already published.
    await checkpoint();
    let ticket: TicketView;
    try {
      ticket = (await alreadyPublished(order, plan.ticket)) ?? (await publishTicket(order, plan.ticket, []));
    } catch (error) {
      if (plan.refusalTold) return;
      await post(save({ ...order, smallOrderPlan: { ...plan, refusalTold: true } }), { author: "Factory", text: unpublishedText(error) });
      return;
    }
    const { smallOrderPlan: _, ...current } = orders.get(orderId)!;
    await startBuilding(current, [ticket], "Published the small Order's one Ticket.");
    // The owner may have closed the Ticket by hand before the factory took it up.
    await verifyIfAllDone(orderId);
  }

  /**
   * A small Order's Ticket when the tracker already has it, by its title or
   * its text: published just before the factory went down, or by a call that
   * failed all the same. The tracker says whether it's open; the rest is as
   * approved.
   */
  async function alreadyPublished(order: OrderView, planned: ProposedTicket): Promise<TicketView | undefined> {
    const onTracker = await repoTracker(order, planned.repo).listTickets({ labels: [orderLabel(order.id)], state: "all" });
    const candidates = onTracker.filter((ticket) => ticket.id !== order.spec?.ticketId);
    // A tracker may keep a text with other line ends, or none after the last line.
    const text = (body: string) => body.replaceAll("\r\n", "\n").trim();
    const ticket =
      candidates.find((candidate) => candidate.title === planned.title) ??
      candidates.find((candidate) => text(planned.body) !== "" && text(candidate.body) === text(planned.body));
    return ticket && { ...ticketView(planned, ticket.id, [...ticket.blockedBy]), state: ticket.state === "closed" ? "Done" : "Blocked" };
  }

  /** A Ticket just published. Whether it is Ready is the tracker's Frontier's call, made when the Order is reconciled. */
  function ticketView(proposed: ProposedTicket, id: string, blockedBy: readonly string[]): TicketView {
    return {
      id,
      targetRepo: proposed.repo,
      title: proposed.title,
      roles: proposed.roles,
      risk: proposed.risk,
      areas: proposed.areas,
      ...(proposed.touches.length > 0 ? { touches: proposed.touches } : {}),
      blockedBy,
      state: "Blocked",
    };
  }

  /** Creates the Ticket in its own repo's tracker; a blocker in another repo goes to it as owner/name#n. */
  async function publishTicket(order: OrderView, proposed: ProposedTicket, blockedBy: readonly string[]): Promise<TicketView> {
    const { id } = await repoTracker(order, proposed.repo).createTicket({
      title: proposed.title,
      body: proposed.body,
      labels: [READY_FOR_AGENT, orderLabel(order.id), ...proposed.roles.map(roleLabel)],
      blockedBy,
    });
    return ticketView(proposed, id, blockedBy);
  }

  function unpublishedText(error: unknown): string {
    return `Couldn't publish the Tickets to the tracker: ${errorText(error)}`;
  }

  /**
   * Publishes the Tickets a Ticketing Run cut, each in its own repo's
   * tracker, blockers first, then starts building them. When the tracker
   * refuses one, the owner is told and the Order stays in Ticketing.
   */
  async function publishTickets(order: OrderView, planned: readonly ProposedTicket[]): Promise<void> {
    const ids = new Map<string, string>();
    const tickets: TicketView[] = [];
    const derived = derivedEdges(planned);
    try {
      for (const proposed of planned) {
        const sequencedAfter = derived.get(proposed.key)!.map((edge) => ({ ticketId: ids.get(edge.after)!, reason: edge.reason }));
        const ticket = await publishTicket(order, proposed, [...proposed.blockedBy.map((key) => ids.get(key)!), ...sequencedAfter.map((edge) => edge.ticketId)]);
        ids.set(proposed.key, ticket.id);
        tickets.push({ ...ticket, ...(sequencedAfter.length > 0 ? { sequencedAfter } : {}) });
      }
    } catch (error) {
      await post(order, { author: "Factory", text: unpublishedText(error) });
      return;
    }
    const current = orders.get(order.id)!;
    // A rejected merge Gate cuts more Tickets; the ones already built stay.
    const cut = current.tickets.length > 0 ? `Cut ${tickets.length} more Tickets from your comment.` : `Cut ${tickets.length} Tickets from the spec.`;
    await startBuilding(current, tickets, [cut, ...mergeOrderLines(repoDependencies(planned), order.targetRepos)].join(" "));
  }

  /** The Order's Tickets are on the tracker: it moves to Building with them, `said` in its conversation, and its Frontier starts. */
  async function startBuilding(order: OrderView, published: readonly TicketView[], said: string): Promise<void> {
    const building = save({ ...order, phase: "Building", tickets: [...order.tickets, ...published] });
    await emit({ type: "OrderPhaseChanged", at: now(), order: building });
    await post(building, { author: "Factory", text: said });
    await budget.ticketsCut(order.id, published);
    await reconcile();
  }

  /** Updates one of the Order's Tickets and tells every Surface. */
  async function changeTicket(order: OrderView, ticketId: string, change: Partial<TicketView>): Promise<OrderView> {
    const changed = save({
      ...order,
      tickets: order.tickets.map((ticket) => (ticket.id === ticketId ? { ...ticket, ...change } : ticket)),
    });
    await emit({ type: "TicketStateChanged", at: now(), order: changed, ticketId });
    return changed;
  }

  /** A Ticket's reviewed work landed: the Ticket is done, which may free its dependents and the Order. */
  async function completeTicket(
    order: OrderView,
    ticketId: string,
    summary: string,
    commits: readonly CommitSummary[],
  ): Promise<void> {
    const { evidenceMap, citedTests } = order.tickets.find((ticket) => ticket.id === ticketId) ?? {};
    const landing = [summary, ...(evidenceMap === undefined ? [] : [describeEvidenceMap(evidenceMap, citedTests)])].filter((part) => part !== "").join("\n\n");
    try {
      if (landing !== "") await ticketTracker(order, ticketId).comment(ticketId, landing);
      await ticketTracker(order, ticketId).closeTicket(ticketId);
    } catch (error) {
      const posted = await post(order, {
        author: "Factory",
        text: `Couldn't close Ticket ${ticketName(order, ticketId)} on the tracker: ${errorText(error)}`,
      });
      await changeTicket(posted, ticketId, { state: "Failed" });
      await reconcile();
      return;
    }
    await changeTicket(order, ticketId, { state: "Done", commits });
    await verifyIfAllDone(order.id);
    await reconcile();
  }

  /** When every Ticket of a building Order is done, the Order moves to Verifying: its changelog entry first, if it writes one, then the Verifier. */
  async function verifyIfAllDone(orderId: string): Promise<void> {
    const done = orders.get(orderId)!;
    if (done.phase !== "Building" && done.phase !== "Paused") return;
    if (done.tickets.length === 0 || !done.tickets.every((ticket) => ticket.state === "Done")) return;
    const verifying = save({ ...done, phase: "Verifying" });
    await emit({ type: "OrderPhaseChanged", at: now(), order: verifying });
    await post(verifying, { author: "Factory", text: `All ${done.tickets.length} Tickets are done.` });
    await budget.startWhenAllowed(orders.get(orderId)!, async () => {
      if (!(await changelog.start(orderId))) await holdout.startRound(orderId);
    });
  }

  /**
   * Ticket Runs working now, across every Order. A Run waiting on the owner's
   * answer isn't working (its agent session is saved, not running), so it
   * leaves its place to the next Frontier Ticket. An answered Run resumes at
   * once, even if that briefly puts one more Run over the limit.
   */
  function activeTicketRuns(): number {
    let active = 0;
    for (const order of orders.values()) {
      active += order.runs.filter((run) => run.ticketId !== undefined && run.status === "Running").length;
    }
    return active;
  }

  /**
   * The reconcile loop: brings every building Order's Tickets up to date with
   * the tracker's Frontier and dispatches Ready Tickets, oldest Order first,
   * while fewer than the maximum Ticket Runs are working. A Ticket only ever
   * leaves Ready by being dispatched, so it gets exactly one Implementer Run.
   * An Order left with nothing to do but wait on the owner's answers pauses.
   */
  async function reconcile(): Promise<void> {
    for (const building of [...orders.values()].filter((order) => order.phase === "Building")) {
      const { id, targetRepos } = building;
      // Each Target Repo's tracker has the Frontier of that repo's Tickets.
      const frontiers = new Map<string, readonly Ticket[]>();
      try {
        for (const targetRepo of targetRepos) frontiers.set(targetRepo, await repoTracker(building, targetRepo).frontier({ labels: [orderLabel(id)], state: "open" }));
      } catch (error) {
        console.error(`Foreman could not read the Frontier of Order ${id}`, error);
        continue;
      }
      const onFrontier = (ticket: TicketView) => frontiers.get(ticket.targetRepo)?.find((candidate) => candidate.id === ticket.id);
      for (const ticket of orders.get(id)!.tickets) {
        if (ticket.state === "Blocked" && onFrontier(ticket) !== undefined) {
          await changeTicket(orders.get(id)!, ticket.id, { state: "Ready" });
        }
      }
      // Just before a Ticket Run of a repo: its sandbox image is there, or is built while its Tickets wait.
      const readyTickets = orders.get(id)!.tickets.filter((candidate) => candidate.state === "Ready");
      if (readyTickets.length > 0 && activeTicketRuns() < budget.settings().maxConcurrentRuns) {
        for (const targetRepo of new Set(readyTickets.map((ticket) => ticket.targetRepo))) await sandboxImages.prepare(targetRepo);
      }
      // While a cap holds the Order's new Runs, or a Readiness check its Building, its Tickets stay Ready.
      const ready = budget.mayStartRuns(id) && readiness.mayBuild(id) ? orders.get(id)!.tickets.filter((candidate) => candidate.state === "Ready") : [];
      for (const ticket of ready) {
        if (activeTicketRuns() >= budget.settings().maxConcurrentRuns) break;
        const published = onFrontier(ticket);
        // Without an Integration Branch no Ticket of the Order can start.
        if (published && !(await dispatch(orders.get(id)!, ticket, published))) break;
      }
      if (waitsOnlyOnTheOwner(orders.get(id)!)) {
        const paused = save({ ...orders.get(id)!, phase: "Paused" });
        await emit({ type: "OrderPhaseChanged", at: now(), order: paused });
        await post(paused, {
          author: "Factory",
          text: [...inbox.values()].some((item) => isMcpAskItem(item) && item.orderId === id)
            ? "Paused: every remaining Ticket waits on you in the Inbox, to answer a Question or decide on an MCP call."
            : "Paused: every remaining Ticket waits on your answer to a Question in the Inbox.",
        });
      }
    }
  }

  /**
   * Starts the Ticket's one Implementer Run, on a branch cut from the Order's
   * Integration Branch. If it can't start, the Ticket stays Ready for the next
   * reconcile. Returns false if the Order has no Integration Branch and can't get one.
   */
  async function dispatch(order: OrderView, ticket: TicketView, published: Ticket): Promise<boolean> {
    const baseBranch = await ensureIntegrationBranch(order, ticket.targetRepo);
    if (baseBranch === undefined) return false;
    const secrets = await runSecrets.devValues(order, ticket.targetRepo);
    const finishCheck = await finishChecks.plan(order, ticket.id);
    const diffCheck = await diffChecks.forPass(order, published);
    const attempt = nextAttempt(orders.get(order.id)!, ticket.id);
    const started = await launchRun(
      orders.get(order.id)!,
      {
        ...(await readingOtherRepos(
          orders.get(order.id)!,
          ticket.targetRepo,
          implementerPassRequest(ticket.roles, ticket.id, await implementerPassPrompt(order, published, ticket.roles), baseBranch),
        )),
        ...(Object.keys(secrets).length > 0 && { secrets }),
        ...(finishCheck.request && { finishCheck: finishCheck.request }),
        diffCheck: diffCheck.rules,
        criteriaCount: acceptanceCriteria(published.body).length,
      },
      { ticketId: ticket.id, attempt, ...(diffCheck.problem !== undefined && { diffCheckProblem: diffCheck.problem }) },
      "implementer",
    );
    if (!started) return true;
    const runId = started.runs.at(-1)!.id;
    await emit({ type: "RunStarted", at: now(), order: started, runId });
    await changeTicket(started, ticket.id, { state: "Running", runId });
    await finishChecks.started(orders.get(order.id)!, runId, finishCheck);
    return true;
  }

  /**
   * The Order's Integration Branch: one per Target Repo, under the same name,
   * each created in its repo before the Order's first Ticket Run, so every
   * Implementer can read the others' (#208). A Ticket's repo gets it again
   * before that repo's Ticket Runs, should it lack it (creating it again does
   * nothing). Undefined if it can't be created.
   */
  async function ensureIntegrationBranch(order: OrderView, targetRepo: string): Promise<string | undefined> {
    const branch = order.integrationBranch ?? integrationBranchOf(order.id);
    const repos = order.integrationBranch === undefined ? [...new Set([...order.targetRepos, targetRepo])] : targetRepo === order.targetRepo ? [] : [targetRepo];
    try {
      for (const repo of repos) await ports.repo.createBranch(repo, branch);
    } catch (error) {
      await post(order, { author: "Factory", text: `Couldn't create the Integration Branch: ${errorText(error)}` });
      return undefined;
    }
    if (order.integrationBranch === undefined) save({ ...orders.get(order.id)!, integrationBranch: branch });
    return branch;
  }

  function roleOf(order: OrderView, runId: string): string {
    return order.runs.find((run) => run.id === runId)?.role.toUpperCase() ?? "agent";
  }

  /**
   * Restart recovery (ADR-0009): picks up from the last checkpoint, then
   * brings it in line with the outside world. Runs the agent runner still
   * has carry on; the work of Runs it lost starts again. The tracker's word
   * on the Order's Tickets wins. Timers (retries, the plan limit's reset, the
   * merge Gate's Checks, stalls) are set again, and every Order that was
   * between steps takes its next one. Nothing is read from the event log.
   */
  async function recover(): Promise<void> {
    // First, before any Run is reattached or its work starts again in a new sandbox (and before its worktree is
    // reused): the sandboxes a killed factory left at work stop, so their agents don't work beside the new Runs.
    try {
      await ports.agentRunner.stopLeftoverSandboxes?.();
    } catch (error) {
      console.warn("Foreman could not stop the sandboxes an earlier factory process left running", error);
    }
    let saved: unknown;
    try {
      saved = await ports.stateStore.load();
    } catch (error) {
      // Better to run without saving than to overwrite a checkpoint that couldn't be read.
      console.error("Foreman could not read its checkpoint, so it starts empty and won't save one", error);
      await sandboxImages.start();
      return;
    }
    checkpointing = true;
    const restored = readCheckpoint(saved);
    if (restored) await restore(restored);
    else await sandboxImages.start();
    if (options.carriedSettings !== undefined) budget.carry(options.carriedSettings);
    armReconcileTick();
  }

  async function restore(checkpoint: Checkpoint): Promise<void> {
    for (const saved of checkpoint.orders) {
      // Orders saved before Orders had several Target Repos (and Tickets one) read as one-repo Orders.
      const order = withOrderRepos(saved);
      orders.set(order.id, order);
      for (const run of order.runs) runOrders.set(run.id, order.id);
    }
    for (const saved of checkpoint.inbox) {
      // Checkpoints from before the Cost rename call a cap item's Cost spentUsd.
      const { spentUsd, ...rest } = saved as InboxItem & { spentUsd?: number };
      const item = (spentUsd === undefined ? saved : { ...rest, costUsd: spentUsd }) as InboxItem;
      inbox.set(item.id, item);
    }
    for (const [runId, step] of checkpoint.pmSteps) {
      if (typeof step === "object") feedback.set(runId, { comment: step.feedback, ...(step.targetRepo !== undefined && { targetRepo: step.targetRepo }) });
      pmSteps.set(runId, typeof step === "object" ? "tickets" : step);
    }
    budget.restore(checkpoint.budget);
    reviews.restore(checkpoint.reviews);
    mergeGate.restore(checkpoint.mergeGate);
    retro.restore(checkpoint.retro);
    onboarding.restore(checkpoint.onboarding);
    for (const [ticketKey, pass] of checkpoint.passSummaries ?? []) passSummaries.set(ticketKey, pass);
    orderDeletion.restore(checkpoint.deletedOrders);
    sandboxImages.restore(checkpoint.sandboxImages);
    orderBlocked.restore(checkpoint.orderBlocked, inbox.values());
    await mcpConnections.restore(checkpoint.factoryMcpConnections);
    mcpTroubleNotices.restore(checkpoint.mcpTroubleNotices, new Set(orders.keys()));
    readiness.restore(checkpoint.readiness);
    await readiness.removeLeftovers([...orders.values()]);
    // Before any Run starts again: which image it starts in, or that every Run waits for the Base image.
    await sandboxImages.start();

    const open = () => [...orders.values()].filter((order) => order.phase !== "Closed" && order.phase !== "Abandoned");
    /** Orders whose lost Runs' work was started again: they have taken their next step. */
    const lostRuns = new Map<string, RunView[]>();
    for (const order of open()) {
      const lost = await reattachRuns(order);
      if (lost.length > 0) {
        lostRuns.set(order.id, lost);
        await loseRuns(order.id, lost);
      }
    }
    for (const order of open()) {
      // Every Run still at work is watched for stalls again.
      save(orders.get(order.id)!);
      await syncTickets(order.id);
      await deriveDossier(order.id);
      const lost = lostRuns.get(order.id);
      if (lost === undefined) await takeNextStep(order.id);
      else for (const run of lost) await startWorkAgain(order.id, run);
      await resumeHeldSteps(order.id);
    }
    // An Order an earlier factory closed at its cap may still ask whether to continue.
    for (const order of [...orders.values()]) if (order.phase === "Closed") await budget.orderClosed(order.id);
    // Also of Orders that closed with a Question left open.
    for (const orderId of [...orders.keys()]) await withdrawForDoneTickets(orderId);
    await pauses.restore(checkpoint.pauses);
    await repoQueue.releaseAll();
    // Now that every Run was taken up again: a check that ends at once may start the Order's Building.
    await readiness.recover(open());
    await reconcile();
  }

  /** Hands each Run the Order counts as working or waiting back to the agent runner. Returns the Runs it lost. */
  async function reattachRuns(order: OrderView): Promise<RunView[]> {
    const lost: RunView[] = [];
    for (const run of order.runs.filter((candidate) => candidate.status === "Running" || candidate.status === "WaitingOnOwner")) {
      // A waiting Implementer or Verifier gets its dev values again for its later turns; no runner keeps them.
      const getsSecrets = run.status === "WaitingOnOwner" && ((run.ticketId !== undefined && run.reviewer !== true) || run.role === VERIFIER_ROLE);
      const secrets = getsSecrets ? await runSecrets.devValues(orders.get(order.id)!, run.worksIn ?? ticketRepo(order, run.ticketId)) : {};
      let state: ReattachedRun;
      try {
        state = await ports.agentRunner.reattach(
          run.id,
          (event) => serially(() => onRunEvent(event)),
          Object.keys(secrets).length > 0 ? { secrets } : {},
        );
      } catch (error) {
        console.error(`Foreman could not re-attach Run ${run.id}`, error);
        state = "lost";
      }
      if (state === "working" && run.status === "WaitingOnOwner") {
        // It was resumed just before the factory went down: it works on.
        save(withRun(orders.get(order.id)!, run.id, { status: "Running" }));
      } else if (state === "waiting" && run.status === "Running") {
        // It asked just as the factory went down, and nobody heard the question: start its work again.
        try {
          await ports.agentRunner.stopRun(run.id);
        } catch (error) {
          console.error(`Foreman could not stop Run ${run.id}`, error);
        }
        lost.push(run);
      } else if (state === "lost") {
        lost.push(run);
      }
    }
    return lost;
  }

  /** The Runs the restart lost are interrupted, and whatever waited on them in the Inbox is withdrawn. */
  async function loseRuns(orderId: string, lost: readonly RunView[]): Promise<void> {
    for (const run of lost) {
      const reason = run.status === "WaitingOnOwner" ? LOST_WAITING_REASON : RESTARTED_REASON;
      const order = orders.get(orderId)!;
      const failed = save(
        withRun({ ...order, awaitingAnswer: run.ticketId === undefined ? false : order.awaitingAnswer }, run.id, {
          status: "Interrupted",
          failure: reason,
        }),
      );
      await emit({ type: "RunFailed", at: now(), order: failed, runId: run.id, reason });
      for (const item of [...inbox.values()]) {
        if ((isTicketRunItem(item) || item.kind === "SeamCheck") && item.runId === run.id) {
          await closeInboxItem(item, { outcome: "Withdrawn", comment: reason });
          if (item.kind === "Question") await untagNeedsInfo(orders.get(item.orderId)!, item.ticketId);
        }
      }
    }
    const runs = lost.length === 1 ? `its ${lost[0]!.role.toUpperCase()} Run` : `${lost.length} of its Runs`;
    await post(orders.get(orderId)!, { author: "Factory", text: `The factory restarted and lost ${runs}. Their work starts again.` });
  }

  async function untagNeedsInfo(order: OrderView, ticketId: string): Promise<void> {
    try {
      await ticketTracker(order, ticketId).removeLabels(ticketId, [NEEDS_INFO]);
    } catch (error) {
      console.error(`Foreman could not take needs-info off Ticket ${ticketId}`, error);
    }
  }

  /**
   * The tracker is the control plane: the Order's Tickets are brought in line
   * with it (see `ticketsFromTracker`). A Ticket whose Run is gone goes back
   * to Ready, a Retrying one waits out what is left of its backoff, and an
   * Order whose Tickets were all published before the factory went down
   * moves on to Building. A small Order's one Ticket isn't adopted here:
   * `publishPlannedTicket` takes it up with what the owner approved.
   */
  async function syncTickets(orderId: string): Promise<void> {
    const order = orders.get(orderId)!;
    if (!["Ticketing", "Building", "Paused", "Verifying", "MergeGate"].includes(order.phase) || order.smallOrderPlan !== undefined) return;
    // Each Target Repo's tracker has that repo's Tickets.
    let tickets = order.tickets;
    let changed = false;
    for (const targetRepo of order.targetRepos) {
      let published: readonly Ticket[];
      try {
        published = await repoTracker(order, targetRepo).listTickets({ labels: [orderLabel(orderId)], state: "all" });
      } catch (error) {
        console.error(`Foreman could not read the Tickets of Order ${orderId}`, error);
        published = [];
      }
      const synced = ticketsFromTracker({ ...order, tickets }, targetRepo, published);
      tickets = synced.tickets;
      changed ||= synced.changed;
    }
    if (changed) {
      const synced = save({ ...order, tickets });
      for (const ticket of synced.tickets) {
        if (order.tickets.find((before) => before.id === ticket.id)?.state === ticket.state) continue;
        await emit({ type: "TicketStateChanged", at: now(), order: synced, ticketId: ticket.id });
      }
    }
    const active = (ticketId: string) =>
      orders.get(orderId)!.runs.some((run) => run.ticketId === ticketId && (run.status === "Running" || run.status === "WaitingOnOwner"));
    const asked = (ticketId: string) => [...inbox.values()].some((item) => item.kind === "Question" && item.ticketId === ticketId);
    for (const ticket of orders.get(orderId)!.tickets) {
      const stale =
        ((ticket.state === "Running" || ticket.state === "InReview") && !active(ticket.id) && heldStep(orders.get(orderId)!, ticket) === undefined) ||
        (ticket.state === "NeedsInfo" && !asked(ticket.id));
      if (stale) {
        reviews.forget(orderId, ticket.id);
        await changeTicket(orders.get(orderId)!, ticket.id, { state: "Ready" });
      } else if (ticket.state === "Retrying" && ticket.retryAt !== undefined) {
        const wait = Math.max(0, new Date(ticket.retryAt).getTime() - ports.clock.now().getTime());
        ports.clock.setTimer(wait, () => serially(() => retryTicket(orderId, ticket.id)));
      }
    }
    const current = orders.get(orderId)!;
    const adopted = current.tickets.length > order.tickets.length;
    if (current.phase === "Ticketing" && adopted && !hasActiveRun(current)) {
      const building = save({ ...current, phase: "Building" });
      await emit({ type: "OrderPhaseChanged", at: now(), order: building });
    }
    await resumeUnlessWaitingOnQuestions(orderId);
    await verifyIfAllDone(orderId);
  }

  /**
   * The step a Running or InReview Ticket was due to take when the factory
   * went down, held (an Order cap, the monthly ceiling) or about to start: its
   * latest Run finished and nothing has started since. An Implementer pass's
   * finish (the Diff check, evidence check and Reviewers that follow it), or
   * its review round's (a contradicted Reviewer asked again, the round's end),
   * or its due conflict pass (see landing.ts).
   * Undefined when there is none, or the Foreman can't take it again.
   */
  function heldStep(
    order: OrderView,
    ticket: TicketView,
  ): { readonly kind: "pass"; readonly run: RunView; readonly summary: string } | { readonly kind: "review" } | { readonly kind: "conflict" } | undefined {
    if (ticket.state !== "Running" && ticket.state !== "InReview") return undefined;
    if (ticket.conflict !== undefined) return { kind: "conflict" };
    const runs = order.runs.filter((run) => run.ticketId === ticket.id);
    if (runs.some((run) => run.status === "Running" || run.status === "WaitingOnOwner")) return undefined;
    const latest = runs.at(-1);
    // The Second-vendor Reviewer's next try was held or about to start.
    if (latest?.secondVendor !== undefined && latest.status === "Failed") return reviews.inProgress(order.id, ticket.id) ? { kind: "review" } : undefined;
    if (latest?.status !== "Finished") return undefined;
    if (latest.reviewer === true) return reviews.inProgress(order.id, ticket.id) ? { kind: "review" } : undefined;
    const pass = passSummaries.get(`${order.id}#${ticket.id}`);
    return pass?.runId === latest.id ? { kind: "pass", run: latest, summary: pass.summary } : undefined;
  }

  /**
   * After a restart, each Ticket whose next step was held or about to start
   * takes it again (ADR-0009): the held starts lived only in memory. Each
   * starts when the Order may start Runs, as it would have.
   */
  async function resumeHeldSteps(orderId: string): Promise<void> {
    for (const ticket of orders.get(orderId)!.tickets) {
      const order = orders.get(orderId)!;
      // A round with Reviewers at work may still have a contradicted one to ask again.
      if (ticket.state === "InReview" && reviews.inProgress(orderId, ticket.id)) {
        await reviews.resume(orderId, ticket.id);
        continue;
      }
      const step = heldStep(order, ticket);
      if (step?.kind === "conflict") await landing.resume(orderId, ticket.id);
      if (step?.kind === "pass") await diffChecks.finished(order, step.run, step.run.branch, step.summary, true);
    }
  }

  /** The Brain holds the Order's Dossier even if the factory went down before it noted the path. */
  async function deriveDossier(orderId: string): Promise<void> {
    const order = orders.get(orderId)!;
    if (order.dossier !== undefined || isBeforeDossier(order)) return;
    try {
      const path = dossierPath(order);
      if ((await brain.read(path)) !== undefined) dossierWritten(orderId, path);
    } catch (error) {
      console.error(`Foreman could not look for the Dossier of Order ${orderId}`, error);
    }
  }

  function hasActiveRun(order: OrderView): boolean {
    return order.runs.some((run) => run.status === "Running" || run.status === "WaitingOnOwner");
  }

  /** True while the Order waits on the owner at a Gate or a decision about the whole Order. */
  function waitsOnOwner(orderId: string): boolean {
    const kinds: readonly InboxItemKind[] = [
      "SpecGate",
      "SeamCheck",
      "Onboarding",
      "MergeGate",
      "PostMergeChecks",
      "VerifyingEscalation",
      "VerifierFailed",
      "SpecConflict",
      "CreateRepo",
      // A Run of the Order's own the sandbox gateway kept from starting starts again only on the owner's Retry.
      "SandboxGatewayDown",
      // So does a failed PM or Onboarding Run.
      "RunFailed",
    ];
    return [...inbox.values()].some((item) => item.orderId === orderId && kinds.includes(item.kind));
  }

  /**
   * An Order that was between steps when the factory went down (a Run it
   * held to start, a step that was about to begin) takes its next step now.
   * One with a Run at work or a Gate open waits for that, as before. Building
   * Orders are the reconcile loop's.
   */
  async function takeNextStep(orderId: string): Promise<void> {
    const order = orders.get(orderId)!;
    // An open merge Gate waits on the owner, but a Local repo's local tests that were running must run again.
    if (waitsOnOwner(orderId) && order.phase !== "MergeGate") return;
    switch (order.phase) {
      case "Intake":
        if (order.queued === undefined && !hasActiveRun(order)) await admit(order);
        return;
      case "Onboarding":
        await onboarding.recover(order);
        return;
      case "Grilling": {
        if (hasActiveRun(order) || order.awaitingAnswer) return;
        // A small Order's spec the tracker refused: its plan is still good.
        if (order.smallOrderPlan !== undefined) {
          await specGate.publish(order, order.smallOrderPlan.spec, order.smallOrderPlan.ticket);
          return;
        }
        const last = order.runs.filter((run) => run.role === PM_ROLE).at(-1);
        const step = last === undefined ? undefined : pmSteps.get(last.id);
        // A finished grilling goes on to the spec; a spec Run cut off (the plan limit, Claude's account) writes it afresh.
        const specNext = step === "spec" || (step === "grilling" && last!.status === "Finished");
        if (specNext) await budget.startWhenAllowed(order, () => startSpec(orders.get(orderId)!));
        else await budget.startWhenAllowed(order, () => startGrilling(orders.get(orderId)!, resumedGrillingPrompt(order)));
        return;
      }
      case "SpecGate": {
        // Its Gate has no item. A recorded rejection is grilled again. Without one, nobody knows that the owner decided
        // anything (publishing the spec broke off, or an older factory's approval or rejection did), so they are asked.
        if (order.specRejection !== undefined) await regrillRejected(order);
        else await specGate.open(order);
        return;
      }
      case "Ticketing": {
        if (hasActiveRun(order)) return;
        const last = order.runs.filter((run) => pmSteps.get(run.id) === "tickets").at(-1);
        const given = last === undefined ? undefined : feedback.get(last.id);
        if (given !== undefined) await budget.startWhenAllowed(order, () => startFeedbackTicketing(orders.get(orderId)!, given.comment, given.targetRepo));
        else await ticketApprovedSpec(order);
        return;
      }
      case "Verifying":
        if (await changelog.recover(orderId)) return;
        await holdout.recover(orderId);
        return;
      case "MergeGate":
        await mergeGate.recover(orderId);
        return;
      case "Retro":
        await retro.recover(orderId);
        return;
      default:
        return;
    }
  }

  /**
   * The reconcile loop also runs on its own every `reconcileEveryMs`, not
   * only after events, so changes made on the tracker by hand (a blocker
   * closed, a Ticket reopened) and Ticket Runs that couldn't start are picked
   * up without waiting for the next event. First, a small Order's Ticket the
   * tracker refused is published again, and a Ticket the owner closed while its
   * Question was open is taken as done.
   */
  function armReconcileTick(): void {
    const every = options.reconcileEveryMs ?? DEFAULT_RECONCILE_EVERY_MS;
    if (every <= 0) return;
    ports.clock.setTimer(every, () =>
      serially(async () => {
        armReconcileTick();
        for (const orderId of [...orders.keys()]) await publishPlannedTicket(orderId);
        await takeClosedTicketsWithQuestions();
        await reconcile();
        await mergeDetection.detect();
        await mergeGate.retryDeliveries();
      }),
    );
  }

  /** On the same timer: a Delivered branch, or a PR that needs a review, closes its Inbox item as approved once the owner merged it. */
  const mergeDetection = createMergeDetection({
    repoHost: ports.repoHost,
    inbox: () => [...inbox.values()],
    targetRepoOf: (orderId) => orders.get(orderId)!.targetRepo,
    mergeGateApproved: (item) => mergeGate.approved(item),
    onboardingResolved: (item, decision) => onboarding.resolve(item, decision),
  });

  async function startOrder(command: StartOrder, origin?: OrderOrigin): Promise<CommandResult> {
    // The single targetRepo field is the one-repo form callers used before Orders had several.
    const typed = command.targetRepos ?? (typeof command.targetRepo === "string" ? [command.targetRepo] : undefined);
    if (typeof command.request !== "string" || !Array.isArray(typed) || !typed.every((repo) => typeof repo === "string")) {
      return { ok: false, error: "StartOrder needs a request and a Target Repo." };
    }
    const request = command.request.trim();
    if (request === "") return { ok: false, error: "An Order needs a request." };
    if (command.slackThread !== undefined && !isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }
    const chosen = await chooseTargetRepos(ports.localRepos, typed);
    if (!chosen.ok) return chosen;
    const missing: string[] = [];
    for (const targetRepo of chosen.targetRepos) {
      const ready = await readyLocalRepo(ports, targetRepo);
      if (!ready.ok) return ready;
      const standing = await repoCreation.standing(targetRepo);
      if (!standing.ok) return standing;
      if (standing.missing) missing.push(targetRepo);
    }

    const at = now();
    const order = save({
      id: randomUUID(),
      request,
      targetRepo: chosen.targetRepos[0]!,
      targetRepos: chosen.targetRepos,
      ...(chosen.localPath !== undefined && { localPath: chosen.localPath }),
      phase: "Intake",
      createdAt: at,
      startedFrom: origin ?? (command.slackThread ? "slack" : "ui"),
      ...(command.slackThread && {
        slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
      }),
      conversation: [],
      awaitingAnswer: false,
      runs: [],
      tickets: [],
      planning: "undecided",
      cost: { total: NO_COST, byRole: [] },
      costCapUsd: budget.settings().orderCapUsd,
    });
    await emit({ type: "OrderCreated", at, order });
    await pauses.joinClaudeAccountHold(order);
    if (missing.length > 0) await repoCreation.ask(order, missing);
    else if (!(await repoQueue.waits(order))) await admit(order);
    return { ok: true, orderId: order.id };
  }

  /**
   * The grilling PM's proposed Target Repo, as the round offers it to the
   * owner: resolved like a typed one. One the Order can't take is left out,
   * and the owner told why; one it already has is left out silently.
   */
  async function checkProposedRepo(order: OrderView, proposed: ProposedRepo | undefined): Promise<{ order: OrderView; proposedRepo?: ProposedRepo }> {
    if (proposed === undefined) return { order };
    const refused = (why: string) => post(order, { author: "Factory", text: `The PM proposed adding ${proposed.targetRepo} as a Target Repo, which can't be added: ${why}` });
    if (targetReposFixed(order)) return { order: await refused("an Order's Target Repos are fixed once its spec is approved.") };
    const chosen = await chooseTargetRepos(ports.localRepos, [...order.targetRepos, proposed.targetRepo]);
    if (!chosen.ok) return { order: await refused(chosen.error) };
    if (chosen.targetRepos.length === order.targetRepos.length) return { order };
    return { order, proposedRepo: { ...proposed, targetRepo: chosen.targetRepos.at(-1)! } };
  }

  /**
   * The owner accepted the round's proposed Target Repo: it can't be added
   * when the repo isn't ready, doesn't exist, or has no room in the per-repo
   * queue. Once added (recorded as `TargetRepoAdded`), the waiting grilling
   * Run stops, since its read-only repos were fixed when it started; the
   * repo's Onboarding runs if it needs one; then grilling starts again with
   * the transcript so far and every Target Repo in view.
   */
  async function addProposedRepo(order: OrderView, waiting: RunView, targetRepo: string, text: string, from: Surface): Promise<CommandResult> {
    if (targetReposFixed(order)) return { ok: false, error: "An Order's Target Repos are fixed once its spec is approved. Decline the proposed repo." };
    const ready = await readyLocalRepo(ports, targetRepo);
    if (!ready.ok) return ready;
    const standing = await repoCreation.standing(targetRepo);
    if (!standing.ok) return standing;
    if (standing.missing) return { ok: false, error: `${targetRepo} doesn't exist on GitHub, so it can't be added. Create it first, or decline it.` };
    const full = repoQueue.noRoomIn(order, targetRepo);
    if (full !== undefined) return { ok: false, error: `${full} Decline it, or answer again then.` };

    const answered = await post(withRun({ ...order, awaitingAnswer: false }, waiting.id, { status: "Stopped" }), { author: "Owner", text, from });
    try {
      await ports.agentRunner.stopRun(waiting.id);
    } catch (error) {
      console.error(`Foreman could not stop the grilling Run ${waiting.id}`, error);
    }
    const added = save({ ...answered, targetRepos: [...answered.targetRepos, targetRepo] });
    await emit({ type: "TargetRepoAdded", at: now(), order: added, targetRepo, from });
    const told = await post(added, { author: "Factory", text: `Added ${targetRepo} as a Target Repo.`, from });
    if (!(await onboarding.admit(told))) await goOnToGrilling(told, grillingWithAddedRepoPrompt(told, targetRepo));
    return { ok: true, orderId: order.id };
  }

  async function answer(command: Answer): Promise<CommandResult> {
    if (typeof command.text !== "string" || command.text.trim() === "") {
      return { ok: false, error: "An answer needs some text." };
    }
    if (!isSurface(command.from)) return { ok: false, error: "An answer must say which Surface it came from." };
    if (command.proposedRepo !== undefined && command.proposedRepo !== "accept" && command.proposedRepo !== "decline") {
      return { ok: false, error: "A proposed Target Repo is either accepted or declined." };
    }
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    const text = command.text.trim();
    const waiting = order.runs.find((run) => run.status === "WaitingOnOwner" && run.ticketId === undefined);
    const proposed = waiting === undefined ? undefined : proposedRepoOf(order);
    if (proposed === undefined && command.proposedRepo !== undefined) {
      return { ok: false, error: "This round proposes no Target Repo to accept or decline." };
    }
    if (proposed !== undefined && waiting !== undefined) {
      if (command.proposedRepo === undefined) {
        return { ok: false, error: `This round proposes adding ${proposed.targetRepo} as a Target Repo. Accept or decline it with your answer.` };
      }
      if (command.proposedRepo === "accept") return addProposedRepo(order, waiting, proposed.targetRepo, text, command.from);
      const answered = await post(withRun({ ...order, awaitingAnswer: false }, waiting.id, { status: "Running" }), { author: "Owner", text, from: command.from });
      await post(answered, { author: "Factory", text: `Didn't add ${proposed.targetRepo} as a Target Repo.`, from: command.from });
      try {
        await ports.agentRunner.resumeRun(waiting.id, `${text}\n\n(The owner declined adding ${proposed.targetRepo} as a Target Repo.)`);
      } catch (error) {
        await failRun(waiting.id, `Could not resume the Run: ${String(error)}`);
      }
      return { ok: true, orderId: order.id };
    }
    if (!order.awaitingAnswer || !waiting) {
      const questions = [...inbox.values()].filter(
        (item): item is QuestionItem | SeamCheckItem => isAnswerItem(item) && item.orderId === order.id,
      );
      if (questions.length === 1) return resumeAfterAnswer(questions[0]!, text, command.from);
      if (questions.length > 1) {
        return { ok: false, error: `${questions.length} Questions are open in this Order. Answer each one from its Inbox item.` };
      }
      return { ok: false, error: "The Order is not waiting for an answer right now." };
    }

    await post(withRun({ ...order, awaitingAnswer: false }, waiting.id, { status: "Running" }), {
      author: "Owner",
      text,
      from: command.from,
    });
    try {
      await ports.agentRunner.resumeRun(waiting.id, text);
    } catch (error) {
      await failRun(waiting.id, `Could not resume the Run: ${String(error)}`);
    }
    return { ok: true, orderId: order.id };
  }

  async function abandonOrder(command: AbandonOrder): Promise<CommandResult> {
    if (!isSurface(command.from)) return { ok: false, error: "Abandoning must say which Surface it came from." };
    const order = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!order) return { ok: false, error: "There is no such Order." };
    if (order.phase === "Abandoned") return { ok: false, error: "That Order is already abandoned." };
    if (order.phase === "Closed") return { ok: false, error: "That Order is already closed." };
    await abandon(order, command.from);
    return { ok: true, orderId: order.id };
  }

  /** Stops an open Order for good: its Runs stop, its Inbox items are withdrawn, and nothing it held will start. */
  async function abandon(order: OrderView, from: Surface): Promise<void> {
    budget.forget(order.id);
    const active = order.runs.filter((run) => run.status === "Running" || run.status === "WaitingOnOwner");
    for (const run of active) {
      try {
        await ports.agentRunner.stopRun(run.id);
      } catch (error) {
        console.error(`Foreman could not stop Run ${run.id}`, error);
      }
    }
    const { hold: _hold, queued: _queued, ...unpaused } = order;
    const abandoned = save({
      ...unpaused,
      phase: "Abandoned",
      awaitingAnswer: false,
      runs: order.runs.map((run) => (active.includes(run) ? { ...run, status: "Stopped" } : run)),
      tickets: order.tickets.map((ticket) =>
        ticket.state === "Running" || ticket.state === "InReview" || ticket.state === "NeedsInfo" || ticket.state === "Retrying"
          ? { ...ticket, state: "Stopped" }
          : ticket,
      ),
    });
    await emit({ type: "OrderPhaseChanged", at: now(), order: abandoned });
    await brainChanges.closeDossierOf(abandoned, "Abandoned");
    for (const item of [...inbox.values()].filter((candidate) => candidate.orderId === order.id)) {
      await closeInboxItem(item, { outcome: "Withdrawn", from });
    }
    await post(abandoned, { author: "Factory", text: "Order abandoned.", from });
    await mergeGate.abandoned(abandoned, from);
    await onboarding.abandoned(abandoned);
    for (const targetRepo of abandoned.targetRepos) await repoQueue.release(targetRepo);
  }

  const orderDeletion = createOrderDeletion({
    ...context,
    ports,
    order: (orderId) => orders.get(orderId),
    forget: (order) => forgetOrder(order),
  });

  /** Drops a deleted Order from everything the Foreman holds, so no view or checkpoint has it again. */
  function forgetOrder(order: OrderView): void {
    orders.delete(order.id);
    for (const run of order.runs) {
      runOrders.delete(run.id);
      pmSteps.delete(run.id);
      feedback.delete(run.id);
    }
    for (const ticketKey of [...passSummaries.keys()]) if (ticketKey.startsWith(`${order.id}#`)) passSummaries.delete(ticketKey);
    resolvedInbox = resolvedInbox.filter((item) => item.orderId !== order.id);
  }

  async function resolveInboxItem(command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
    if (!isSurface(command.from)) return { ok: false, error: "A decision must say which Surface it came from." };
    if (command.decision !== "approve" && command.decision !== "reject") {
      return { ok: false, error: "The decision must be approve or reject." };
    }
    const item = typeof command.itemId === "string" ? inbox.get(command.itemId) : undefined;
    if (!item) return { ok: false, error: "That Inbox item is already resolved, or there is no such item." };
    if (isAnswerItem(item)) return { ok: false, error: `A ${item.kind === "SeamCheck" ? "seam check" : "Question"} needs an answer, not a decision.` };
    const comment = typeof command.comment === "string" ? command.comment.trim() : "";
    const resolve = decide[item.kind] as Decide<typeof item.kind>;
    return resolve(item as never, command, comment);
  }

  type Decide<K extends DecisionItemKind> = (
    item: Extract<InboxItem, { kind: K }>,
    command: ResolveInboxItem,
    comment: string,
  ) => Promise<CommandResult<ResolveInboxItem>>;

  /** How the Foreman carries out the owner's decision on each kind of item. */
  const decide: { readonly [K in DecisionItemKind]: Decide<K> } = {
    SpecGate: (item, command, comment) => specGate.resolve(item, command, comment),
    VerifyingEscalation: (item, command) => holdout.resolveEscalation(item, command),
    VerifierFailed: (item, command) => holdout.resolveVerifierFailed(item, command),
    SpecConflict: (item, command) => holdout.resolveSpecConflict(item, command),
    MergeGate: (item, command) => mergeGate.resolve(item, command),
    CreateRepo: (item, command) => repoCreation.resolve(item, command),
    DeliveryRefused: (item, command) => mergeGate.resolveDeliveryRefused(item, command),
    PostMergeChecks: (item, command) => mergeGate.resolvePostMergeChecks(item, command),
    ReadinessFailed: (item, command) => readiness.resolve(item, command),
    SandboxGatewayDown: (item, command) => sandboxGateway.resolve(item, command),
    SandboxBuildFailed: (item, command) => sandboxImages.resolve(item, command),
    SandboxDockerfileOldForm: (item, command) => sandboxImages.resolve(item, command),
    RunFailed: (item, command) => resolveRunFailed(item, command),
    UnknownSender: (item, command) => unknownSenders.resolve(item, command),
    // A Brain change's rejection may come without a comment.
    BrainChange: (item, command) => resolveBrainChange(item, command),
    FailedTicket: (item, command, comment) => resolveFailedTicket(item, command.decision, comment, command.from),
    PlanLimit: async (item, command) => {
      await pauses.resolve(item, command.decision, command.from);
      return { ok: true };
    },
    ClaudeAccount: async (item, command) => {
      // Resume never comes this way: `execute` checks Claude first, outside the queue, then resumes (resumeClaudeAccount).
      if (command.decision === "approve") return { ok: false, error: "Resume checks the factory's Claude credential first; press Resume again." };
      await pauses.stopClaudeAccount(item, command.from);
      return { ok: true };
    },
    OrderCap: async (item, command) => {
      await budget.resolve(item, command.decision, command.from);
      return { ok: true, orderId: item.orderId };
    },
    MonthlyCeiling: async (item, command) => {
      await budget.resolve(item, command.decision, command.from);
      return { ok: true };
    },
    Onboarding: async (item, command, comment) => {
      if (command.decision === "reject" && comment === "") return { ok: false, error: "Rejecting needs a comment saying what to change." };
      const { error } = await onboarding.resolve(item, { approve: command.decision === "approve", from: command.from, comment });
      return error === undefined ? { ok: true, orderId: item.orderId } : { ok: false, error };
    },
    McpAsk: async (item, command, comment) => {
      // Approve never comes this way: `execute` makes the approved call outside the queue (mcpAsks.approve).
      if (command.decision === "approve") return { ok: false, error: "Press Approve again." };
      return mcpAsks.reject(item, command.from, comment);
    },
    IssueRequest: async (item, command, comment) => {
      const { error } = await issueRequests.resolve(item, { approve: command.decision === "approve", from: command.from, comment });
      return error === undefined ? { ok: true, orderId: item.orderId } : { ok: false, error };
    },
    CredentialRequest: async (item, command, comment) => {
      const { error } = await runSecrets.resolve(item, { approve: command.decision === "approve", from: command.from, comment });
      return error === undefined ? { ok: true, orderId: item.orderId } : { ok: false, error };
    },
  };

  /**
   * The owner decides about a Ticket that failed every attempt. Approve: it
   * is ready-for-agent again and gets a fresh round of attempts. Reject: the
   * owner takes it over; it stays Failed and ready-for-human, with their
   * comment, if any, on the Ticket. Either way the Ticket's other open
   * FailedTicket items, if any, are withdrawn. An item whose Ticket is no
   * longer Failed, or has a Run in flight (it was already retried), is
   * withdrawn and starts nothing: at most one attempt of a Ticket runs at a time.
   */
  async function resolveFailedTicket(item: FailedTicketItem, decision: InboxDecision, comment: string, from: Surface): Promise<CommandResult> {
    const stale = await decidingFailedTicket(item, from);
    if (stale !== undefined) return { ok: false, error: stale };
    if (decision === "reject") {
      await closeInboxItem(item, { outcome: "Rejected", from, ...(comment !== "" && { comment }) });
      if (comment !== "") {
        try {
          await ticketTracker(orders.get(item.orderId)!, item.ticketId).comment(item.ticketId, `**The owner took this Ticket over:**\n\n${comment}`);
        } catch (error) {
          console.error(`Foreman could not comment on Ticket ${item.ticketId}`, error);
        }
      }
      return { ok: true, orderId: item.orderId };
    }
    await closeInboxItem(item, { outcome: "Approved", from });
    await readyForAgentAgain(item);
    await changeTicket(orders.get(item.orderId)!, item.ticketId, { state: "Ready", failures: 0 });
    await reconcile();
    return { ok: true, orderId: item.orderId };
  }

  /**
   * Resolve the conflict, on a Ticket stopped because conflict passes kept
   * leaving the same conflict: the Ticket is ready-for-agent again and gets
   * one more conflict pass, with a fresh prompt, instead of a fresh round of
   * attempts. Refused on any other item.
   */
  async function resolveConflict(command: ResolveConflict): Promise<CommandResult<ResolveConflict>> {
    if (!isSurface(command.from)) return { ok: false, error: "A decision must say which Surface it came from." };
    const item = typeof command.itemId === "string" ? inbox.get(command.itemId) : undefined;
    if (!item) return { ok: false, error: "That Inbox item is already resolved, or there is no such item." };
    if (!offersConflictResolution(item)) {
      const ticket = item.kind === "FailedTicket" ? `Ticket ${failedTicketName(item)}` : "This item";
      return { ok: false, error: `${ticket} didn't stop on a repeated conflict, so there is no conflict to resolve: Retry or take it over.` };
    }
    const stale = await decidingFailedTicket(item, command.from);
    if (stale !== undefined) return { ok: false, error: stale };
    await closeInboxItem(item, { outcome: "Approved", from: command.from, comment: RESOLVE_CONFLICT_COMMENT });
    await readyForAgentAgain(item);
    await landing.resolveAgain(item.orderId, item.ticketId);
    return { ok: true, orderId: item.orderId };
  }

  /**
   * The first steps of any decision on a FailedTicket item: a stale item is
   * withdrawn (and why is returned), else the Ticket's other open items are.
   */
  async function decidingFailedTicket(item: FailedTicketItem, from: Surface): Promise<string | undefined> {
    const stale = staleFailedTicket(item);
    if (stale !== undefined) {
      await closeInboxItem(item, { outcome: "Withdrawn", from, comment: stale });
      return stale;
    }
    for (const other of openFailedTicketItems(item.orderId, item.ticketId)) {
      if (other.id !== item.id) await closeInboxItem(other, { outcome: "Withdrawn", from, comment: `Ticket ${failedTicketName(item)} was decided in another item.` });
    }
    return undefined;
  }

  /** A FailedTicket item's Ticket as the owner reads it: "#3", or with its repo on a multi-repo Order. */
  function failedTicketName(item: FailedTicketItem): string {
    const order = orders.get(item.orderId);
    return order === undefined ? `#${item.ticketId}` : ticketName(order, item.ticketId);
  }

  /** Marks a failed Ticket ready-for-agent again on its tracker. */
  async function readyForAgentAgain(item: FailedTicketItem): Promise<void> {
    try {
      await ticketTracker(orders.get(item.orderId)!, item.ticketId).removeLabels(item.ticketId, [READY_FOR_HUMAN]);
      await ticketTracker(orders.get(item.orderId)!, item.ticketId).addLabels(item.ticketId, [READY_FOR_AGENT]);
    } catch (error) {
      console.error(`Foreman could not mark Ticket ${item.ticketId} ready-for-agent again`, error);
    }
  }

  /** Why a FailedTicket item no longer stands, if it doesn't: its Ticket isn't Failed any more, or has a Run in flight. */
  function staleFailedTicket(item: FailedTicketItem): string | undefined {
    const order = orders.get(item.orderId);
    const ticket = order?.tickets.find((candidate) => candidate.id === item.ticketId);
    if (!order || !ticket) return `Ticket ${failedTicketName(item)} is no longer part of its Order, so nothing starts.`;
    const inFlight = order.runs.some((run) => run.ticketId === ticket.id && (run.status === "Running" || run.status === "WaitingOnOwner"));
    if (inFlight) return `Ticket ${ticketName(order, ticket.id)} already has a Run in flight, so nothing new starts.`;
    if (ticket.state !== "Failed") return `Ticket ${ticketName(order, ticket.id)} was already retried (it is ${ticket.state}), so nothing new starts.`;
    return undefined;
  }

  function openFailedTicketItems(orderId: string, ticketId: string): FailedTicketItem[] {
    return [...inbox.values()].filter(
      (candidate): candidate is FailedTicketItem => candidate.kind === "FailedTicket" && candidate.orderId === orderId && candidate.ticketId === ticketId,
    );
  }

  async function answerQuestion(command: AnswerQuestion): Promise<CommandResult> {
    if (typeof command.text !== "string" || command.text.trim() === "") {
      return { ok: false, error: "An answer needs some text." };
    }
    if (!isSurface(command.from)) return { ok: false, error: "An answer must say which Surface it came from." };
    const item = typeof command.itemId === "string" ? inbox.get(command.itemId) : undefined;
    if (!item || !isAnswerItem(item)) {
      return { ok: false, error: "That Question is already answered, or there is no such Question." };
    }
    return resumeAfterAnswer(item, command.text.trim(), command.from);
  }

  function resumeAfterAnswer(item: QuestionItem | SeamCheckItem, text: string, from: Surface): Promise<CommandResult> {
    return item.kind === "SeamCheck" ? resumeAfterSeamCheck(item, text, from) : resumeAfterQuestion(item, text, from);
  }

  /** The owner answered a Question: the Ticket loses needs-info and its Run resumes in the same session. */
  async function resumeAfterQuestion(item: QuestionItem, text: string, from: Surface): Promise<CommandResult> {
    await closeInboxItem(item, { outcome: "Answered", from, comment: text });
    try {
      await ticketTracker(orders.get(item.orderId)!, item.ticketId).removeLabels(item.ticketId, [NEEDS_INFO]);
      await ticketTracker(orders.get(item.orderId)!, item.ticketId).comment(item.ticketId, answerComment(text, from));
    } catch (error) {
      console.error(`Foreman could not take needs-info off Ticket ${item.ticketId}`, error);
    }
    let order = orders.get(item.orderId)!;
    if (order.phase === "Paused") {
      order = save({ ...order, phase: "Building" });
      await emit({ type: "OrderPhaseChanged", at: now(), order });
    }
    await changeTicket(withRun(order, item.runId, { status: "Running" }), item.ticketId, { state: "Running" });
    try {
      await ports.agentRunner.resumeRun(item.runId, text);
    } catch (error) {
      await failRun(item.runId, `Could not resume the Run: ${errorText(error)}`);
    }
    return { ok: true, orderId: order.id };
  }

  /**
   * Approving a Brain change commits it, a lesson with the audience and areas
   * the owner set; approving an issue opens it in the factory's own repo.
   * Rejecting writes and posts nothing. The item stays open if the change
   * can't be made.
   */
  async function resolveBrainChange(proposed: BrainChangeItem, command: ResolveInboxItem): Promise<CommandResult> {
    const comment = typeof command.comment === "string" ? command.comment.trim() : "";
    let item = proposed;
    if (command.decision === "approve" && item.proposal.kind === "factory-issue") {
      const opened = await factoryIssues.open(item, item.proposal, command.from);
      if (!opened.ok) return opened;
      await closeInboxItem(opened.item, { outcome: "Approved", from: command.from });
    } else if (command.decision === "approve") {
      const edited = withLessonEdit(proposed, command);
      if (!edited.ok) return { ok: false, error: `Couldn't take that edit: ${edited.error}.` };
      item = edited.item;
      const approval = { at: now(), from: command.from };
      try {
        // A lesson about one Target Repo goes to that repo as a PR; everything else to the Brain.
        if (isRepoLesson(item.proposal)) await retro.proposeRepoLesson(item, approval);
        else await brainChanges.commitApproved(item, approval);
      } catch (error) {
        const where = isRepoLesson(item.proposal) ? "propose the lesson to the Target Repo" : "write the change to the Brain";
        return { ok: false, error: `Couldn't ${where}: ${errorText(error)}` };
      }
      await closeInboxItem(item, { outcome: "Approved", from: command.from });
    } else {
      await closeInboxItem(item, { outcome: "Rejected", from: command.from, ...(comment !== "" && { comment }) });
    }
    return { ok: true, orderId: item.orderId };
  }

  async function linkSlackThread(command: LinkSlackThread): Promise<CommandResult> {
    if (!isSlackThread(command.slackThread)) {
      return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
    }
    const existing = typeof command.orderId === "string" ? orders.get(command.orderId) : undefined;
    if (!existing) return { ok: false, error: "There is no such Order." };
    if (existing.slackThread) return { ok: false, error: "That Order already has a Slack thread." };

    const order = save({
      ...existing,
      slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
    });
    await emit({ type: "SlackThreadLinked", at: now(), order });
    return { ok: true, orderId: order.id };
  }

  /** True for any approving ResolveInboxItem, whatever its item. */
  function isApproval(command: unknown): boolean {
    return typeof command === "object" && command !== null && (command as Partial<ResolveInboxItem>).type === "ResolveInboxItem" && (command as Partial<ResolveInboxItem>).decision === "approve";
  }

  /** True for the owner's Approve on an open Ask item, from a Surface. */
  function isMcpAskApproval(command: unknown): command is ResolveInboxItem {
    if (typeof command !== "object" || command === null) return false;
    const { type, decision, itemId, from } = command as Partial<ResolveInboxItem>;
    if (type !== "ResolveInboxItem" || decision !== "approve" || !isSurface(from) || typeof itemId !== "string") return false;
    return inbox.get(itemId)?.kind === "McpAsk";
  }

  /** True for the owner's Resume on an open Claude account item, which a Surface may send it. */
  function isClaudeAccountResume(command: unknown): command is ResolveInboxItem {
    if (typeof command !== "object" || command === null) return false;
    const { type, decision, itemId, from } = command as Partial<ResolveInboxItem>;
    if (type !== "ResolveInboxItem" || decision !== "approve" || !isSurface(from) || typeof itemId !== "string") return false;
    return inbox.get(itemId)?.kind === "ClaudeAccount";
  }

  /**
   * The owner's Resume on a Claude account item, once Claude was asked about
   * the factory's credential (`checked`). The item is looked at afresh: a
   * Stop that came in while Claude answered wins.
   */
  async function resumeClaudeAccount(command: ResolveInboxItem, checked: ClaudeAccountCheckResult): Promise<CommandResult<ResolveInboxItem>> {
    const item = inbox.get(command.itemId);
    if (item?.kind !== "ClaudeAccount") return { ok: false, error: "That Inbox item is already resolved, or there is no such item." };
    const error = await pauses.resumeClaudeAccount(item, command.from, checked);
    return error === undefined ? { ok: true } : { ok: false, error };
  }

  /**
   * Asks Claude whether it takes the factory's credential now. A check that
   * throws couldn't reach Claude; its error isn't kept, since it might hold
   * something of the credential.
   */
  async function checkClaudeAccount(): Promise<ClaudeAccountCheckResult> {
    try {
      return await ports.claudeAccountCheck.check();
    } catch {
      return { ok: false, refusal: "unreachable", message: "The check of the factory's Claude credential failed before Claude answered." };
    }
  }

  // Recovery runs first, before any command or Run event.
  let hasRecovered = false;
  const recovered = serially(recover)
    .catch((error: unknown) => console.error("Foreman could not recover after its restart", error))
    .finally(() => {
      hasRecovered = true;
    });

  // Commands may arrive as untyped JSON from a Surface, so nothing about
  // their shape is trusted here.
  function execute<C extends ForemanCommand>(command: C): Promise<CommandResult<C>> {
    // Until recovery restored the Inbox, a Resume on a Claude account item can't be told from another decision.
    if (!hasRecovered && isApproval(command)) return recovered.then(() => execute(command));
    // Resume on a Claude account item asks Claude about the factory's credential first, outside the queue:
    // a slow answer holds up nothing else, and the item is looked at afresh once it is in.
    // An MCP connection's URL is looked up and its tools listed outside the queue: a slow server holds up nothing else.
    // After a change to the connections, an Ask item they no longer allow is withdrawn.
    if (isMcpConnectionCommand(command)) {
      return recovered.then(async () => {
        const result = await mcpConnections.execute(command);
        if (result.ok) await serially(() => mcpAsks.withdrawStale());
        return result;
      }) as Promise<CommandResult<C>>;
    }
    // Approve on an Ask item makes the call outside the queue: a slow server holds up nothing else.
    if (isMcpAskApproval(command)) return mcpAsks.approve(command.itemId, command.from) as Promise<CommandResult<C>>;
    if (isClaudeAccountResume(command)) {
      return checkClaudeAccount().then((checked) => serially(() => resumeClaudeAccount(command, checked))) as Promise<CommandResult<C>>;
    }
    return queued() as Promise<CommandResult<C>>;

    function queued(): Promise<CommandResult> {
      return serially(async (): Promise<CommandResult> => {
        switch (typeof command === "object" && command !== null ? command.type : undefined) {
          case "StartOrder":
            return startOrder(command as StartOrder);
          case "LinkSlackThread":
            return linkSlackThread(command as LinkSlackThread);
          case "Answer":
            return answer(command as Answer);
          case "AbandonOrder":
            return abandonOrder(command as AbandonOrder);
          case "DeleteOrder":
            return orderDeletion.delete(command as DeleteOrder);
          case "ResolveInboxItem":
            return resolveInboxItem(command as ResolveInboxItem);
          case "ResolveConflict":
            return resolveConflict(command as ResolveConflict);
          case "AnswerQuestion":
            return answerQuestion(command as AnswerQuestion);
          case "SetOrderCap":
            if (!isSurface((command as SetOrderCap).from)) return { ok: false, error: "A cap must say which Surface it came from." };
            return budget.setOrderCap(command as SetOrderCap);
          case "UpdateSettings":
            if (!isSurface((command as UpdateSettings).from)) {
              return { ok: false, error: "Settings must say which Surface they came from." };
            }
            return budget.updateSettings(command as UpdateSettings).then(async (result) => {
              // A higher open-Order limit lets waiting Orders start.
              if (result.ok) await repoQueue.releaseAll();
              return result;
            });
          case "Drain":
            return drain.start(command as Drain);
          case "CancelDrain":
            return drain.cancel(command as CancelDrain);
          case "RebuildSandboxImage": {
            const rebuild = command as RebuildSandboxImage;
            if (!isSurface(rebuild.from)) return { ok: false, error: "A Rebuild must say which Surface it came from." };
            if (typeof rebuild.targetRepo !== "string" || rebuild.targetRepo.trim() === "") return { ok: false, error: "A Rebuild must name its Target Repo." };
            return sandboxImages.rebuild(rebuild);
          }
          default:
            return { ok: false, error: "Unknown command." };
        }
      });
    }
  }

  return {
    execute,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    orders() {
      return [...orders.values()];
    },
    status() {
      const open = [...orders.values()].filter((order) => order.phase !== "Closed" && order.phase !== "Abandoned");
      return {
        openOrdersByPhase: ORDER_PHASES.map((phase) => ({
          phase,
          orders: open.filter((order) => order.phase === phase),
        })).filter((group) => group.orders.length > 0),
        inboxCount: inbox.size,
        newRuns: newRunsStatus({ settings: budget.settings(), orders: [...orders.values()], costs: budget.report(), now: ports.clock.now(), drain: drain.view() }),
      };
    },
    inbox() {
      return [...inbox.values()];
    },
    resolvedInbox() {
      return resolvedInbox;
    },
    search,
    costs() {
      return budget.report();
    },
    drain() {
      return drain.view();
    },
    sandboxImage(targetRepo) {
      return recovered.then(() => sandboxImages.view(targetRepo));
    },
    previewTargetRepo(input) {
      return chooseTargetRepo(ports.localRepos, input);
    },
    settings() {
      return budget.settings();
    },
    diffCheckSettings() {
      return targetReposDiffCheckSettings(ports.repoHost, [...orders.values()]);
    },
    connections() {
      return connections.all();
    },
    mcpConnections() {
      return mcpConnections.all();
    },
    startMcpSignIn(input) {
      return recovered.then(() => mcpConnections.startSignIn(input));
    },
    finishMcpSignIn(input) {
      return recovered.then(() => mcpConnections.finishSignIn(input));
    },
    setConnectionState(report, reason, options) {
      return serially(() => connections.set(report, reason, options));
    },
    reportUnknownSender(sender) {
      return serially(() => unknownSenders.report(sender));
    },
    skills,
    mcpGateway,
    ready() {
      return recovered;
    },
  };
}

/** A Run's view fields that say which agent role it uses MCP connections as. */
function pick(view: Partial<RunView>): Partial<McpRunSubject> {
  return {
    ...(view.ticketId !== undefined && { ticketId: view.ticketId }),
    ...(view.reviewer !== undefined && { reviewer: view.reviewer }),
    ...(view.lens !== undefined && { lens: view.lens }),
  };
}
