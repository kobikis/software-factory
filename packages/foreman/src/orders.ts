import type { SecondVendorRequest, SecondVendorReview } from "./second-vendor.ts";
import type { OrderCost } from "./costs.ts";
import type { DiffCheckResult } from "./diff-check.ts";
import type { FailureSignature } from "./failure-signatures.ts";
import type { Cost, FinishCheck, McpCallOutcome, PassedTree, RunActivity } from "./ports/agent-runner.ts";
import type { EvidenceFile } from "./ports/evidence-store.ts";
import type { EvidenceMap } from "./evidence-map.ts";
import type { CommitSummary } from "./ports/repo.ts";
import type { Check, RepoPullRequest } from "./ports/repo-host.ts";
import type { SupervisorAction, SupervisorScores } from "./supervisor-policy.ts";
import type { NewRunsStatus } from "./factory-summary.ts";
import type { Lens, RoutedLens } from "./lenses.ts";
import type { RepoReadiness } from "./readiness-view.ts";
import type { SkillVersion } from "./skill-library.ts";
import type { ProposedTicket, TicketArea, TicketRisk } from "./tickets.ts";
import type { CitedTests } from "./cited-test-marks.ts";
import { ticketRef } from "./ticket-ids.ts";

/**
 * The phases an Order moves through. The lifecycle is a fixed state machine
 * owned by the Foreman. Paused and Abandoned are side states: Building pauses
 * when every remaining Ticket waits on the owner's answer to a Question, and
 * resumes when one is answered. Abandoned is reachable from any open phase.
 */
export const ORDER_PHASES = [
  "Onboarding",
  "Intake",
  "Grilling",
  "SpecGate",
  "Ticketing",
  "Building",
  "Verifying",
  "MergeGate",
  "Retro",
  "Closed",
  "Paused",
  "Abandoned",
] as const;

export type OrderPhase = (typeof ORDER_PHASES)[number];

/**
 * Where an Order was started: on a Surface, or, for an Order saved before the
 * Assistant moved to kobikis/qbot (spec #275), from an Assistant suggestion
 * the owner approved.
 */
export type OrderOrigin = Surface | "assistant";

/** What a Surface (or the Assistant, where an older Order came from) is called: "UI", "Slack", "Assistant". */
export const ORIGIN_NAMES: Readonly<Record<OrderOrigin, string>> = { ui: "UI", slack: "Slack", assistant: "Assistant" };

/** A Surface as a place something happened in: "Slack", "the UI". */
export function surfacePlace(surface: Surface): string {
  return surface === "ui" ? "the UI" : ORIGIN_NAMES[surface];
}

/**
 * How an Order is planned: "small", its short spec and one Ticket written by
 * the grilling PM; "full", by a to-spec Run and a Ticketing Run; "undecided"
 * until its first spec is at the spec Gate. An Order whose small plan the
 * owner rejects is planned in full from then on.
 */
export type OrderPlanning = "undecided" | "small" | "full";

/** A small Order's plan (ADR-0026): the short spec and the one Ticket its grilling PM wrote. */
export interface SmallOrderPlan {
  /** Markdown, starting with its title. */
  readonly spec: string;
  readonly ticket: ProposedTicket;
  /** The tracker refused the approved Ticket and the owner was told: it is tried again without saying so. */
  readonly refusalTold?: true;
}

/** A section an agent proposed for its Order's Dossier, in markdown. */
export interface DossierSection {
  readonly heading: string;
  readonly text: string;
}

/** What every Surface sees of an Order. Plain JSON so it can cross the wire. */
export interface OrderView {
  readonly id: string;
  readonly request: string;
  /**
   * The Order's first Target Repo: `owner/name`, where its spec issue lives
   * and every Ticket's repo unless the Ticket names another. When the owner
   * typed a folder path, what that path resolved to. Always `targetRepos[0]`.
   */
  readonly targetRepo: string;
  /**
   * Every Target Repo the Order changes, first one first; never empty.
   * Orders saved before Orders had several read as `[targetRepo]` (`withOrderRepos`).
   */
  readonly targetRepos: readonly string[];
  /**
   * The Target Repo a multi-repo Order is onboarding now, while in the
   * Onboarding phase, when it isn't the first: its repos that need it are
   * onboarded one after another, before grilling. None: the first repo.
   */
  readonly onboardingRepo?: string;
  /** The folder path the owner typed as the Target Repo (trailing slashes dropped), when they gave one. */
  readonly localPath?: string;
  readonly phase: OrderPhase;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly createdAt: string;
  /**
   * Where the Order was started: in the UI, in a Slack thread, or (before the
   * Assistant moved to kobikis/qbot) from an Assistant suggestion the owner
   * approved. Orders saved before it was kept have none.
   */
  readonly startedFrom?: OrderOrigin;
  /** The Order's own Slack thread, once it has one. */
  readonly slackThread?: SlackThread;
  /** The conversation between the owner and the Order's agents, oldest first. The Foreman owns it. */
  readonly conversation: readonly ConversationMessage[];
  /** True while a grilling round is waiting for the owner's answer. */
  readonly awaitingAnswer: boolean;
  /** Every Run started for this Order, oldest first. */
  readonly runs: readonly RunView[];
  /** How the Order was planned (ADR-0026). Orders saved before small Orders have none, and are planned in full. */
  readonly planning?: OrderPlanning;
  /**
   * A small Order's plan (ADR-0026), from the moment it is accepted until its
   * Ticket is on the tracker or the owner rejects its spec. The spec Gate's
   * Inbox item shows its Ticket.
   */
  readonly smallOrderPlan?: SmallOrderPlan;
  /**
   * The owner rejected the spec at its Gate, saying `comment`, and the
   * grilling that starts from it hasn't yet, e.g. because the Order is held.
   */
  readonly specRejection?: { readonly comment: string };
  /** The spec the PM published to the tracker, once there is one. A rewritten spec replaces it. */
  readonly spec?: SpecView;
  /** The Tickets cut from the approved spec, in the order they were cut (blockers first). Empty until then. */
  readonly tickets: readonly TicketView[];
  /** The branch every Ticket Run lands on, created when the Order's first Ticket Run starts. */
  readonly integrationBranch?: string;
  /** The Brain path of the Order's Dossier, once the spec Gate approval has started it. */
  readonly dossier?: string;
  /** The Dossier sections its Runs proposed before then, kept until the Dossier is written with them. */
  readonly earlyDossierSections?: readonly DossierSection[];
  /** What the Order's Runs have spent so far, in total and by Role (and, for a multi-repo Order, by Target Repo). */
  readonly cost: OrderCost;
  /** The Order's cap in estimated dollars. Reaching it puts the Order on hold until the owner says to continue. */
  readonly costCapUsd: number;
  /** True once the owner set the cap themselves (SetOrderCap): the spec Gate's estimate then leaves it alone. */
  readonly capSetByOwner?: true;
  /**
   * Set when the spec Gate was approved without a ceiling and the repo has
   * history (cap-estimate.ts): when the Tickets are cut, the cap becomes
   * 1.5 × their count × `perLandedTicketUsd` (`applied` from then on), and
   * each later cut of feedback Tickets raises it by 1.5 × their count × the
   * same. A multi-repo Order's has `byRepo`, every repo's own basis (the
   * fields above are its first repo's), and its cap is the sum over the
   * repos of 1.5 × that repo's Tickets × that repo's cost per landed Ticket.
   * The owner setting the cap themselves removes it.
   */
  readonly capFromTickets?: {
    readonly perLandedTicketUsd: number;
    readonly orders: number;
    readonly applied?: true;
    readonly byRepo?: readonly { readonly targetRepo: string; readonly perLandedTicketUsd: number; readonly orders: number }[];
  };
  /** ISO-8601: when the Order closed. Orders closed before it was kept have none. */
  readonly closedAt?: string;
  /**
   * Set while the Order is on hold: it starts no new Runs, in whatever phase
   * it is in, and its working Runs finish. Unlike the Paused phase (every
   * remaining Ticket waits on a Question), a hold keeps the Order's phase.
   */
  readonly hold?: OrderHold;
  /** The Order's Holdout Scenarios and how each Verifying round judged them, once grilling wrote them. */
  readonly holdout?: HoldoutView;
  /**
   * The Order's one changelog entry, once its last Ticket landed in a repo
   * whose Run Recipe names a changelog (changelog.ts): written before Verifying.
   */
  readonly changelog?: ChangelogView;
  /**
   * A multi-repo Order's changelog entries, one for each of its Target Repos
   * whose Run Recipe names a changelog (changelog.ts). A one-repo Order keeps
   * its one entry in `changelog` instead.
   */
  readonly changelogs?: readonly RepoChangelogView[];
  /** A one-repo Order's PR from its Integration Branch to main and its Checks, once Verifying first passed. */
  readonly mergeGate?: MergeGateView;
  /**
   * A multi-repo Order's merge Gate in each Target Repo (#210), first repo
   * first, once Verifying first passed; its `mergeGate` stays unset. None for
   * a one-repo Order.
   */
  readonly mergeGates?: readonly RepoMergeGateView[];
  /**
   * The Readiness check of each Target Repo, from when the Order goes on to
   * grilling: no Implementer Run starts before each passed or was let through.
   * Orders already past grilling when the check came have none.
   */
  readonly readiness?: readonly RepoReadiness[];
  /**
   * Set while a new Order waits in Intake because its Target Repo already has
   * as many open Orders as the Settings allow. It starts, oldest first, when
   * one of them merges or is abandoned.
   */
  readonly queued?: { readonly since: string };
}

/** How the Order's changelog entry went: its Run writing it, the entry on the Integration Branch, or missing and why. */
export interface ChangelogView {
  /** The changelog file, from the Run Recipe's Docs section. */
  readonly path: string;
  /** The changelog Run, once it started. */
  readonly runId?: string;
  readonly state: "writing" | "written" | "missing";
  /** Why a missing entry is missing. */
  readonly reason?: string;
}

/** One Target Repo's changelog entry of a multi-repo Order, written on that repo's Integration Branch. */
export interface RepoChangelogView extends ChangelogView {
  readonly targetRepo: string;
}

/**
 * The Order's PR from its Integration Branch to main. The merge Gate opens
 * once no Check on its latest push is pending; only the owner's approval
 * merges it.
 */
export interface MergeGateView {
  readonly pullRequest: RepoPullRequest;
  /** The Checks on the PR's latest push, as last read. None for a repo without CI. */
  readonly checks: readonly Check[];
  /** True while the Foreman waits for pending Checks before opening the Gate. */
  readonly checking: boolean;
  /** The commit the factory pushed to the PR, whose Checks the Gate waits for. */
  readonly head?: string;
}

/**
 * One Target Repo's merge Gate in a multi-repo Order (#210). A repo's Gate
 * becomes due once Verifying passed and every repo it depends on (through
 * cross-repo blockers) has merged and passed its Checks on main.
 */
export interface RepoMergeGateView {
  readonly targetRepo: string;
  /**
   * - waiting: not due yet. With `waitsFor`, for those repos' merges and
   *   their Checks on main; without, for the Order to pass Verifying (again).
   * - open: due. Its PR is pushed (`mergeGate`), its Checks read, and its
   *   item opens in the Inbox once they are done (`mergeGate.checking` false).
   * - merged: its PR merged into main; `afterMerge` holds its Checks there
   *   while other repos' Gates wait for them.
   * - unchanged: the Order cut no Tickets in it, so there is nothing to merge.
   */
  readonly state: "waiting" | "open" | "merged" | "unchanged";
  /** The repos whose merge and Checks on main a waiting Gate waits for, in the Order's repo order. */
  readonly waitsFor?: readonly string[];
  /** Its PR and the Checks on it, once pushed. Kept when the Order goes back to Building, so the same PR is pushed again. */
  readonly mergeGate?: MergeGateView;
  /** The Checks on main after its merge, read only when another repo's Gate waits for them (not for a Local repo). */
  readonly afterMerge?: AfterMergeView;
}

/** A merged repo's Checks on its default branch, which the repos depending on it wait for. */
export interface AfterMergeView {
  /** The commit on main the PR merged as, when the host says. */
  readonly commit?: string;
  readonly checks: readonly Check[];
  /**
   * checking: still being read; passed: none failed; failed: one failed or
   * stayed pending, and a PostMergeChecks item asks the owner; overridden:
   * the owner chose to go on anyway.
   */
  readonly state: "checking" | "passed" | "failed" | "overridden";
}

/**
 * Where an Order's Holdout Scenarios are kept and how they fared (ADR-0006).
 * Their text stays in the Brain, which only the Verifier reads; Surfaces see
 * scenario ids, verdicts and evidence.
 */
export interface HoldoutView {
  /** The Brain page that holds the scenarios. */
  readonly path: string;
  readonly scenarioCount: number;
  /** Every Verifying round so far, oldest first. */
  readonly rounds: readonly VerifyingRound[];
}

/**
 * One Verifier check of every Holdout Scenario. A Verifier Run that fails, or
 * whose verdict can't be used, is retried with a new Run for the same round.
 */
export interface VerifyingRound {
  /** 1 for the Order's first round, then 2, 3, … */
  readonly number: number;
  /** The round's latest Verifier Run, once one started. */
  readonly runId?: string;
  /** How many of the round's attempts failed. */
  readonly failures?: number;
  /** ISO-8601: when the round's next attempt starts, while it waits out a backoff. */
  readonly retryAt?: string;
  /**
   * How many of the Target Repo's Holdout Suite scenarios (S1, S2, …) the
   * round checked after the Order's own, as the suite stood when it started.
   * Only rounds started before #212 have it; later ones have `suite`.
   */
  readonly suiteScenarios?: number;
  /**
   * How many scenarios the round took from each Holdout Suite page it read
   * (each Target Repo's, and the cross-repo one), as the suite stood when it
   * started: Brain path → count. A page it doesn't name gave none.
   */
  readonly suite?: Readonly<Record<string, number>>;
  /** Each scenario's verdict, in scenario order, once the Verifier has given them. */
  readonly results?: readonly ScenarioResult[];
  /** Whether the app booted from its Run Recipe, if the Verifier said. */
  readonly boot?: BootResult;
  /** The round's evidence files that aren't about one scenario, such as the boot output and the app's log. */
  readonly files?: readonly EvidenceFile[];
}

/** The Verifier's verdict on one Holdout Scenario. */
export interface ScenarioResult {
  /** "H1", "H2", … in the order the PM wrote them. */
  readonly scenarioId: string;
  readonly passed: boolean;
  /** What the Verifier did and saw. */
  readonly evidence: string;
  /**
   * Set for a Holdout Suite scenario that didn't pass because what it checks
   * was removed on purpose, as `evidence` says. It counts neither as passed
   * nor as failed and gets no fix Ticket: the owner sees it at the merge Gate,
   * and merging retires it from the suite.
   */
  readonly outdated?: true;
  /**
   * Set for one of the Order's own scenarios that didn't pass because the app
   * does what the approved spec says and the scenario expects otherwise: the
   * point of the spec, as the Verifier quotes it. The owner decides
   * (`SpecConflictItem`) before anything is filed.
   */
  readonly contradictsSpec?: string;
  /**
   * What the owner decided about `contradictsSpec`. Kept: the spec stands, the
   * scenario counts neither as passed nor as failed, no later round checks it
   * and it never joins the Holdout Suite. Changed: the scenario is right, so
   * it got a fix Ticket. None while the owner hasn't decided.
   */
  readonly specDecision?: "kept" | "changed";
  /** The fix Ticket filed for a failed scenario. */
  readonly fixTicketId?: string;
  /** The evidence files the Verifier kept for this scenario (its `H1/…` folder), served from the EvidenceStore under the round's Run. */
  readonly files?: readonly EvidenceFile[];
}

/** Whether the Verifier got the app up from its Run Recipe and past its health check. */
export interface BootResult {
  readonly passed: boolean;
  /** How it booted the app, or how booting failed. */
  readonly evidence: string;
  /** The fix Ticket filed for an app that wouldn't boot. */
  readonly fixTicketId?: string;
}

/** Why an Order is on hold, and since when. */
export interface OrderHold {
  /**
   * OrderCap: the Order's Cost reached its cap, until the owner continues it.
   * PlanLimit: Claude's plan hit its usage limit, until it resets.
   * ClaudeAccount: Claude's account refused the work (credit ran out, or the
   * credential was refused), until the owner resumes. A cap outranks both,
   * and a Claude account hold outranks a plan limit, since only the owner
   * can lift them; Runs start only once nothing holds them.
   */
  readonly reason: "OrderCap" | "PlanLimit" | "ClaudeAccount";
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly since: string;
  /** ISO-8601, when a plan-limit hold lifts on its own. */
  readonly until?: string;
}

/**
 * Where a Ticket stands in its Order. Blocked: a blocker isn't done. Ready: on
 * the Frontier, waiting for a free Run. Running: its Implementer Run is working.
 * InReview: its Implementer finished and its read-only Reviewers, one per
 * Role, are judging the work; nothing has landed yet.
 * NeedsInfo: its Run asked the owner a Question and waits for the answer.
 * Retrying: an attempt failed (a Run failed or stalled, its work didn't
 * land, or its Reviewers still requested changes after the last review
 * round) and the next attempt waits out a backoff.
 * Done: its Reviewers passed, its work landed and the Ticket is closed.
 * Failed: every attempt failed (or the tracker refused it), and it waits for the owner.
 * Stopped: its Run was stopped with the Order.
 */
export type TicketProgress =
  | "Blocked"
  | "Ready"
  | "Running"
  | "InReview"
  | "NeedsInfo"
  | "Retrying"
  | "Done"
  | "Failed"
  | "Stopped";

/** What every Surface sees of a Ticket: enough to draw the Order's Ticket graph. */
export interface TicketView {
  /** The tracker's id for the Ticket. */
  readonly id: string;
  /**
   * The Target Repo the Ticket belongs to, one of its Order's: its issue,
   * Integration Branch, Repo image, finish check, Diff check and conflict
   * passes are that repo's. Tickets saved before Tickets had one read as the
   * Order's first repo (`withOrderRepos`).
   */
  readonly targetRepo: string;
  readonly title: string;
  /** The Ticket's Roles, e.g. "backend". */
  readonly roles: readonly string[];
  /** How risky the PM rated it. None, e.g. a Ticket the factory cut itself: DEFAULT_TICKET_RISK. */
  readonly risk?: TicketRisk;
  /** The areas the PM expects it to touch. */
  readonly areas?: readonly TicketArea[];
  /** The Lenses its work goes through, and why, once it was first reviewed (see lenses.ts). */
  readonly lenses?: readonly RoutedLens[];
  /** What its latest review round's Second-vendor Reviewer came to (ADR-0024). None: it had none. */
  readonly secondVendor?: SecondVendorReview;
  /** Repo-relative paths or globs the PM expects it to touch (see touches.ts). */
  readonly touches?: readonly string[];
  /** Ids of the Tickets that block this one: the PM's blockers and the ones its touches added. */
  readonly blockedBy: readonly string[];
  /** The blockers its touches added, each with why, e.g. "both touch CLAUDE.md". */
  readonly sequencedAfter?: readonly { readonly ticketId: string; readonly reason: string }[];
  readonly state: TicketProgress;
  /**
   * The Ticket's latest Implementer Run, once it has been dispatched. Each
   * attempt starts a new one, and so does each review round that requests changes.
   */
  readonly runId?: string;
  /** Failed attempts in a row since the Ticket was cut or the owner last retried it. */
  readonly failures?: number;
  /** ISO-8601, when a Retrying Ticket's next attempt is due. */
  readonly retryAt?: string;
  /** The commits its Run landed on the Integration Branch, oldest first, once it's Done. */
  readonly commits?: readonly CommitSummary[];
  /** Set on a fix Ticket: the Verifying round whose failure it fixes. */
  readonly fixesVerifyingRound?: number;
  /** What all of the Ticket's Runs have spent, once any has reported a Cost. */
  readonly cost?: Cost;
  /** The latest Implementer pass's checked evidence map: each acceptance criterion and the committed files that prove it. */
  readonly evidenceMap?: EvidenceMap;
  /** The issues it asked for (#362): those the owner had filed, and what they decided against. Its later passes are told, so none asks twice. */
  readonly issues?: TicketIssues;
  /** How the tests its evidence map cites did on the code from before the Ticket (#358), once checked. */
  readonly citedTests?: CitedTests;
  /** The choices its Implementer says it made that the Ticket didn't settle, as it last listed them; empty when it said there were none. */
  readonly choices?: readonly string[];
  /**
   * A conflict pass that is due but hasn't started (held while the Order may
   * not start Runs): the paths where the Ticket's branch conflicts with the
   * Integration Branch, and the Implementer Run whose work it is. Cleared when
   * the pass starts. Kept in the checkpoint, so a restart starts it.
   */
  readonly conflict?: PendingConflict;
  /** The commit its latest Implementer pass went to review at, which alone may land. Another pass's says nothing about this one. */
  readonly reviewed?: { readonly implementerRunId: string; readonly commit: string };
}

/** A Ticket's conflict pass, due to start (see landing.ts). */
export interface PendingConflict {
  readonly paths: readonly string[];
  readonly implementerRunId: string;
  /** The owner asked for it after an earlier pass left the same conflict ("Resolve the conflict"). */
  readonly again?: true;
}

/** A spec as published to the tracker. */
export interface SpecView {
  /** The tracker Ticket that holds the spec. */
  readonly ticketId: string;
  /** Where the owner can open the spec on the tracker. */
  readonly url: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
}

/** A place where the owner talks to the factory (ADR-0005). */
export type Surface = "slack" | "ui";

/** One message in an Order's conversation, as every Surface shows it. */
export interface ConversationMessage {
  /** Unique within the Order: "1", "2", … in posting order. */
  readonly id: string;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** The PM Role's agent, the owner, or the factory itself (e.g. "Order abandoned"). */
  readonly author: "PM" | "Owner" | "Factory";
  /** Plain text. For a grilling round, the PM's lead-in, which may be empty. */
  readonly text: string;
  /** Set when the PM posts a grilling round. */
  readonly round?: GrillingRound;
  /** The Surface the owner used, on the owner's messages and on the factory's replies to them. */
  readonly from?: Surface;
}

/** Numbered questions from the PM, each with a recommended answer the owner can accept with a word. */
export interface GrillingRound {
  /** 1 for the Order's first round, then 2, 3, … */
  readonly number: number;
  readonly questions: readonly GrillingQuestion[];
  /** A repo the PM proposes adding to the Order's Target Repos. The owner accepts or declines it with the round's answer. */
  readonly proposedRepo?: ProposedRepo;
}

/** A Target Repo the grilling PM proposes adding, and why. */
export interface ProposedRepo {
  readonly targetRepo: string;
  readonly reason?: string;
}

export interface GrillingQuestion {
  /** 1-based, within the round. */
  readonly number: number;
  readonly question: string;
  readonly recommendedAnswer?: string;
}

/** What a Reviewer decided: the work can land, or the Implementer must address its findings first. */
export type ReviewVerdict = "Passed" | "ChangesRequested";

/**
 * Interrupted: cut off through no fault of its own (Claude's plan limit, a
 * restart of the factory). Its work starts again, and it never counts as a
 * failed attempt; `failure` says what cut it off.
 * SandboxFailed: it failed before its agent started, while its worktree or
 * sandbox was set up (see sandbox-failures.ts). It starts again after a short
 * backoff and isn't a failed attempt either; `failure` gives the sandbox error.
 */
export type RunStatus = "Running" | "WaitingOnOwner" | "Finished" | "Failed" | "Interrupted" | "SandboxFailed" | "Stopped";

/** What every Surface sees of a Run. */
export interface RunView {
  readonly id: string;
  /** The Ticket an Implementer Run works. Order-phase (PM) Runs have none. */
  readonly ticketId?: string;
  /** The Role applied to the agent, e.g. "pm". */
  readonly role: string;
  readonly status: RunStatus;
  /** True for a read-only Reviewer Run, which judges its Ticket's Implementer's work from its Role's perspective, or through a Lens. */
  readonly reviewer?: boolean;
  /** Set on a Reviewer Run that is one of its Ticket's Lenses rather than a Role Reviewer. */
  readonly lens?: Lens;
  /** Set on the Second-vendor Reviewer's Runs (ADR-0024): whose agent it is. */
  readonly secondVendor?: SecondVendorRequest["vendor"];
  /** A finished Reviewer Run's verdict. */
  readonly verdict?: ReviewVerdict;
  /** The findings a Reviewer Run that passed the work marked as ones the Implementer may leave, each one's first line, without its mark. */
  readonly leftFindings?: readonly string[];
  /** The Run's tokens and cost estimate so far, once the agent has reported any. */
  readonly cost?: Cost;
  /** The branch a finished Run's commits landed on. */
  readonly branch?: string;
  /** A finished Run's commits, oldest first, by sha. */
  readonly commits?: readonly string[];
  /** For a Ticket Run, which attempt at its Ticket it is: 1 for the first Run, then 2, 3, … */
  readonly attempt?: number;
  /** Why a failed Run failed, e.g. that it stalled. */
  readonly failure?: string;
  /** A failed Ticket Run's failure signature (failure-signatures.ts): the same one twice in a row stops its Ticket. */
  readonly failureSignature?: FailureSignature;
  /** ISO-8601, when the Run last did something. */
  readonly lastActivityAt?: string;
  /** What the agent did lately, oldest first; only the latest few are kept. */
  readonly activity?: readonly RunActivityEntry[];
  /** ISO-8601, when the Run started. */
  readonly startedAt?: string;
  /**
   * The Run reached its start while its repo's image was still awaited (being
   * built, or its Dockerfile unreadable), on a path that doesn't wait for it:
   * it shows as a sandbox start failure and starts again after the backoff,
   * but never counts toward its slot's sandbox start failures.
   */
  readonly waitedForImage?: true;
  /** The sandbox image the Run started in, which it keeps for all its turns (ADR-0018); old images in use by a Run working or waiting on the owner aren't cleaned up. */
  readonly image?: string;
  /** What the Supervisor made of the Run while it worked, once it assessed it. */
  readonly supervision?: RunSupervision;
  /** The repo a Run with no Ticket worked in when it was started for one of the Order's repos (an Onboarding Run's): its Cost counts under that repo. */
  readonly targetRepo?: string;
  /**
   * The repo a Verifier Run works in when it isn't the Order's first (#212):
   * where it boots the app, and whose dev secrets it holds. Its Cost still
   * counts for the whole Order, so this isn't `targetRepo`.
   */
  readonly worksIn?: string;
  /** An Implementer Run's latest finish check: its Target Repo's tests when it said it was done, or why they didn't run. */
  readonly finishCheck?: FinishCheck;
  /** The tree an Implementer Run's tests passed on, which the Ticket's next pass gets (`FinishCheckRequest.passedTree`). */
  readonly passedTree?: PassedTree;
  /** A finished Implementer Run's Diff check: its findings by file and line, never what matched. */
  readonly diffCheck?: DiffCheckResult;
  /** Why an Implementer pass was checked with the default Diff check: its Run Recipe's Diff check section, or the recipe, couldn't be read. */
  readonly diffCheckProblem?: string;
  /** What was wrong with a finished Implementer pass's evidence map, which sent its work back or failed its attempt. */
  readonly evidenceProblems?: readonly string[];
  /** A conflict pass's: the paths where the Ticket's branch conflicted with the Integration Branch, which it started with the merge in progress to resolve. */
  readonly conflicts?: readonly string[];
  /** A conflict pass's: the Tickets whose landed work it conflicted with, by id. The same paths and Tickets again mean the pass didn't resolve it. */
  readonly conflictsWith?: readonly string[];
  /**
   * The Skill Library's Skills the Run was given, by name, at the versions it
   * started with (it keeps them for all its turns), sorted by name. None: it
   * was given no library Skills.
   */
  readonly skills?: readonly SkillVersion[];
  /**
   * The Skills of `skills` its agent loaded with the Skill tool, at the
   * versions the Run started with, in the order it first loaded them. None:
   * it loaded no library Skill.
   */
  readonly skillsUsed?: readonly SkillVersion[];
  /**
   * The MCP connections the Run had when it started (ADR-0023), each with
   * the tools it could call and each tool's switch for it (Ask or On). None:
   * it had no connection. Changes later apply from its next call; this
   * records what it started with.
   */
  readonly mcpConnections?: readonly RunMcpConnection[];
  /** The Run's MCP calls, oldest first, as the sandbox gateway reported them; only the latest `MCP_CALLS_KEPT`. */
  readonly mcpCalls?: readonly RunMcpCall[];
}

/** One MCP connection a Run had: its name, and the tools it could call with each one's switch for the Run. */
export interface RunMcpConnection {
  readonly name: string;
  readonly tools: readonly { readonly name: string; readonly switch: "ask" | "on" }[];
}

/** One MCP call of a Run, and when the gateway reported it. */
export type RunMcpCall = McpCallOutcome & {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
};

/**
 * The Supervisor's record of one Run: its latest assessment and every
 * intervention, kept with the Run so it survives a restart.
 */
export interface RunSupervision {
  /** How many assessments were made (sent, skipped or failed). */
  readonly assessments: number;
  /** The latest assessment. */
  readonly latest?: SupervisorAssessment;
  /** Every steer, stop or Question, oldest first. */
  readonly interventions: readonly SupervisorIntervention[];
  /** ISO-8601, when the Run was steered. A Run is steered at most once. */
  readonly steeredAt?: string;
  /** ISO-8601, when the Supervisor asked the owner about the Run. It asks at most once. */
  readonly askedAt?: string;
  /** Assessment errors in a row (a malformed or refused answer). */
  readonly errors: number;
  /** Set once the Supervisor stopped assessing the Run, saying why. The Run itself goes on. */
  readonly off?: string;
  /** What assessing the Run cost, under the supervisor Role. */
  readonly cost?: Cost;
}

/** One assessment of a working Run, as the event log and the Run drill-down show it. */
export interface SupervisorAssessment {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  /** sent: the model answered; skipped: the essential inputs didn't fit, so nothing was sent; error: the answer couldn't be used. */
  readonly outcome: "sent" | "skipped" | "error";
  /** The model's probabilities, when it answered usably. */
  readonly scores?: SupervisorScores;
  /** What the policy chose, when it had scores. */
  readonly action?: SupervisorAction;
  /** Why: the policy's reason, why it was skipped, or what was wrong with the answer. */
  readonly reason: string;
  /** The observation's size in bytes, as sent (or as it would have been, for a skipped one). */
  readonly bytes: number;
  /** What was trimmed or left out of the observation. Left out means unknown, not fine. */
  readonly omitted: readonly string[];
}

/** Something the Supervisor did to a Run. */
export interface SupervisorIntervention {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly action: Exclude<SupervisorAction, "continue">;
  readonly reason: string;
}

/** What a Run's activity stream keeps: a Skill it loaded is among its Skills used instead. */
export type StreamedActivity = Exclude<RunActivity, { readonly kind: "skillLoaded" }>;

/** Something a Run's agent did, and when. */
export type RunActivityEntry = StreamedActivity & {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
};

/** A summary of what is in flight and what is waiting on the owner. */
export interface FactoryStatus {
  /** Phases that have open Orders, in lifecycle order; each phase's Orders oldest first. */
  readonly openOrdersByPhase: readonly { readonly phase: OrderPhase; readonly orders: readonly OrderView[] }[];
  /** How many items are in the Inbox. */
  readonly inboxCount: number;
  /** Whether new Runs may start factory-wide, and what holds them if not: newRunsStatus. */
  readonly newRuns: NewRunsStatus;
}

/** A Slack thread: the channel and the `ts` of the thread's first message. */
export interface SlackThread {
  readonly channel: string;
  readonly threadTs: string;
}

/** The Order with one of its Runs changed. */
export function withRun(order: OrderView, runId: string, change: Partial<RunView>): OrderView {
  return { ...order, runs: order.runs.map((run) => (run.id === runId ? { ...run, ...change } : run)) };
}

/**
 * The Ticket's latest attempt, 0 before its first. An attempt is a fresh
 * Implementer Run with every Reviewer Run and later Implementer pass of its
 * review rounds; they all carry its number.
 */
export function latestAttempt(order: OrderView, ticketId: string): number {
  return Math.max(0, ...order.runs.filter((run) => run.ticketId === ticketId).map((run) => run.attempt ?? 1));
}

/** Whether the Run failed, and its attempt at the Ticket with it: a Second-vendor Reviewer that couldn't review fails no attempt (ADR-0024). */
export function failedItsAttempt(run: Pick<RunView, "status" | "secondVendor">): boolean {
  return run.status === "Failed" && run.secondVendor === undefined;
}

/** Where a Reviewer Run (a Role Reviewer or a Lens) stands in its review round. */
export type ReviewerState = "reviewing" | "starting again" | "passed" | "changes requested" | "failed" | "stopped";

/**
 * Where a Reviewer Run stands, for the review round (reviews.ts: it waits
 * while any Reviewer is reviewing or starting again) and the Ticket card
 * (lenses.ts). A Reviewer whose sandbox failed starts again; so does one that
 * finished without a verdict, because its verdict contradicted its findings
 * and it is being asked again.
 */
export function reviewerState(run: Pick<RunView, "status" | "verdict">): ReviewerState {
  switch (run.status) {
    case "Running":
    case "WaitingOnOwner":
      return "reviewing";
    case "SandboxFailed":
      return "starting again";
    case "Finished":
      return run.verdict === "Passed" ? "passed" : run.verdict === "ChangesRequested" ? "changes requested" : "starting again";
    case "Failed":
      return "failed";
    case "Interrupted":
    case "Stopped":
      return "stopped";
  }
}

/** Whether the review round still waits for this Reviewer. */
export function reviewerPending(run: Pick<RunView, "status" | "verdict">): boolean {
  const state = reviewerState(run);
  return state === "reviewing" || state === "starting again";
}

/**
 * The Implementer passes of `run`'s attempt at its Ticket, oldest first: the
 * finished ones, and `run` itself whatever its status. What "this attempt's
 * work" means for its changed files, its evidence map and its Diff checks.
 */
export function attemptPasses(order: OrderView, run: RunView): RunView[] {
  return order.runs.filter(
    (candidate) =>
      candidate.ticketId === run.ticketId &&
      candidate.reviewer !== true &&
      (candidate.attempt ?? 1) === (run.attempt ?? 1) &&
      (candidate.status === "Finished" || candidate.id === run.id),
  );
}

/**
 * The Target Repo of the Order's Ticket `ticketId`: the repo its issue,
 * Integration Branch, Repo image, finish check, Diff check and conflict
 * passes belong to. The Order's first repo for a Run with no Ticket (a PM,
 * Verifier or changelog Run); for a Ticket the Order doesn't know, the repo
 * its id names (ticket-ids.ts).
 */
export function ticketRepo(order: Pick<OrderView, "targetRepo" | "tickets">, ticketId: string | undefined): string {
  if (ticketId === undefined) return order.targetRepo;
  return order.tickets.find((ticket) => ticket.id === ticketId)?.targetRepo ?? ticketRef(order, ticketId).targetRepo;
}

/**
 * An Order as saved before Orders had several Target Repos and Tickets had
 * one, brought up to date with no migration step: its `targetRepos` is
 * `[targetRepo]`, and each Ticket without a repo gets the Order's first. An
 * up-to-date Order comes back as it is.
 */
export function withOrderRepos(saved: OrderView): OrderView {
  const legacy = saved as Omit<OrderView, "targetRepos" | "tickets"> & {
    readonly targetRepos?: readonly string[];
    readonly tickets: readonly (Omit<TicketView, "targetRepo"> & { readonly targetRepo?: string })[];
  };
  const targetRepos = legacy.targetRepos !== undefined && legacy.targetRepos.length > 0 ? legacy.targetRepos : [legacy.targetRepo];
  const tickets = legacy.tickets.map((ticket): TicketView => (ticket.targetRepo === undefined ? { ...ticket, targetRepo: legacy.targetRepo } : (ticket as TicketView)));
  const unchanged = targetRepos === legacy.targetRepos && tickets.every((ticket, index) => ticket === legacy.tickets[index]);
  return unchanged ? saved : { ...legacy, targetRepos, tickets };
}

/** An issue filed for a Ticket. */
export interface FiledIssue {
  /** Its number in the Ticket's Target Repo's tracker. */
  readonly id: string;
  readonly title: string;
  readonly url: string;
}

/** What became of the issues a Ticket asked for. */
export interface TicketIssues {
  readonly filed: readonly FiledIssue[];
  /** The titles the owner chose not to file. */
  readonly declined: readonly string[];
}

/** The Order's last Verifying round that has verdicts. */
export function lastVerifiedRound(order: Pick<OrderView, "holdout">): VerifyingRound | undefined {
  return order.holdout?.rounds.findLast((round) => round.results !== undefined);
}
