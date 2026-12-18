import type {
  AgentRunner,
  AssistantMcpConnection,
  AssistantMcpRefreshTokenRenewal,
  AssistantMcpSignInRefused,
  AssistantMcpToolsResult,
  HostResolver,
  ClaudeAccountCheck,
  ClaudeAccountCheckResult,
  AssistantHeartbeatReport,
  AssistantWatched,
  AssistantHeartbeatRequest,
  AssistantActionDecision,
  AssistantActionOutcome,
  AssistantGitHubWriteRequest,
  AssistantMcpCallRequest,
  AssistantAccessEntry,
  AssistantGitHubState,
  AssistantOrderSuggestion,
  AssistantOutboundAction,
  AssistantMailQuery,
  AssistantMemoryChange,
  AssistantMemoryChangeOutcome,
  AssistantMemoryEntry,
  AssistantMemoryPage,
  AssistantMemoryQuery,
  AssistantNoteAnswer,
  AssistantNoteRequest,
  AssistantFact,
  AssistantFactRequest,
  AssistantFactsAnswer,
  AssistantPort,
  AssistantReport,
  AssistantTaskRequest,
  BrainChange,
  BrainProposal,
  BrainStore,
  Clock,
  ChangeSize,
  Check,
  CommitSummary,
  Cost,
  EventLog,
  EventRecord,
  EvidenceContent,
  EvidenceFile,
  EvidenceStore,
  FileChange,
  ForemanPorts,
  BranchDeletion,
  DeliveredBranch,
  LocalRepoResolution,
  LocalRepos,
  MergeOutcome,
  MergeRequest,
  NewPullRequest,
  NewTicket,
  PlanLimit,
  ClaudeAccountRefusal,
  ClaudeAccountRefusalKind,
  NewRepo,
  ProposedBranch,
  PullRequest,
  PullRequestChecks,
  RepoDoc,
  RepoDocs,
  Repo,
  RepoHost,
  TestRunRequest,
  TestRunResult,
  RepoFileEntry,
  RepoPullRequest,
  ReattachedRun,
  ResumedTurn,
  RunActivity,
  RunEvent,
  RunHandle,
  RunRequest,
  SecretRef,
  SecretStore,
  StateStore,
  Ticket,
  TicketComment,
  TicketFilter,
  Timer,
  Tracker,
  AssessmentReply,
  AssessmentRequest,
  SupervisorModel,
  WorkInProgress,
  SkillFetch,
  SkillFile,
  SkillSource,
  PruneImagesRequest,
  RepoImageBuildOptions,
  RepoImageRequest,
  SandboxImageBuild,
  SandboxImages,
} from "../ports/index.ts";
import { ONBOARDING_IMAGE_REPOSITORY, REPO_IMAGE_REPOSITORY, repoImageSlug, SANDBOX_BUILD_TIMEOUT_MS } from "../ports/sandbox-images.ts";
import { duration } from "../retries.ts";
import { findSkillFolder, splitAtFolder } from "../skill-library.ts";
import { SUPERVISOR_CHECKS, type SupervisorScores } from "../supervisor-policy.ts";
import type { DiffCheckResult } from "../diff-check.ts";
import { checkDiff } from "../diff-check-patterns.ts";
import type { ForemanEvent } from "../events.ts";
import { eventRecord } from "../ports/event-log.ts";
import { PullRequestBehindError } from "../ports/repo-host.ts";
import type { AssistantAnswer, AssistantFailure, AssistantMcpToolDrift, AssistantNote, McpToolDefinition } from "../ports/assistant.ts";
import { mcpToolDrift } from "../mcp-connections.ts";
import { assertConnectionSecretName, assertConnectionSecretValue, type ConnectionSecretName, type ConnectionSecrets } from "../ports/connection-secrets.ts";
import { evidenceContentType, evidencePathSegments, isEvidenceRunId } from "../evidence.ts";
import { ONBOARDING_FILES } from "../onboarding.ts";
import { isLocalRepo } from "../target-repos.ts";
import { crossRepoTicket } from "../ticket-ids.ts";
import { branchPrefixRefusal, deliveredBranchFor } from "../branches.ts";
import { PASS_VERDICT } from "../reviews.ts";
import { FakeOAuthHttp } from "./fake-oauth-server.ts";
import {
  assertBrainChange,
  assertBrainFilePath,
  assertBrainPagePath,
  BRAIN_SKELETON,
  brainFileFolder,
  brainFolder,
  isBrainPagePath,
  isInBrainFolder,
} from "../brain.ts";

/**
 * A clock that only moves when told to. Its timers run as `advance` moves
 * time past them, earliest first, each with the clock set to its due time;
 * `advance` resolves once every task it ran has settled.
 */
export class FakeClock implements Clock {
  #now: Date;
  #timers: { readonly at: number; readonly seq: number; readonly task: () => unknown }[] = [];
  #seq = 0;
  constructor(now: Date = new Date("2026-01-01T00:00:00Z")) {
    this.#now = now;
  }
  now(): Date {
    return new Date(this.#now);
  }
  set(now: Date): void {
    this.#now = now;
  }
  setTimer(delayMs: number, task: () => unknown): Timer {
    const timer = { at: this.#now.getTime() + Math.max(0, delayMs), seq: this.#seq++, task };
    this.#timers.push(timer);
    return {
      cancel: () => {
        this.#timers = this.#timers.filter((candidate) => candidate !== timer);
      },
    };
  }
  async advance(ms: number): Promise<void> {
    const until = this.#now.getTime() + ms;
    for (;;) {
      const due = this.#timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      this.#timers = this.#timers.filter((timer) => timer !== due);
      // Time never goes back: a timer that fell due while the clock was `set` past it runs late, at the current time.
      this.#now = new Date(Math.max(due.at, this.#now.getTime()));
      await due.task();
    }
    this.#now = new Date(until);
  }
}

/**
 * A checkpoint in memory. Like a file, it keeps only what survives a trip
 * through JSON, so state that wouldn't persist doesn't seem to.
 */
export class InMemoryStateStore implements StateStore {
  #saved: string | undefined;
  /** How many times a checkpoint was saved. */
  saves = 0;
  async load(): Promise<unknown> {
    return this.#saved === undefined ? undefined : JSON.parse(this.#saved);
  }
  async save(state: unknown): Promise<void> {
    this.#saved = JSON.stringify(state);
    this.saves += 1;
  }
  /** The checkpoint as saved, for a test to look into. */
  get text(): string | undefined {
    return this.#saved;
  }
}

export class InMemoryEventLog implements EventLog {
  readonly #records: EventRecord[] = [];
  async append(event: ForemanEvent): Promise<void> {
    this.#records.push(eventRecord(event));
  }
  async read(): Promise<readonly EventRecord[]> {
    return [...this.#records];
  }
}

export interface InMemoryTrackerOptions {
  /**
   * Other repos' trackers, for a blocker written `owner/name#n`. Without it
   * this tracker stands in for every repo (as the fakes' one shared tracker
   * does), so `n` is one of its own Tickets.
   */
  readonly repos?: (repo: string) => Tracker | undefined;
}

export class InMemoryTracker implements Tracker {
  readonly #tickets = new Map<string, MutableTicket>();
  readonly #comments = new Map<string, TicketComment[]>();
  readonly #pullRequests: PullRequest[] = [];
  readonly #repos: InMemoryTrackerOptions["repos"];

  constructor(options: InMemoryTrackerOptions = {}) {
    this.#repos = options.repos;
  }

  async createTicket(input: NewTicket): Promise<Ticket> {
    for (const blockerId of input.blockedBy ?? []) await this.#requireBlocker(blockerId);
    const ticket: MutableTicket = {
      id: String(this.#tickets.size + 1),
      title: input.title,
      body: input.body,
      labels: [...new Set(input.labels ?? [])],
      blockedBy: [...new Set(input.blockedBy ?? [])],
      state: "open",
      url: `memory://issues/${this.#tickets.size + 1}`,
    };
    this.#tickets.set(ticket.id, ticket);
    return snapshot(ticket);
  }
  async getTicket(id: string): Promise<Ticket | undefined> {
    const ticket = this.#tickets.get(id);
    return ticket && snapshot(ticket);
  }
  async listTickets(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    return [...this.#tickets.values()].filter((ticket) => matches(ticket, filter)).map(snapshot);
  }
  async frontier(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    const open = await this.listTickets({ ...filter, state: "open" });
    const frontier: Ticket[] = [];
    for (const ticket of open) {
      const states = await Promise.all(ticket.blockedBy.map(async (blockerId) => (await this.#blocker(blockerId))?.state));
      if (states.every((state) => state === "closed")) frontier.push(ticket);
    }
    return frontier;
  }
  async addBlocker(id: string, blockerId: string): Promise<void> {
    const ticket = this.#require(id);
    await this.#requireBlocker(blockerId);
    if (!ticket.blockedBy.includes(blockerId)) ticket.blockedBy.push(blockerId);
  }
  async addLabels(id: string, labels: readonly string[]): Promise<void> {
    const ticket = this.#require(id);
    ticket.labels = [...new Set([...ticket.labels, ...labels])];
  }
  async removeLabels(id: string, labels: readonly string[]): Promise<void> {
    const ticket = this.#require(id);
    ticket.labels = ticket.labels.filter((label) => !labels.includes(label));
  }
  async comment(id: string, body: string): Promise<void> {
    this.#require(id);
    this.#comments.set(id, [...(this.#comments.get(id) ?? []), { author: "factory", body }]);
  }
  async listComments(id: string): Promise<readonly TicketComment[]> {
    this.#require(id);
    return [...(this.#comments.get(id) ?? [])];
  }
  async openPullRequest(input: NewPullRequest): Promise<PullRequest> {
    const existing = this.#pullRequests.find((pr) => pr.head === input.head && pr.base === input.base);
    if (existing) return existing;
    const id = String(this.#pullRequests.length + 1);
    const pullRequest: PullRequest = {
      id,
      url: `memory://pull/${id}`,
      head: input.head,
      base: input.base,
      title: input.title,
    };
    this.#pullRequests.push(pullRequest);
    return pullRequest;
  }
  async closeTicket(id: string): Promise<void> {
    this.#require(id).state = "closed";
  }
  /** Its Tickets, comments and pull requests as plain JSON, so a fake world can outlive a restart of the UI server. */
  snapshot(): unknown {
    return { tickets: [...this.#tickets.values()], comments: [...this.#comments], pullRequests: this.#pullRequests };
  }
  restore(saved: unknown): void {
    const { tickets, comments, pullRequests } = saved as {
      tickets: MutableTicket[];
      comments: [string, TicketComment[]][];
      pullRequests: PullRequest[];
    };
    this.#tickets.clear();
    for (const ticket of tickets) this.#tickets.set(ticket.id, ticket);
    this.#comments.clear();
    for (const [id, list] of comments) this.#comments.set(id, list);
    this.#pullRequests.splice(0, this.#pullRequests.length, ...pullRequests);
  }
  #require(id: string): MutableTicket {
    const ticket = this.#tickets.get(id);
    if (!ticket) throw new Error(`No Ticket ${id}`);
    return ticket;
  }
  /** A blocker of this repo, or of another (`owner/name#n`) through its tracker. */
  async #blocker(id: string): Promise<Pick<Ticket, "state"> | undefined> {
    const elsewhere = crossRepoTicket(id);
    if (elsewhere === undefined) return this.#tickets.get(id);
    if (this.#repos === undefined) return this.#tickets.get(elsewhere.id);
    return this.#repos(elsewhere.repo)?.getTicket(elsewhere.id);
  }
  async #requireBlocker(id: string): Promise<void> {
    if ((await this.#blocker(id)) === undefined) throw new Error(`No Ticket ${id}`);
  }
}

type MutableTicket = { -readonly [K in keyof Ticket]: Ticket[K] } & { labels: string[]; blockedBy: string[] };

function snapshot(ticket: MutableTicket): Ticket {
  return { ...ticket, labels: [...ticket.labels], blockedBy: [...ticket.blockedBy] };
}

function matches(ticket: Ticket, filter: TicketFilter): boolean {
  const state = filter.state ?? "all";
  if (state !== "all" && ticket.state !== state) return false;
  return (filter.labels ?? []).every((label) => ticket.labels.includes(label));
}

interface FakeCommit {
  readonly sha: string;
  readonly subject: string;
  readonly parents: readonly string[];
  /** The files this commit changed, by path, with their whole new content. */
  readonly changes: Readonly<Record<string, string>>;
}

/**
 * Git history in memory: a commit graph per Target Repo, starting with one
 * commit on `main`. Like git, a merge conflicts when both sides changed the
 * same file differently since they forked. `commit` stands in for a Run's work.
 */
export class InMemoryRepo implements Repo {
  readonly defaultBranch = "main";
  readonly #repos = new Map<string, { commits: Map<string, FakeCommit>; branches: Map<string, string> }>();
  #shas = 0;

  async createBranch(targetRepo: string, branch: string): Promise<void> {
    this.#refuseDefault(branch);
    const { branches } = this.#repo(targetRepo);
    if (!branches.has(branch)) branches.set(branch, branches.get(this.defaultBranch)!);
  }

  async merge(targetRepo: string, request: MergeRequest): Promise<MergeOutcome> {
    return this.#merge(targetRepo, request);
  }

  async mergeDefaultBranch(targetRepo: string, into: string, message: string): Promise<MergeOutcome> {
    return this.#merge(targetRepo, { from: this.defaultBranch, into, message });
  }

  async refreshBranch(targetRepo: string, branch: string, onto: string, message: string): Promise<MergeOutcome> {
    this.#tip(targetRepo, branch);
    return this.#merge(targetRepo, { from: onto, into: branch, message });
  }

  /**
   * Stands in for an agent's resolved merge in a conflict pass: commits
   * `files` (the resolution, path to whole content) on `branch` as a merge
   * commit whose second parent is `from`'s tip. Returns the sha.
   */
  resolveMerge(targetRepo: string, branch: string, from: string, subject: string, files: Readonly<Record<string, string>>): string {
    const sha = this.#add(targetRepo, subject, [this.#tip(targetRepo, branch), this.#tip(targetRepo, from)], files);
    this.#repo(targetRepo).branches.set(branch, sha);
    return sha;
  }

  /**
   * Lands `branch` on the default branch, as the host does when a pull request
   * from it is merged. A branch this repo doesn't have (e.g. an Onboarding
   * Run's, which the fake never committed) changes nothing.
   */
  landOnDefault(targetRepo: string, branch: string): void {
    const repo = this.#repo(targetRepo);
    const from = repo.branches.get(branch);
    if (from === undefined) return;
    const main = this.#tip(targetRepo, this.defaultBranch);
    if (this.#ancestors(targetRepo, main).has(from)) return;
    repo.branches.set(this.defaultBranch, this.#add(targetRepo, `Merge ${branch}`, [main, from], {}));
  }

  async #merge(targetRepo: string, request: MergeRequest): Promise<MergeOutcome> {
    this.#refuseDefault(request.into);
    const repo = this.#repo(targetRepo);
    const into = this.#tip(targetRepo, request.into);
    const from = this.#tip(targetRepo, request.from);
    if (this.#ancestors(targetRepo, into).has(from)) return { merged: true, commit: into, commits: [] };
    const ours = this.#changes(targetRepo, into, from);
    const theirs = this.#changes(targetRepo, from, into);
    const conflicts = Object.keys(theirs)
      .filter((path) => path in ours && ours[path] !== theirs[path])
      .sort();
    if (conflicts.length > 0) return { merged: false, conflicts };
    const commits = this.#only(targetRepo, from, into).filter((commit) => commit.parents.length < 2);
    const merge = this.#add(targetRepo, request.message, [into, from], {});
    repo.branches.set(request.into, merge);
    return { merged: true, commit: merge, commits: commits.map(({ sha, subject }) => ({ sha, subject })) };
  }

  async log(targetRepo: string, branch: string, base: string = this.defaultBranch): Promise<readonly CommitSummary[]> {
    const from = this.#tip(targetRepo, base);
    const tip = this.#repo(targetRepo).branches.get(branch);
    if (tip === undefined) return [];
    return this.#only(targetRepo, tip, from)
      .filter((commit) => commit.parents.length < 2)
      .map(({ sha, subject }) => ({ sha, subject }));
  }

  async commitFiles(targetRepo: string, change: FileChange): Promise<CommitSummary> {
    this.#refuseDefault(change.branch);
    await this.createBranch(targetRepo, change.branch);
    const sha = await this.commit(targetRepo, change.branch, change.message, change.files);
    return { sha, subject: change.message.split("\n")[0]! };
  }

  async tip(targetRepo: string, branch: string): Promise<string | undefined> {
    return this.tipOf(targetRepo, branch);
  }

  async readFile(targetRepo: string, branch: string, path: string): Promise<string | undefined> {
    return this.fileAt(targetRepo, branch, path);
  }

  async changedFiles(targetRepo: string, commits: readonly string[]): Promise<readonly string[]> {
    const { commits: known } = this.#repo(targetRepo);
    return [...new Set(commits.flatMap((sha) => Object.keys(known.get(sha)?.changes ?? {})))];
  }

  async deleteBranches(targetRepo: string, prefix: string): Promise<BranchDeletion> {
    const refusal = branchPrefixRefusal(prefix, this.defaultBranch);
    if (refusal !== undefined) throw new Error(refusal);
    const { branches } = this.#repo(targetRepo);
    const deleted = [...branches.keys()].filter((branch) => branch.startsWith(`${prefix}/`));
    for (const branch of deleted) branches.delete(branch);
    return { deleted, failed: [] };
  }

  /** The branch's tip sha, or undefined if there's no such branch. */
  tipOf(targetRepo: string, branch: string): string | undefined {
    return this.#repo(targetRepo).branches.get(branch);
  }

  /** Every branch the Target Repo has, sorted, for tests to look at. */
  branches(targetRepo: string): readonly string[] {
    return [...this.#repo(targetRepo).branches.keys()].sort();
  }

  /** The file's content at the branch's tip, or undefined if no commit on it wrote the file. */
  fileAt(targetRepo: string, branch: string, path: string): string | undefined {
    const repo = this.#repo(targetRepo);
    const tip = repo.branches.get(branch);
    if (tip === undefined) return undefined;
    const commits = [...this.#ancestors(targetRepo, tip)]
      .map((sha) => repo.commits.get(sha)!)
      .sort((a, b) => Number.parseInt(b.sha, 16) - Number.parseInt(a.sha, 16));
    return commits.find((commit) => path in commit.changes)?.changes[path];
  }

  /** Commits `files` on `branch`, first creating it from `base` if it doesn't exist. Returns the sha. */
  async commit(
    targetRepo: string,
    branch: string,
    subject: string,
    files: Readonly<Record<string, string>>,
    base: string = this.defaultBranch,
  ): Promise<string> {
    const { branches } = this.#repo(targetRepo);
    const parent = branches.get(branch) ?? this.#tip(targetRepo, base);
    const sha = this.#add(targetRepo, subject, [parent], files);
    branches.set(branch, sha);
    return sha;
  }

  /** Every repo's commit graph as plain JSON, so a fake world can outlive a restart of the UI server. */
  snapshot(): unknown {
    return {
      shas: this.#shas,
      repos: [...this.#repos].map(([name, repo]) => [name, { commits: [...repo.commits.values()], branches: [...repo.branches] }]),
    };
  }
  restore(saved: unknown): void {
    const { shas, repos } = saved as { shas: number; repos: [string, { commits: FakeCommit[]; branches: [string, string][] }][] };
    this.#shas = shas;
    this.#repos.clear();
    for (const [name, repo] of repos) {
      this.#repos.set(name, { commits: new Map(repo.commits.map((commit) => [commit.sha, commit])), branches: new Map(repo.branches) });
    }
  }

  #repo(targetRepo: string) {
    let repo = this.#repos.get(targetRepo);
    if (!repo) {
      repo = { commits: new Map(), branches: new Map() };
      this.#repos.set(targetRepo, repo);
      repo.branches.set(this.defaultBranch, this.#add(targetRepo, "Initial commit", [], {}, repo));
    }
    return repo;
  }

  #add(
    targetRepo: string,
    subject: string,
    parents: readonly string[],
    changes: Readonly<Record<string, string>>,
    repo = this.#repo(targetRepo),
  ): string {
    const sha = (++this.#shas).toString(16).padStart(7, "0");
    repo.commits.set(sha, { sha, subject, parents, changes: { ...changes } });
    return sha;
  }

  #tip(targetRepo: string, branch: string): string {
    const tip = this.#repo(targetRepo).branches.get(branch);
    if (tip === undefined) throw new Error(`There is no branch ${branch} in ${targetRepo}`);
    return tip;
  }

  /** Commits reachable from `tip` but not from `other`, oldest first. */
  #only(targetRepo: string, tip: string, other: string): FakeCommit[] {
    const excluded = this.#ancestors(targetRepo, other);
    return [...this.#ancestors(targetRepo, tip)]
      .filter((sha) => !excluded.has(sha))
      .map((sha) => this.#repo(targetRepo).commits.get(sha)!)
      .sort((a, b) => Number.parseInt(a.sha, 16) - Number.parseInt(b.sha, 16));
  }

  /** What `branch` changed since it forked from the default branch: each path's latest content. None for a branch it doesn't have. */
  changesOn(targetRepo: string, branch: string): Readonly<Record<string, string>> | undefined {
    const tip = this.#repo(targetRepo).branches.get(branch);
    if (tip === undefined) return undefined;
    return this.#changes(targetRepo, tip, this.#tip(targetRepo, this.defaultBranch));
  }

  /** What `tip` changed since it forked from `other`: each path's latest content. */
  #changes(targetRepo: string, tip: string, other: string): Record<string, string> {
    const changes: Record<string, string> = {};
    for (const commit of this.#only(targetRepo, tip, other)) Object.assign(changes, commit.changes);
    return changes;
  }

  #ancestors(targetRepo: string, sha: string): Set<string> {
    const { commits } = this.#repo(targetRepo);
    const seen = new Set<string>();
    const stack = [sha];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...commits.get(next)!.parents);
    }
    return seen;
  }

  #refuseDefault(branch: string): void {
    if (branch === this.defaultBranch) throw new Error(`Refusing to write the default branch ${branch}`);
  }
}

/** A Brain in memory. It starts with the skeleton and keeps every commit it was given. */
export class InMemoryBrainStore implements BrainStore {
  readonly #pages = new Map<string, string>(BRAIN_SKELETON.map((page) => [page.path, page.content]));
  /** The Skill Library's files; its markdown files are pages too, as in a git Brain. */
  readonly #files = new Map<string, Uint8Array>();
  /** The paths of the files whose executable bit is set. */
  readonly #executable = new Set<string>();
  readonly commits: BrainChange[] = [];
  async read(path: string): Promise<string | undefined> {
    assertBrainPagePath(path);
    const file = this.#files.get(path);
    return file === undefined ? this.#pages.get(path) : new TextDecoder().decode(file);
  }
  async list(dir: string): Promise<readonly string[]> {
    const folder = brainFolder(dir);
    const files = [...this.#files.keys()].filter((path) => isBrainPagePath(path));
    return [...this.#pages.keys(), ...files].filter((path) => isInBrainFolder(path, folder)).sort();
  }
  async readFile(path: string): Promise<Uint8Array | undefined> {
    assertBrainFilePath(path);
    const file = this.#files.get(path);
    return file === undefined ? undefined : new Uint8Array(file);
  }
  async listFiles(dir: string): Promise<readonly string[]> {
    const folder = brainFileFolder(dir);
    return [...this.#files.keys()].filter((path) => isInBrainFolder(path, folder)).sort();
  }
  async executableFiles(dir: string): Promise<readonly string[]> {
    return (await this.listFiles(dir)).filter((path) => this.#executable.has(path));
  }
  async commit(change: BrainChange): Promise<void> {
    assertBrainChange(change);
    for (const page of change.pages) this.#pages.set(page.path, page.content);
    for (const path of change.remove ?? []) {
      this.#files.delete(path);
      this.#executable.delete(path);
    }
    for (const file of change.files ?? []) {
      this.#files.set(file.path, new Uint8Array(file.bytes));
      if (file.executable === true) this.#executable.add(file.path);
      else this.#executable.delete(file.path);
    }
    this.commits.push(change);
  }
  /** Its pages and files as plain JSON, so a fake world can outlive a restart of the UI server. */
  snapshot(): unknown {
    return {
      pages: [...this.#pages],
      files: [...this.#files].map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]),
      executable: [...this.#executable],
    };
  }
  restore(saved: unknown): void {
    this.#pages.clear();
    this.#files.clear();
    this.#executable.clear();
    // Before the Skill Library, a snapshot was the pages alone.
    const { pages, files = [], executable = [] } = (Array.isArray(saved) ? { pages: saved } : saved) as {
      pages: [string, string][];
      files?: [string, string][];
      executable?: string[];
    };
    for (const [path, content] of pages) this.#pages.set(path, content);
    for (const [path, base64] of files) this.#files.set(path, new Uint8Array(Buffer.from(base64, "base64")));
    for (const path of executable) this.#executable.add(path);
  }
}

/** A pull request as the in-memory host keeps it. */
export interface FakePullRequest extends RepoPullRequest {
  readonly targetRepo: string;
  /** The branch in the factory's clone; a Delivered branch keeps the latest one pushed to it. */
  branch: string;
  readonly title: string;
  body: string;
  delivered?: DeliveredBranch;
  state: "open" | "merged" | "closed";
  /** Why it was closed, if it was. */
  closingComment?: string;
  /** How many times its branch was pushed: 1 when it was opened, then once per update. */
  pushes: number;
}

/**
 * Target Repos in memory. A repo it hasn't been told about is an existing,
 * onboarded repo: its default branch has every file Onboarding adds. Tests
 * describe other repos with `setFiles`. Merging and closing follow the host's
 * rules: only an open pull request can be merged or closed, and merging one
 * that is already merged changes nothing.
 */
export class InMemoryRepoHost implements RepoHost {
  readonly #files = new Map<string, Set<string>>();
  /** File contents by repo, then path. A file listed by `setFiles` alone reads as empty. */
  readonly #contents = new Map<string, Map<string, string>>();
  readonly #unmergeable = new Map<string, string>();
  readonly #checks = new Map<string, readonly Check[]>();
  readonly #ci = new Map<string, readonly Check[]>();
  /** Repos whose host says which commit it read the Checks on, as GitHub does. */
  readonly #reportsHeads = new Set<string>();
  /** The commit each pull request's Checks are read on, by `repo#number`, where its host says. */
  readonly #heads = new Map<string, string>();
  /** Pull requests behind their base branch, by `repo#number`: merging them throws PullRequestBehindError until they are updated. */
  readonly #behind = new Set<string>();
  /** Why bringing a pull request up to date fails, by `repo#number`, as a conflict would. */
  readonly #updateRefusals = new Map<string, string>();
  /** The head a pull request's branch was given by bringing it up to date, by `repo#number`, until the next push. */
  readonly #updatedHeads = new Map<string, string>();
  /** Every pull request brought up to date with its base branch, by number, in order. */
  readonly branchUpdates: string[] = [];
  readonly #repo: InMemoryRepo | undefined;
  readonly pullRequests: FakePullRequest[] = [];
  /** Repos that don't exist on the host until created, by name or by `prefix*`. Every other repo exists. */
  readonly #missing = new Set<string>();
  /** Owners the factory's login can't create repos in. */
  readonly #noCreating = new Set<string>();
  /** Why creating a repo fails, by repo. */
  readonly #createFailures = new Map<string, string>();
  /** Why looking a repo up fails, when it does. */
  #lookupFailure: string | undefined;
  /** Every repo the Foreman created, in order. */
  readonly createdRepos: NewRepo[] = [];
  /** Branches the owner has checked out in a Local repo's folder, as `repo#branch`. */
  readonly #checkedOut = new Set<string>();
  readonly #localRepos: LocalRepos | undefined;

  /**
   * With `repo`, the factory's clone of each Target Repo: merging a pull
   * request lands its branch on that repo's default branch, as merging on
   * GitHub moves main.
   */
  constructor(options: { readonly repo?: InMemoryRepo; readonly localRepos?: LocalRepos } = {}) {
    this.#repo = options.repo;
    this.#localRepos = options.localRepos;
  }

  /** The owner checks out `branch` in the Local repo's folder, so the factory won't push to it or delete it. */
  checkOut(targetRepo: string, branch: string): void {
    this.#checkedOut.add(`${targetRepo}#${branch}`);
  }
  /** The owner switches away from `branch` in the Local repo's folder. */
  switchAway(targetRepo: string, branch: string): void {
    this.#checkedOut.delete(`${targetRepo}#${branch}`);
  }
  #refuseCheckedOut(targetRepo: string, branch: string, doing: string): void {
    if (this.#checkedOut.has(`${targetRepo}#${branch}`)) {
      throw new Error(`${branch} is checked out in your folder, so the factory won't ${doing} it: it never changes a branch checked out in your repo.`);
    }
  }
  /** The owner merges the Delivered branch into their default branch, as `git merge` in their folder would. */
  ownerMerges(targetRepo: string, number: string): void {
    const pr = this.#require(targetRepo, number);
    pr.state = "merged";
    this.#repo?.landOnDefault(targetRepo, pr.branch);
  }
  /** A Local repo's "pull request": the branch pushed into the owner's folder as `factory/<name>`, with its diff. */
  /** Every Delivered branch the factory tried to deliver, by name, in order, refused or not. */
  readonly deliveryAttempts: string[] = [];
  async #deliver(input: ProposedBranch): Promise<RepoPullRequest> {
    const name = input.deliverAs ?? deliveredBranchFor(input.branch);
    if (!/^factory\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`Not a Delivered branch: ${JSON.stringify(name)}.`);
    this.deliveryAttempts.push(name);
    this.#refuseCheckedOut(input.targetRepo, name, "deliver to");
    const resolved = await this.#localRepos?.resolveName(input.targetRepo);
    const folder = resolved?.ok ? resolved.folder : `/${input.targetRepo}`;
    const changes = this.#repo?.changesOn(input.targetRepo, input.branch) ?? {};
    const paths = Object.keys(changes).sort();
    const lines = (content: string) => content.split("\n").filter((line, index, all) => line !== "" || index < all.length - 1);
    const stat = paths.map((path) => ` ${path} | ${lines(changes[path]!).length} +`).join("\n");
    const patch = paths
      .map((path) => [`diff --git a/${path} b/${path}`, "--- /dev/null", `+++ b/${path}`, ...lines(changes[path]!).map((line) => `+${line}`)].join("\n"))
      .join("\n");
    const delivered = { branch: name, folder, defaultBranch: "main", mergeCommand: `git merge ${name}`, stat, patch, patchTruncated: false };
    const url = `file://${folder}`;
    const open = this.pullRequests.find((pr) => pr.targetRepo === input.targetRepo && pr.number === name && pr.state === "open");
    if (open) {
      open.pushes += 1;
      open.body = input.body;
      open.branch = input.branch;
      open.delivered = delivered;
      return { number: name, url, delivered };
    }
    const others = this.pullRequests.filter((pr) => !(pr.targetRepo === input.targetRepo && pr.number === name));
    this.pullRequests.splice(0, this.pullRequests.length, ...others, { ...input, number: name, url, delivered, state: "open", pushes: 1 });
    return { number: name, url, delivered };
  }

  /**
   * Makes the repo one that doesn't exist on the host, as a typo or a repo
   * not made yet would be. A name ending in `*` stands for every repo it
   * starts.
   */
  removeRepo(targetRepo: string): void {
    this.#missing.add(targetRepo);
  }
  #isMissing(targetRepo: string): boolean {
    if (this.createdRepos.some((created) => created.targetRepo === targetRepo)) return false;
    return [...this.#missing].some((name) => (name.endsWith("*") ? targetRepo.startsWith(name.slice(0, -1)) : name === targetRepo));
  }
  /** Makes `owner` an account or organisation the factory's login can't create repos in. */
  refuseCreatingIn(owner: string): void {
    this.#noCreating.add(owner);
  }
  /** Makes creating the repo fail with `reason`, as the host would for a name already taken. */
  failCreating(targetRepo: string, reason: string): void {
    this.#createFailures.set(targetRepo, reason);
  }
  /** Makes every lookup fail with `reason`, as a host that can't be reached would. */
  failLookingUp(reason: string): void {
    this.#lookupFailure = reason;
  }
  async repoExists(targetRepo: string): Promise<boolean> {
    if (this.#lookupFailure !== undefined) throw new Error(this.#lookupFailure);
    return !this.#isMissing(targetRepo);
  }
  async canCreateRepoIn(owner: string): Promise<boolean> {
    if (this.#lookupFailure !== undefined) throw new Error(this.#lookupFailure);
    return !this.#noCreating.has(owner);
  }
  /** A new repo has a README on main and nothing else, so it isn't onboarded. */
  async createRepo(input: NewRepo): Promise<void> {
    const failure = this.#createFailures.get(input.targetRepo);
    if (failure !== undefined) throw new Error(failure);
    if (!this.#isMissing(input.targetRepo)) throw new Error(`${input.targetRepo} already exists`);
    if (this.#noCreating.has(input.targetRepo.split("/")[0]!)) throw new Error(`Can't create repos in ${input.targetRepo}`);
    this.createdRepos.push({ targetRepo: input.targetRepo, description: input.description });
    this.setFiles(input.targetRepo, ["README.md"]);
  }
  /** Sets the files on the repo's default branch. */
  setFiles(targetRepo: string, paths: readonly string[]): void {
    this.#files.set(targetRepo, new Set(paths));
    this.#contents.delete(targetRepo);
  }
  /** Puts a file with `content` on the repo's default branch, keeping its other files. */
  writeFile(targetRepo: string, path: string, content: string): void {
    const files = this.#files.get(targetRepo) ?? new Set(Object.values(ONBOARDING_FILES));
    this.#files.set(targetRepo, files.add(path));
    const contents = this.#contents.get(targetRepo) ?? new Map<string, string>();
    this.#contents.set(targetRepo, contents.set(path, content));
  }
  async readFile(targetRepo: string, path: string): Promise<string | undefined> {
    if (!(await this.hasFiles(targetRepo, [path]))) return undefined;
    const content = this.#contents.get(targetRepo)?.get(path);
    if (content !== undefined) return content;
    // An onboarded repo's Run Recipe says how to boot its app, as Onboarding asks.
    return path === ONBOARDING_FILES.runRecipe ? cannedRunRecipe(targetRepo) : "";
  }
  async listFiles(targetRepo: string, paths: readonly string[]): Promise<readonly RepoFileEntry[]> {
    const files = [...(this.#files.get(targetRepo) ?? new Set(Object.values(ONBOARDING_FILES)))];
    const listed = files.filter((file) => paths.some((path) => file === path || file.startsWith(`${path.replace(/\/+$/, "")}/`))).sort();
    return Promise.all(listed.map(async (path) => ({ path, blob: fakeHash((await this.readFile(targetRepo, path)) ?? "") })));
  }
  /** Makes merging the pull request fail with `reason`, as a conflict or branch protection would. */
  refuseMerge(number: string, reason: string): void {
    this.#unmergeable.set(number, reason);
  }
  /**
   * Main moved past the pull request, on a host that requires branches up to
   * date before merging: merging it throws PullRequestBehindError until
   * `updatePullRequestBranch` brings it up to date.
   */
  fallBehind(targetRepo: string, number: string): void {
    this.#require(targetRepo, number);
    this.#behind.add(`${targetRepo}#${number}`);
  }
  /** Makes bringing the pull request up to date fail with `reason`, as a merge conflict with main would. */
  refuseUpdate(targetRepo: string, number: string, reason: string): void {
    this.#updateRefusals.set(`${targetRepo}#${number}`, reason);
  }
  /**
   * Merges main into the pull request's branch, as GitHub's "Update branch"
   * does: it is no longer behind, its branch gets a new head (which a host
   * that says reports), and its Checks start over as the repo's CI.
   */
  async updatePullRequestBranch(targetRepo: string, number: string): Promise<void> {
    const pr = this.#require(targetRepo, number);
    if (pr.delivered) throw new Error(`The factory never updates a Delivered branch in ${targetRepo}: the owner merges it themselves (${number}).`);
    if (pr.state !== "open") throw new Error(`Pull request #${number} is ${pr.state}`);
    const key = `${targetRepo}#${number}`;
    const refusal = this.#updateRefusals.get(key);
    if (refusal !== undefined) throw new Error(refusal);
    this.#behind.delete(key);
    this.branchUpdates.push(number);
    const head = `${this.#tipOf(targetRepo, pr.branch) ?? number}-updated-${this.branchUpdates.filter((updated) => updated === number).length}`;
    this.#updatedHeads.set(key, head);
    this.#checks.set(key, this.#ci.get(targetRepo) ?? []);
    this.#setHead(targetRepo, number, head);
  }
  /** The tip of the pull request's branch: where it was brought up to date to, or else its branch's tip in the factory's clone. */
  #headOf(targetRepo: string, number: string, branch: string): string | undefined {
    return this.#updatedHeads.get(`${targetRepo}#${number}`) ?? this.#tipOf(targetRepo, branch);
  }
  /**
   * Gives the repo CI: every push to a pull request starts its Checks over as
   * `checks` (typically pending). A repo without CI reports none.
   */
  setCi(targetRepo: string, checks: readonly Check[]): void {
    this.#ci.set(targetRepo, checks);
  }
  /**
   * Makes the repo's host say which commit it read a pull request's Checks
   * on, as GitHub does: the branch's tip at the latest push, unless
   * `setChecks` says otherwise. The merge Gate then gives each push a settle
   * window, since such a host registers CI late.
   */
  reportHeads(targetRepo: string): void {
    this.#reportsHeads.add(targetRepo);
  }
  /**
   * Sets the Checks the host reports on the pull request's latest push, e.g.
   * once CI has finished; with `head`, as read on that commit instead (say,
   * the one before the push, when the host hasn't caught up with it yet).
   */
  setChecks(targetRepo: string, number: string, checks: readonly Check[], head?: string): void {
    const pr = this.#require(targetRepo, number);
    this.#checks.set(`${targetRepo}#${number}`, checks);
    this.#setHead(targetRepo, number, head ?? this.#headOf(targetRepo, number, pr.branch));
  }
  async checks(targetRepo: string, number: string): Promise<PullRequestChecks> {
    this.#require(targetRepo, number);
    const head = this.#heads.get(`${targetRepo}#${number}`);
    return { checks: this.#checks.get(`${targetRepo}#${number}`) ?? [], ...(head !== undefined && { head }) };
  }
  /**
   * Gives the repo CI on its default branch: every merged pull request's
   * merge commit starts its Checks there as `checks` (typically pending),
   * such as an image publish. Without it a merge has none.
   */
  setPostMergeCi(targetRepo: string, checks: readonly Check[]): void {
    this.#ci.set(`${targetRepo}@main`, checks);
  }
  /** Sets the Checks the host reports on main after the pull request merged, e.g. once its publish finished. */
  setPostMergeChecks(targetRepo: string, number: string, checks: readonly Check[]): void {
    this.#require(targetRepo, number);
    this.#checks.set(`${targetRepo}#${number}@main`, checks);
  }
  async postMergeChecks(targetRepo: string, number: string): Promise<PullRequestChecks> {
    const pr = this.#require(targetRepo, number);
    if (pr.state !== "merged" || pr.delivered) return { checks: [] };
    const head = this.#heads.get(`${targetRepo}#${number}@main`);
    return { checks: this.#checks.get(`${targetRepo}#${number}@main`) ?? [], ...(head !== undefined && { head }) };
  }
  /** A merge starts the repo's CI on main, on the merge commit (which a host that says reports as its head). */
  #merged(targetRepo: string, number: string): void {
    this.#checks.set(`${targetRepo}#${number}@main`, this.#ci.get(`${targetRepo}@main`) ?? []);
    const commit = this.#tipOf(targetRepo, "main");
    if (this.#reportsHeads.has(targetRepo) && commit !== undefined) this.#heads.set(`${targetRepo}#${number}@main`, commit);
  }
  #tipOf(targetRepo: string, branch: string): string | undefined {
    return this.#repo?.tipOf(targetRepo, branch);
  }
  #setHead(targetRepo: string, number: string, head: string | undefined): void {
    const key = `${targetRepo}#${number}`;
    if (this.#reportsHeads.has(targetRepo) && head !== undefined) this.#heads.set(key, head);
    else this.#heads.delete(key);
  }
  /**
   * A pull request's size, as GitHub counts it: what its branch changed since
   * main in the factory's clone, every line of a changed file added. None for a
   * Delivered branch (its stat says) or without a clone to read.
   */
  async changeSize(targetRepo: string, number: string): Promise<ChangeSize | undefined> {
    const pr = this.#require(targetRepo, number);
    if (pr.delivered) return undefined;
    const changes = this.#repo?.changesOn(targetRepo, pr.branch);
    if (changes === undefined) return undefined;
    const lines = Object.values(changes).reduce((count, content) => count + content.split("\n").filter((line, index, all) => line !== "" || index < all.length - 1).length, 0);
    return { files: Object.keys(changes).length, insertions: lines, deletions: 0 };
  }
  async hasFiles(targetRepo: string, paths: readonly string[]): Promise<boolean> {
    const files = this.#files.get(targetRepo) ?? new Set(Object.values(ONBOARDING_FILES));
    return paths.every((path) => files.has(path));
  }
  async proposeBranch(input: ProposedBranch): Promise<RepoPullRequest> {
    if (isLocalRepo(input.targetRepo)) return this.#deliver(input);
    const open = this.pullRequests.find(
      (pr) => pr.targetRepo === input.targetRepo && pr.branch === input.branch && pr.state === "open",
    );
    const ci = this.#ci.get(input.targetRepo) ?? [];
    if (open) {
      open.pushes += 1;
      open.body = input.body;
      this.#updatedHeads.delete(`${input.targetRepo}#${open.number}`);
      this.#checks.set(`${input.targetRepo}#${open.number}`, ci);
      this.#setHead(input.targetRepo, open.number, this.#tipOf(input.targetRepo, input.branch));
      return { number: open.number, url: open.url };
    }
    const number = String(this.pullRequests.length + 1);
    const url = `memory://${input.targetRepo}/pull/${number}`;
    this.pullRequests.push({ ...input, number, url, state: "open", pushes: 1 });
    this.#checks.set(`${input.targetRepo}#${number}`, ci);
    this.#setHead(input.targetRepo, number, this.#tipOf(input.targetRepo, input.branch));
    return { number, url };
  }
  async mergePullRequest(targetRepo: string, number: string): Promise<void> {
    const pr = this.#require(targetRepo, number);
    if (pr.delivered) throw new Error(`The factory never merges into ${targetRepo}: the owner merges Delivered branches themselves (${number}).`);
    if (pr.state === "merged") return;
    if (pr.state === "closed") throw new Error(`Pull request #${number} is closed`);
    const refusal = this.#unmergeable.get(number);
    if (refusal !== undefined) throw new Error(refusal);
    if (this.#behind.has(`${targetRepo}#${number}`)) throw new PullRequestBehindError(`Pull request #${number} is not mergeable: the head branch is not up to date with the base branch`);
    pr.state = "merged";
    this.#repo?.landOnDefault(targetRepo, pr.branch);
    this.#merged(targetRepo, number);
  }
  async isMerged(targetRepo: string, number: string): Promise<boolean> {
    return this.#require(targetRepo, number).state === "merged";
  }
  async closePullRequest(targetRepo: string, number: string, comment: string): Promise<void> {
    const pr = this.#require(targetRepo, number);
    if (pr.delivered) {
      // Closing a Delivered branch deletes it from the owner's folder; one already gone stays gone.
      if (pr.state !== "open") return;
      this.#refuseCheckedOut(targetRepo, pr.delivered.branch, "delete");
    }
    if (pr.state !== "open") throw new Error(`Pull request #${number} is ${pr.state}`);
    pr.state = "closed";
    pr.closingComment = comment;
    this.forgotten.push(number);
  }
  /** Every pull request the factory stopped watching, by number, in order: forgotten once merged or Done, or closed. */
  readonly forgotten: string[] = [];
  async forgetPullRequest(_targetRepo: string, number: string): Promise<void> {
    this.forgotten.push(number);
  }
  /** Its repos' files, CI and pull requests as plain JSON, so a fake world can outlive a restart of the UI server. */
  snapshot(): unknown {
    return {
      files: [...this.#files].map(([repo, paths]) => [repo, [...paths]]),
      contents: [...this.#contents].map(([repo, files]) => [repo, [...files]]),
      unmergeable: [...this.#unmergeable],
      behind: [...this.#behind],
      updateRefusals: [...this.#updateRefusals],
      updatedHeads: [...this.#updatedHeads],
      branchUpdates: this.branchUpdates,
      checks: [...this.#checks],
      ci: [...this.#ci],
      pullRequests: this.pullRequests,
      missing: [...this.#missing],
      noCreating: [...this.#noCreating],
      createdRepos: this.createdRepos,
    };
  }
  restore(saved: unknown): void {
    const state = saved as {
      files: [string, string[]][];
      contents: [string, [string, string][]][];
      unmergeable: [string, string][];
      behind?: string[];
      updateRefusals?: [string, string][];
      updatedHeads?: [string, string][];
      branchUpdates?: string[];
      checks: [string, Check[]][];
      ci: [string, Check[]][];
      pullRequests: FakePullRequest[];
      missing?: string[];
      noCreating?: string[];
      createdRepos?: NewRepo[];
    };
    this.#files.clear();
    for (const [repo, paths] of state.files) this.#files.set(repo, new Set(paths));
    this.#contents.clear();
    for (const [repo, files] of state.contents) this.#contents.set(repo, new Map(files));
    this.#unmergeable.clear();
    for (const [number, reason] of state.unmergeable) this.#unmergeable.set(number, reason);
    this.#behind.clear();
    for (const key of state.behind ?? []) this.#behind.add(key);
    this.#updateRefusals.clear();
    for (const [key, reason] of state.updateRefusals ?? []) this.#updateRefusals.set(key, reason);
    this.#updatedHeads.clear();
    for (const [key, head] of state.updatedHeads ?? []) this.#updatedHeads.set(key, head);
    this.branchUpdates.splice(0, this.branchUpdates.length, ...(state.branchUpdates ?? []));
    this.#checks.clear();
    for (const [key, checks] of state.checks) this.#checks.set(key, checks);
    this.#ci.clear();
    for (const [repo, checks] of state.ci) this.#ci.set(repo, checks);
    this.pullRequests.splice(0, this.pullRequests.length, ...state.pullRequests);
    this.#missing.clear();
    for (const repo of state.missing ?? []) this.#missing.add(repo);
    this.#noCreating.clear();
    for (const owner of state.noCreating ?? []) this.#noCreating.add(owner);
    this.createdRepos.splice(0, this.createdRepos.length, ...(state.createdRepos ?? []));
  }
  #require(targetRepo: string, number: string): FakePullRequest {
    const pr = this.pullRequests.find((candidate) => candidate.targetRepo === targetRepo && candidate.number === number);
    if (!pr) throw new Error(`No pull request #${number} on ${targetRepo}`);
    return pr;
  }
}

/** Target Repos' glossaries and ADRs in memory. Records every read, so a test can see what was fetched. */
export class InMemoryRepoDocs implements RepoDocs {
  readonly #docs = new Map<string, readonly RepoDoc[]>();
  readonly #failures = new Map<string, Error>();
  /** Every Target Repo read, in order. */
  readonly reads: string[] = [];
  /** Gives the Target Repo these docs, replacing any it had. */
  set(targetRepo: string, docs: readonly { readonly path: string; readonly content: string }[]): void {
    this.#docs.set(
      targetRepo,
      docs.map((doc) => ({ ...doc, url: `memory://${targetRepo}/${doc.path}` })),
    );
  }
  /** Makes reading the Target Repo fail, as an unreachable repo would. */
  fail(targetRepo: string, error: Error): void {
    this.#failures.set(targetRepo, error);
  }
  async read(targetRepo: string): Promise<readonly RepoDoc[]> {
    this.reads.push(targetRepo);
    const failure = this.#failures.get(targetRepo);
    if (failure) throw failure;
    return this.#docs.get(targetRepo) ?? [];
  }
}

/**
 * The owner's repo folders in memory, under one root, with the real
 * resolver's rules: `~` and `..` expand, trailing slashes don't matter, and
 * a path outside the root, or a folder that wasn't added, is refused.
 * Symlinks don't exist here.
 */
export class InMemoryLocalRepos implements LocalRepos {
  readonly #root: string | undefined;
  readonly #home: string;
  /** Each folder's absolute path → the Target Repo it resolves to (`owner/name` or `local/…`). */
  readonly #folders = new Map<string, string>();

  constructor(options: { readonly root?: string | undefined; readonly home?: string } = {}) {
    this.#root = options.root === undefined ? undefined : normalPath(options.root);
    this.#home = options.home ?? "/Users/owner";
  }

  /** Makes the folder at `path` a git repo that resolves to `targetRepo`. */
  add(path: string, targetRepo: string): void {
    this.#folders.set(normalPath(path), targetRepo);
  }

  async resolve(path: string): Promise<LocalRepoResolution> {
    const typed = path.trim();
    if (this.#root === undefined) {
      return {
        ok: false,
        error: `${typed} is a local path, and FACTORY_LOCAL_REPOS_ROOT isn't set. Set it in the env file to the folder your repos are in.`,
      };
    }
    const expanded = typed === "~" ? this.#home : typed.startsWith("~/") ? `${this.#home}/${typed.slice(2)}` : typed;
    if (!expanded.startsWith("/")) return { ok: false, error: `${typed} isn't a path: give one that starts with / or ~.` };
    const folder = normalPath(expanded);
    if (!folder.startsWith(`${this.#root}/`)) {
      if (expanded.split("/").includes("..")) {
        return { ok: false, error: `${typed} escapes FACTORY_LOCAL_REPOS_ROOT (${this.#root}) through \`..\`.` };
      }
      return { ok: false, error: `${typed} is outside FACTORY_LOCAL_REPOS_ROOT (${this.#root}).` };
    }
    const targetRepo = this.#folders.get(folder);
    if (targetRepo === undefined) return { ok: false, error: `${typed} isn't a git repo: give the top folder of one.` };
    return { ok: true, kind: isLocalRepo(targetRepo) ? "local" : "github", targetRepo, folder };
  }

  async resolveName(targetRepo: string): Promise<LocalRepoResolution> {
    const path = targetRepo.trim().replace(/^local\//, "");
    if (path === targetRepo.trim() || path === "") return { ok: false, error: `${targetRepo} isn't a Local repo's name: it starts with local/.` };
    if (this.#root === undefined) {
      return { ok: false, error: `${targetRepo} is a Local repo, and FACTORY_LOCAL_REPOS_ROOT isn't set. Set it in the env file to the folder your repos are in.` };
    }
    return this.resolve(`${this.#root}/${path}`);
  }

  /** Every Local repo whose clone was refreshed, in order. */
  readonly refreshes: string[] = [];
  readonly #refreshFailures = new Map<string, Error>();
  /** Makes refreshing the Local repo's clone fail, as a folder that is gone would. */
  failRefresh(targetRepo: string, error: Error): void {
    this.#refreshFailures.set(targetRepo, error);
  }
  async refresh(targetRepo: string): Promise<void> {
    const failure = this.#refreshFailures.get(targetRepo);
    if (failure) throw failure;
    this.refreshes.push(targetRepo);
  }
}

/** An absolute path with `.`, `..` and repeated or trailing slashes resolved. */
function normalPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** "Lost": the Run was working when the runner's process restarted, so it is gone. */
export type FakeRunState = "Running" | "WaitingOnOwner" | "Finished" | "Failed" | "Stopped" | "Lost";
/**
 * The host secret store in memory. It starts empty; tests put values in with
 * `set`. It records which secrets were read (never their values), so a test
 * can tell when a production credential was taken out of it.
 */
export class InMemorySecretStore implements SecretStore {
  readonly #values = new Map<string, string>();
  readonly reads: SecretRef[] = [];

  set(ref: SecretRef, value: string): void {
    this.#values.set(secretKey(ref), value);
  }
  async read(ref: SecretRef): Promise<string | undefined> {
    this.reads.push({ targetRepo: ref.targetRepo, name: ref.name, tier: ref.tier });
    return this.#values.get(secretKey(ref));
  }
}

/**
 * Connection secrets in memory: the end-to-end server's store, and the tests'.
 * It checks names and values as the Keychain adapter does.
 */
export class InMemoryConnectionSecrets implements ConnectionSecrets {
  readonly #values = new Map<ConnectionSecretName, string>();

  constructor(initial: Partial<Record<ConnectionSecretName, string>> = {}) {
    for (const [name, value] of Object.entries(initial)) {
      assertConnectionSecretName(name);
      assertConnectionSecretValue(value);
      this.#values.set(name, value);
    }
  }

  async read(name: ConnectionSecretName): Promise<string | undefined> {
    assertConnectionSecretName(name);
    return this.#values.get(name);
  }
  async write(name: ConnectionSecretName, value: string): Promise<void> {
    assertConnectionSecretName(name);
    assertConnectionSecretValue(value);
    this.#values.set(name, value);
  }
  async delete(name: ConnectionSecretName): Promise<void> {
    assertConnectionSecretName(name);
    this.#values.delete(name);
  }
}

function secretKey({ targetRepo, name, tier }: SecretRef): string {
  return JSON.stringify([targetRepo, tier, name]);
}

/**
 * Verifier Runs' evidence folders in memory. A test (or the canned Verifier)
 * saves files into a Run's folder with `save`, as a real agent would in its sandbox.
 */
export class InMemoryEvidenceStore implements EvidenceStore {
  readonly #runs = new Map<string, Map<string, Uint8Array>>();

  /** The agent of `runId` saves a file at `path` in its evidence folder. */
  save(runId: string, path: string, content: string | Uint8Array): void {
    if (!isEvidenceRunId(runId) || evidencePathSegments(path) === undefined) throw new Error(`Not an evidence path: ${runId} ${path}`);
    const files = this.#runs.get(runId) ?? new Map<string, Uint8Array>();
    this.#runs.set(runId, files.set(path, typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content)));
  }
  async list(runId: string): Promise<readonly EvidenceFile[]> {
    const files = this.#runs.get(runId);
    if (!files) return [];
    return [...files.entries()]
      .map(([path, content]) => ({ path, contentType: evidenceContentType(path), size: content.length }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  async read(runId: string, path: string): Promise<EvidenceContent | undefined> {
    if (evidencePathSegments(path) === undefined) return undefined;
    const content = this.#runs.get(runId)?.get(path);
    return content === undefined ? undefined : { contentType: evidenceContentType(path), content: new Uint8Array(content) };
  }
  async remove(runId: string): Promise<void> {
    if (isEvidenceRunId(runId)) this.#runs.delete(runId);
  }
}


/**
 * Records every Run it is asked to start, resume or stop; a test then scripts
 * what each Run does with `ask`, `finish` or `fail`. Each of those resolves
 * once the Foreman has handled the event. Like a real runner, it refuses what
 * a Run in its state can't do: only a working Run speaks, and only a waiting
 * Run can be resumed.
 */
export class ScriptedAgentRunner implements AgentRunner {
  readonly runs: { readonly runId: string; readonly request: RunRequest }[] = [];
  /** Every reply a Run was resumed with, in order. */
  readonly replies: { readonly runId: string; readonly reply: string }[] = [];
  /** Every set of secrets a resumed turn was given, in order. */
  readonly turnSecrets: { readonly runId: string; readonly secrets: Readonly<Record<string, string>> }[] = [];
  readonly #runs = new Map<string, { state: FakeRunState; onEvent: (event: RunEvent) => Promise<void> }>();
  readonly #prefix: string;

  /** Runs are named `<runIdPrefix>-1`, `-2`, …; a runner after a restart needs a prefix of its own. */
  constructor(options: { readonly runIdPrefix?: string } = {}) {
    this.#prefix = options.runIdPrefix ?? "run";
  }

  async startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle> {
    const runId = `${this.#prefix}-${this.runs.length + 1}`;
    this.runs.push({ runId, request });
    this.#runs.set(runId, { state: "Running", onEvent });
    return { runId };
  }
  async resumeRun(runId: string, reply: string, turn: ResumedTurn = {}): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "WaitingOnOwner") throw new Error(`Run ${runId} is ${run.state}, not waiting on the owner`);
    run.state = "Running";
    this.replies.push({ runId, reply });
    if (turn.secrets !== undefined) this.turnSecrets.push({ runId, secrets: { ...turn.secrets } });
  }
  /** Every finished Run the Foreman continued, in order, with the prompt it continued with. */
  readonly continued: { readonly runId: string; readonly prompt: string }[] = [];
  async continueRun(runId: string, prompt: string): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "Finished") throw new Error(`Run ${runId} is ${run.state}, not finished`);
    run.state = "Running";
    this.continued.push({ runId, prompt });
  }
  async stopRun(runId: string): Promise<void> {
    const run = this.#require(runId);
    if (run.state === "Running" || run.state === "WaitingOnOwner") run.state = "Stopped";
  }
  /** Every steer, in order: the Run's turn ended and its session went on with the guidance. */
  readonly steers: { readonly runId: string; readonly guidance: string }[] = [];
  async steerRun(runId: string, guidance: string): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "Running") throw new Error(`Run ${runId} is ${run.state}, not working`);
    this.steers.push({ runId, guidance });
  }
  /** Runs held for the owner by the Supervisor, in order. */
  readonly held: string[] = [];
  async holdRun(runId: string): Promise<void> {
    const run = this.#require(runId);
    if (run.state !== "Running") throw new Error(`Run ${runId} is ${run.state}, not working`);
    run.state = "WaitingOnOwner";
    this.held.push(runId);
  }
  readonly #work = new Map<string, WorkInProgress>();
  /** What the Run has done so far, as `workInProgress` reports it. */
  setWork(runId: string, work: WorkInProgress): void {
    this.#work.set(runId, work);
  }
  async workInProgress(runId: string): Promise<WorkInProgress> {
    this.#require(runId);
    return this.#work.get(runId) ?? {};
  }
  /** Every Run the Foreman re-attached after a restart, in order, with the secrets its later turns get again. */
  readonly reattached: { readonly runId: string; readonly secrets?: Readonly<Record<string, string>> }[] = [];
  /**
   * A working Run carries on, reporting to the new `onEvent`; a waiting one
   * keeps its saved session. A Run the runner lost (see `restart`), never
   * had, or that already ended is lost.
   */
  async reattach(runId: string, onEvent: (event: RunEvent) => Promise<void>, turn: ResumedTurn = {}): Promise<ReattachedRun> {
    const run = this.#runs.get(runId);
    if (run?.state !== "Running" && run?.state !== "WaitingOnOwner") return "lost";
    run.onEvent = onEvent;
    this.reattached.push({ runId, ...(turn.secrets !== undefined && { secrets: { ...turn.secrets } }) });
    return run.state === "Running" ? "working" : "waiting";
  }
  /**
   * The runner's process restarted with the factory's: every working Run's
   * agent died with it and is Lost, while a Run waiting on the owner keeps its
   * saved session, as the real runner keeps it on disk.
   */
  restart(): void {
    for (const run of this.#runs.values()) if (run.state === "Running") run.state = "Lost";
  }
  /** What stopping the leftover sandboxes does, as a test sets it: by default, nothing to stop. */
  leftoverSandboxes: () => Promise<void> = async () => {};
  /** How many times the Foreman stopped the leftover sandboxes. */
  leftoverStops = 0;
  async stopLeftoverSandboxes(): Promise<void> {
    this.leftoverStops += 1;
    await this.leftoverSandboxes();
  }
  /** Every test run asked for, in order; each stays running until a test ends it with `finishTests`. */
  readonly testRuns: { readonly request: TestRunRequest; ended: boolean; readonly onResult: (result: TestRunResult) => Promise<void> }[] = [];
  async runTests(request: TestRunRequest, onResult: (result: TestRunResult) => Promise<void>): Promise<void> {
    this.testRuns.push({ request, ended: false, onResult });
  }
  /** The test run (the latest, by default) ends with `result`; resolves once the Foreman has handled it. */
  finishTests(result: TestRunResult, index = this.testRuns.length - 1): Promise<void> {
    const run = this.testRuns[index];
    if (run === undefined) throw new Error(`No test run ${index}`);
    if (run.ended) throw new Error(`Test run ${index} already ended`);
    run.ended = true;
    return run.onResult(result);
  }
  /** What the Run is doing now. */
  state(runId: string): FakeRunState {
    return this.#require(runId).state;
  }
  ask(runId: string, questions: RunEventOf<"RunAsked">["questions"], preamble?: string): Promise<void> {
    return this.#emit({ type: "RunAsked", runId, questions, ...(preamble !== undefined && { preamble }) }, "WaitingOnOwner");
  }
  /** The working devops Run asks for real credentials and waits for the owner. */
  requestCredentials(runId: string, secrets: readonly string[], reason: string): Promise<void> {
    return this.#emit({ type: "RunRequestedCredentials", runId, secrets, reason }, "WaitingOnOwner");
  }
  /**
   * The Run finishes. A Run whose request has Diff check rules reports
   * `work.diffCheck`, or a clean check of the files it says it changed (none).
   */
  finish(runId: string, summary?: string, work: ScriptedWork = {}): Promise<void> {
    const rules = this.runs.find((run) => run.runId === runId)?.request.diffCheck;
    const diffCheck = work.diffCheck ?? (rules === undefined ? undefined : { files: 0, findings: [] });
    return this.#emit(
      {
        type: "RunFinished",
        runId,
        ...(summary !== undefined && { summary }),
        ...(work.branch !== undefined && { branch: work.branch }),
        ...(work.commits !== undefined && { commits: work.commits }),
        ...(diffCheck !== undefined && { diffCheck }),
      },
      "Finished",
    );
  }
  /** Every working read-only Reviewer Run (of the one Ticket, if given) finishes, passing the work. */
  async passReviews(ticketId?: string): Promise<void> {
    const reviewers = this.runs.filter(
      ({ runId, request }) =>
        request.readOnly === true &&
        (ticketId === undefined || request.ticketId === ticketId) &&
        this.#runs.get(runId)?.state === "Running",
    );
    for (const { runId } of reviewers) await this.finish(runId, `No findings.\n\n${PASS_VERDICT}`);
  }
  /** The Implementer Run finishes, and then every Reviewer of its Ticket passes the work. */
  async finishReviewed(runId: string, summary?: string, work: ScriptedWork = {}): Promise<void> {
    const ticketId = this.runs.find((run) => run.runId === runId)?.request.ticketId;
    await this.finish(runId, summary, work);
    await this.passReviews(ticketId);
  }
  fail(runId: string, reason: string, planLimit?: PlanLimit): Promise<void> {
    return this.#emit({ type: "RunFailed", runId, reason, ...(planLimit && { planLimit }) }, "Failed");
  }
  /** Claude's account refuses the Run's work (credit ran out, or the credential was refused): it fails with `account`. */
  refuse(runId: string, account: ClaudeAccountRefusal): Promise<void> {
    return this.#emit({ type: "RunFailed", runId, reason: account.message, account }, "Failed");
  }
  /** The runner fails the Run for a reason a retry can't fix (`retry: false`). */
  failWithoutRetry(runId: string, reason: string): Promise<void> {
    return this.#emit({ type: "RunFailed", runId, reason, retry: false }, "Failed");
  }
  /** The Run fails before its agent started, while its worktree or sandbox was set up (`sandbox: true`). */
  failSandbox(runId: string, reason: string): Promise<void> {
    return this.#emit({ type: "RunFailed", runId, reason, sandbox: true }, "Failed");
  }
  /** The Run doesn't start because the locked sandbox network's gateway is down (`gatewayDown: true`). */
  failGatewayDown(runId: string, reason: string): Promise<void> {
    return this.#emit({ type: "RunFailed", runId, reason, gatewayDown: true }, "Failed");
  }
  /** The working Run reports its Cost so far; it keeps working. */
  reportCost(runId: string, cost: Cost): Promise<void> {
    return this.#emit({ type: "RunCostUpdated", runId, cost }, "Running");
  }
  /** The working Run proposes a Brain change; it keeps working. */
  propose(runId: string, proposal: BrainProposal): Promise<void> {
    return this.#emit({ type: "RunProposedBrainChange", runId, proposal }, "Running");
  }
  /** The working Run reports something it did; it keeps working. */
  progress(runId: string, activity: RunActivity): Promise<void> {
    return this.#emit({ type: "RunProgressed", runId, activity }, "Running");
  }
  #emit(event: RunEvent, next: FakeRunState): Promise<void> {
    const run = this.#require(event.runId);
    if (run.state !== "Running") throw new Error(`Run ${event.runId} is ${run.state} and can't report ${event.type}`);
    run.state = next;
    return run.onEvent(event);
  }
  #require(runId: string) {
    const run = this.#runs.get(runId);
    if (!run) throw new Error(`No Run ${runId}`);
    return run;
  }
}

type RunEventOf<T extends RunEvent["type"]> = Extract<RunEvent, { type: T }>;

/** What a scripted Run finishes with besides its summary. */
export interface ScriptedWork {
  readonly branch?: string;
  readonly commits?: readonly string[];
  readonly diffCheck?: DiffCheckResult;
}

/** One scripted grilling round: what the PM says first, then its questions. */
export interface CannedRound {
  readonly preamble: string;
  readonly questions: RunEventOf<"RunAsked">["questions"];
}

export const CANNED_GRILLING: readonly CannedRound[] = [
  {
    preamble: "Before I write the spec, a few questions.",
    questions: [
      { question: "Who is this for?", recommendedAnswer: "Every signed-in user." },
      { question: "Should it ship behind a feature flag?", recommendedAnswer: "No, ship it to everyone." },
    ],
  },
  {
    preamble: "Thanks. One more round.",
    questions: [{ question: "How will we know it works?", recommendedAnswer: "An end-to-end test of the main path." }],
  },
];

/** The Holdout Scenarios the canned PM writes at the end of grilling. */
export const CANNED_HOLDOUT_SCENARIOS = [
  "A signed-in user who makes the change sees it straight away, without reloading the page.",
  "A signed-in user who makes the change still sees it after signing out and back in.",
  "Someone who isn't signed in sees the page exactly as it was before the Order.",
] as const;

/** How the canned PM ends grilling: its last words, then its Holdout Scenarios, which the Foreman keeps hidden. */
export const CANNED_GRILLING_END = [
  "That's everything I need to write the spec.",
  "",
  "<holdout-scenarios>",
  JSON.stringify(CANNED_HOLDOUT_SCENARIOS),
  "</holdout-scenarios>",
].join("\n");

/** The lessons the canned Retro Run proposes: one about the Target Repo, one about the factory. */
export const CANNED_RETRO_LESSONS: readonly BrainProposal[] = [
  {
    kind: "lesson",
    scope: "repo",
    title: "Point agents at the agent map",
    text: "Implementers searched for the test command; docs/agents/agent-map.md has it.",
  },
  { kind: "lesson", title: "Ask where settings are saved while grilling", text: "An Implementer had to ask it as a Question.", audience: ["pm"] },
];

/** What the canned Retro Run ends with. */
export const CANNED_RETRO = [
  "## Retro",
  "",
  "1. **Navigation**: Implementers searched for the test command. A pointer to the agent map would save them the search.",
  "2. **Information access**: where settings are saved was only settled by a Question mid-build.",
].join("\n");

/** The rule the canned Retro proposes for a lesson it is asked to enforce. */
export const CANNED_DIFF_CHECK_RULE = "pattern no-console-log: /console\\.log\\(/ in src/**";

/** The lessons a Retro prompt lists under `## <heading>`, as `- \`id\`: title (recurred …)` lines. */
function lessonsListedUnder(prompt: string, heading: string): { id: string; title: string }[] {
  const start = prompt.indexOf(`\n## ${heading}\n`);
  if (start === -1) return [];
  const end = prompt.indexOf("\n## ", start + 1);
  const section = prompt.slice(start, end === -1 ? undefined : end);
  return [...section.matchAll(/^- `([^`]+)`: (.+) \(recurred \d+ times?\)$/gm)].map((match) => ({ id: match[1]!, title: match[2]! }));
}

/**
 * What the canned Retro adds for the Brain's lessons that name its Order's
 * repo (only a test plants such lessons, so other Orders' Retros are as
 * before): a Diff check rule for each lesson its prompt asks it to enforce,
 * and a repeat of each other one.
 */
export function cannedLessonFollowUps(prompt: string, targetRepo: string): { repeats: BrainProposal[]; rules: string[] } {
  const name = targetRepo.split("/").at(-1)!;
  const mine = (lessons: { id: string; title: string }[]) => lessons.filter((lesson) => name !== "" && lesson.title.includes(name));
  const toEnforce = mine(lessonsListedUnder(prompt, "Lessons to enforce"));
  const repeats = mine(lessonsListedUnder(prompt, "Lessons the Brain already has"))
    .filter((lesson) => !toEnforce.some((enforced) => enforced.id === lesson.id))
    .map((lesson): BrainProposal => ({ kind: "lesson", title: lesson.title, repeats: lesson.id, text: "The canned Retro saw this mistake again." }));
  return { repeats, rules: toEnforce.map((lesson) => `<diff-check-rule lesson="${lesson.id}">${CANNED_DIFF_CHECK_RULE}</diff-check-rule>`) };
}

/** The scenario ids a Verifier prompt lists: "H1: …", or "S1: …" from the Holdout Suite. */
function scenarioIdsIn(prompt: string): string[] {
  return [...prompt.matchAll(/^([HS]\d+): /gm)].map((match) => match[1]!);
}

/** The canned Verifier's verdict: the app booted, and every scenario named in its prompt passes. */
export function cannedVerdict(prompt: string): string {
  const verdicts = [
    { scenario: "boot", passed: true, evidence: "Canned boot: started the app from the Run Recipe and its health check passed." },
    ...scenarioIdsIn(prompt).map((scenario) => ({
      scenario,
      passed: true,
      evidence: `Canned check: exercised ${scenario} against the Integration Branch and it behaved as described (see ${scenario}/screenshot.png).`,
    })),
  ];
  return ["Every scenario passes.", "", "```json", JSON.stringify(verdicts, null, 2), "```"].join("\n");
}

/** A 1×1 PNG, the canned Verifier's screenshot of every scenario. */
const CANNED_SCREENSHOT = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (char) => char.charCodeAt(0),
);

/** The evidence files the canned Verifier keeps: the boot log, and a script and a screenshot per scenario. */
function saveCannedEvidence(store: InMemoryEvidenceStore, runId: string, prompt: string): void {
  store.save(runId, "boot/app.log", "> npm start\nlistening on http://127.0.0.1:3000\nhealth check passed\n");
  for (const scenario of scenarioIdsIn(prompt)) {
    store.save(
      runId,
      `${scenario}/check.cjs`,
      `const { chromium } = require("playwright");\n// Canned check of ${scenario}.\n`,
    );
    store.save(runId, `${scenario}/screenshot.png`, CANNED_SCREENSHOT);
  }
}

/** The spec the canned PM writes when a Run is started with to-spec. */
export const CANNED_SPEC = [
  "# Canned spec",
  "",
  "## What to build",
  "What the owner asked for, as agreed during grilling.",
  "",
  "## Acceptance criteria",
  "- [ ] An end-to-end test covers the main path",
].join("\n");

/** The canned spec for an Order on `repos`: for several, with the merge order its spec Gate shows (the first repo first). */
export function cannedSpec(repos: readonly string[]): string {
  if (repos.length < 2) return CANNED_SPEC;
  return [
    CANNED_SPEC,
    "",
    "## Merge order",
    ...repos.map((repo, index) =>
      index === 0
        ? `${index + 1}. ${repo}: its change is backward compatible, so it is safe on its own.`
        : `${index + 1}. ${repo}: uses ${repos[0]}'s change, which is on main by then.`,
    ),
  ].join("\n");
}

/** The Tickets the canned PM cuts from any spec: a small diamond, so the Ticket graph has depth and fan-out; one of its edges comes from touches. */
export const CANNED_TICKETS = [
  {
    key: "T1",
    title: "Walking skeleton",
    body: cannedTicketBody("The thinnest end-to-end path.", "A request reaches every layer and back"),
    roles: ["backend"],
    risk: "low",
    areas: ["api"],
    touches: ["src/server/**"],
    blockedBy: [],
  },
  {
    key: "T2",
    title: "Main screen",
    body: cannedTicketBody("The screen the owner asked for.", "The screen shows the owner's data"),
    roles: ["frontend"],
    risk: "low",
    areas: ["ui"],
    touches: ["src/screens/main/**"],
    blockedBy: ["T1"],
  },
  {
    key: "T3",
    title: "Saved settings",
    body: cannedTicketBody("Remember the owner's choice.", "The choice survives a reload"),
    roles: ["backend", "data"],
    risk: "low",
    areas: ["data"],
    touches: ["src/settings/**", "CLAUDE.md"],
    blockedBy: ["T1"],
  },
  {
    key: "T4",
    title: "End-to-end test",
    body: cannedTicketBody("Cover the main path.", "An end-to-end test covers the main path"),
    roles: ["frontend"],
    risk: "low",
    areas: ["ui"],
    // It waits for "Saved settings" because both touch CLAUDE.md, an edge the Foreman adds.
    touches: ["e2e/**", "CLAUDE.md"],
    blockedBy: ["T2"],
  },
] as const;

/** A canned Ticket's body: what to build, and its one acceptance criterion. */
function cannedTicketBody(what: string, criterion: string): string {
  return `${what}\n\n## Acceptance criteria\n\n- [ ] ${criterion}`;
}

/** What the canned Implementer of a Ticket ends with: a summary, and an evidence map proving its one criterion with its commit. */
function cannedTicketSummary(ticketId: string, work: { readonly commits?: readonly string[] }): string {
  const sha = work.commits?.[0];
  const summary = `Canned work on Ticket #${ticketId}.`;
  if (sha === undefined) return summary;
  return [summary, "", "```evidence-map", `1. tickets/${ticketId}.md @ ${sha} — the canned change`, "```"].join("\n");
}

/** The Question the canned Implementer of each canned Ticket asks before it works, by Ticket title. */
export const CANNED_TICKET_QUESTIONS: Readonly<Record<string, CannedRound>> = {
  "Saved settings": {
    preamble: "Before I save anything:",
    questions: [{ question: "Where should the choice be saved?", recommendedAnswer: "In the browser's local storage." }],
  },
};

/** What the canned PM's Ticketing Run ends with. */
export const CANNED_TICKETS_MESSAGE = ["Here are the Tickets.", "", "```json", JSON.stringify(CANNED_TICKETS, null, 2), "```"].join("\n");

/**
 * The canned Tickets for an Order on `repos`: as they are for one repo; for
 * several, the first Ticket (the walking skeleton) in the first repo and the
 * rest in the second, so they wait on a blocker in another repo.
 */
export function cannedTicketsMessage(repos: readonly string[]): string {
  if (repos.length < 2) return CANNED_TICKETS_MESSAGE;
  const tickets = CANNED_TICKETS.map((ticket, index) => ({ ...ticket, repo: repos[index === 0 ? 0 : 1] }));
  return ["Here are the Tickets.", "", "```json", JSON.stringify(tickets, null, 2), "```"].join("\n");
}

/** The Run Recipe every onboarded repo in InMemoryRepoHost has, unless a test writes another. */
export const CANNED_RUN_RECIPE = [
  "# Run Recipe",
  "",
  "## Boot",
  "",
  "```sh",
  "npm ci && PORT=3000 npm start",
  "```",
  "",
  "The app listens on port 3000.",
  "",
  "## Seed",
  "",
  "None.",
  "",
  "## Health check",
  "",
  "`curl -fsS http://127.0.0.1:3000/` succeeds within 60 seconds.",
  "",
  "## Required secrets",
  "",
  "None.",
  "",
  "## Test",
  "",
  "```sh",
  "npm ci && npm test",
  "```",
  "",
].join("\n");

/** The Diff check section of a fake Target Repo named `diff-check-settings…`, so the Settings page has something to show. */
export const CANNED_DIFF_CHECK_SECTION = [
  "## Diff check",
  "",
  "- new file lines: 400",
  "- change lines: 1200",
  "- ignored: vendor/**",
  "- pattern no-console: /console\\.log\\(/ in src/**",
  "",
].join("\n");

/**
 * The Run Recipe of an onboarded fake Target Repo: CANNED_RUN_RECIPE, with
 * CANNED_DIFF_CHECK_SECTION for a repo named `diff-check-settings…` and a
 * malformed Diff check section for one named `diff-check-malformed…`.
 */
export function cannedRunRecipe(targetRepo: string): string {
  if (/\/diff-check-settings/.test(targetRepo)) return `${CANNED_RUN_RECIPE}\n${CANNED_DIFF_CHECK_SECTION}`;
  if (/\/diff-check-malformed/.test(targetRepo)) return `${CANNED_RUN_RECIPE}\n## Diff check\n\n- mode: strict\n`;
  return CANNED_RUN_RECIPE;
}

/** What canned tests print when they pass. */
export const CANNED_TEST_OUTPUT = "Test Files  4 passed (4)\n     Tests  12 passed (12)";

/**
 * Words in an Order's request that make its first canned grilling Run fail,
 * after one bit of activity, so a Run failed item can be seen end to end. Its
 * Retry grills as any Order does.
 */
export const CANNED_FAILING_PM = "(the canned PM fails once)";

/**
 * A request naming `propose-repo:owner/name` has the canned PM propose adding
 * that repo in its first grilling round, so accepting and declining a
 * proposed Target Repo can be seen end to end.
 */
export const CANNED_PROPOSE_REPO = /\bpropose-repo:(\S+)/;

/** Why that canned grilling Run fails. */
export const CANNED_PM_FAILURE = "claude-code exited with code 1: the canned PM failed on purpose";

/** What the canned Onboarding Run says it did. */
export const CANNED_ONBOARDING_SUMMARY =
  "Configured Matt Pocock's skills (GitHub Issues, default triage labels, single-context docs), added .sandcastle/Dockerfile, an agent map and a draft Run Recipe.";

/** What each canned PM turn adds to its Run's Cost, what each canned Implementer Run spends, and each canned Reviewer. */
export const CANNED_PM_TURN_USD = 0.02;
export const CANNED_TICKET_RUN_USD = 0.25;
export const CANNED_REVIEW_RUN_USD = 0.05;
/** What a canned Verifier Run spends as it starts. */
export const CANNED_VERIFIER_RUN_USD = 0.1;

/** A canned Cost: `usd` dollars, with tokens in a plausible proportion. */
export function cannedCost(usd: number): Cost {
  const tokens = Math.round(usd * 100_000);
  return {
    inputTokens: tokens,
    outputTokens: Math.round(tokens / 5),
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: tokens * 4,
    estimatedUsd: usd,
  };
}

export interface CannedAgentRunnerOptions {
  readonly rounds?: readonly CannedRound[];
  /** How long each Ticket Run works before it finishes. Defaults to 1 second, so the UI shows it Running. */
  readonly ticketRunMs?: number;
  /** How long each Reviewer Run takes to pass its Ticket's work. Defaults to half a second. */
  readonly reviewRunMs?: number;
  /** How long a Verifier Run works before it gives its verdict. Defaults to `ticketRunMs`. */
  readonly verifierRunMs?: number;
  /** How long a Retro Run works before it ends with its retro. Defaults to `ticketRunMs`. */
  readonly retroRunMs?: number;
  /** Where each Ticket Run commits its canned work, on its own branch. Without one, Ticket Runs commit nothing. */
  readonly repo?: InMemoryRepo;
  /** The Question a Ticket Run asks first, by Ticket title. Defaults to CANNED_TICKET_QUESTIONS. */
  readonly ticketQuestions?: Readonly<Record<string, CannedRound>>;
  /** Where a Verifier Run keeps its canned evidence files. Without one, it keeps none. */
  readonly evidenceStore?: InMemoryEvidenceStore;
  /** Names Runs `<runIdPrefix>-1`, … (default "run"), so Runs started after a restart don't take an earlier Run's name. */
  readonly runIdPrefix?: string;
  /**
   * Claude's account refuses the first Runs started, one per entry, in
   * order: each fails at once with CANNED_REFUSALS' words for that kind. The
   * Runs after them work as usual. None by default.
   */
  readonly refusals?: readonly ClaudeAccountRefusalKind[];
}

/** What a canned agent reports when Claude's account refuses it, by kind, as Claude Code words it. */
export const CANNED_REFUSALS: Readonly<Record<ClaudeAccountRefusalKind, string>> = {
  credit: "claude-code exited with code 1: Credit balance is too low",
  credential: 'claude-code exited with code 1: API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}',
};

/**
 * A fake PM and fake Implementers, for running the UI without a real agent:
 * each grilling PM Run asks the canned rounds one by one, moving on whenever it
 * is resumed with a reply, then finishes; a PM Run started with to-spec
 * finishes with the canned spec, and one started with to-tickets with the
 * canned Tickets (for a multi-repo Order, with a merge order and spread over its repos). Grilling ends with canned Holdout Scenarios. Every
 * Implementer Run reports one activity at once. A Ticket Run whose Ticket has
 * a canned Question then asks it; an Onboarding Run finishes with one commit
 * on its own branch; every Implementer Run commits one change on its own
 * branch, cut from its base branch, and finishes `ticketRunMs` after it starts
 * or is resumed; every Reviewer passes the work `reviewRunMs` after it starts,
 * and every test run (a Local repo's merge Gate check) passes as long after it starts.
 * A Verifier Run keeps a boot log and a script and a screenshot per scenario
 * (with an evidence store) and passes every scenario `verifierRunMs` after it starts. A
 * Retro Run proposes CANNED_RETRO_LESSONS at once and finishes with
 * CANNED_RETRO `retroRunMs` after it starts. Like a
 * real agent, each Run reports its Cost before it speaks: every PM turn adds
 * CANNED_PM_TURN_USD, an Implementer Run spends CANNED_TICKET_RUN_USD as it
 * starts, a Reviewer CANNED_REVIEW_RUN_USD, and a Verifier Run CANNED_VERIFIER_RUN_USD.
 * Scripted `refusals` fail the first Runs as Claude's account refusing them would.
 */
export class CannedAgentRunner extends ScriptedAgentRunner {
  readonly #rounds: readonly CannedRound[];
  readonly #ticketRunMs: number;
  readonly #reviewRunMs: number;
  readonly #verifierRunMs: number;
  readonly #retroRunMs: number;
  readonly #repo: InMemoryRepo | undefined;
  readonly #evidenceStore: InMemoryEvidenceStore | undefined;
  readonly #ticketQuestions: Readonly<Record<string, CannedRound>>;
  readonly #asked = new Map<string, number>();
  /** The repo each grilling Run proposes in its first round (CANNED_PROPOSE_REPO). */
  readonly #proposing = new Map<string, string>();
  readonly #pmTurns = new Map<string, number>();
  /** Orders whose first grilling Run failed on purpose (CANNED_FAILING_PM). */
  readonly #failedPms = new Set<string>();
  /** Ticket Runs that asked their Question; each finishes once resumed. */
  readonly #ticketRunsAsking = new Map<string, () => Promise<void>>();
  /** The refusals still to come, one per Run started. */
  readonly #refusals: ClaudeAccountRefusalKind[];

  constructor({
    rounds = CANNED_GRILLING,
    ticketRunMs = 1000,
    reviewRunMs = 500,
    verifierRunMs = ticketRunMs,
    retroRunMs = ticketRunMs,
    ticketQuestions = CANNED_TICKET_QUESTIONS,
    repo,
    evidenceStore,
    runIdPrefix,
    refusals = [],
  }: CannedAgentRunnerOptions = {}) {
    super(runIdPrefix === undefined ? {} : { runIdPrefix });
    this.#refusals = [...refusals];
    this.#evidenceStore = evidenceStore;
    this.#rounds = rounds;
    this.#ticketRunMs = ticketRunMs;
    this.#reviewRunMs = reviewRunMs;
    this.#verifierRunMs = verifierRunMs;
    this.#retroRunMs = retroRunMs;
    this.#ticketQuestions = ticketQuestions;
    this.#repo = repo;
  }
  override async startRun(request: RunRequest, onEvent: (event: RunEvent) => Promise<void>): Promise<RunHandle> {
    const handle = await super.startRun(request, onEvent);
    const { runId } = handle;
    const refusal = this.#refusals.shift();
    if (refusal !== undefined) {
      this.#later(runId, () => this.refuse(runId, { kind: refusal, message: CANNED_REFUSALS[refusal] }));
      return handle;
    }
    // The canned agent loads every library Skill it was given, first thing, so a Run's Skills used can be seen end to end.
    for (const skill of request.skills ?? []) this.#later(runId, () => this.progress(runId, { kind: "skillLoaded", name: skill.name }));
    if (request.prompt.startsWith("/mattpocock-skills:retro")) {
      this.#later(runId, () => this.reportCost(runId, cannedCost(CANNED_PM_TURN_USD)));
      const { repeats, rules } = cannedLessonFollowUps(request.prompt, request.targetRepo ?? "");
      for (const lesson of [...CANNED_RETRO_LESSONS, ...repeats]) this.#later(runId, () => this.propose(runId, lesson));
      this.#later(runId, () => this.finish(runId, [CANNED_RETRO, ...rules].join("\n\n")), this.#retroRunMs);
    } else if (request.readOnly === true) {
      this.#later(runId, () => this.reportCost(runId, cannedCost(CANNED_REVIEW_RUN_USD)));
      this.#later(runId, () => this.finish(runId, `Canned review: no findings.\n\n${PASS_VERDICT}`), this.#reviewRunMs);
    } else if (request.ticketId !== undefined) {
      this.#later(runId, () => this.reportCost(runId, cannedCost(CANNED_TICKET_RUN_USD)));
      const ticketId = request.ticketId;
      const finish = async () => {
        const work = await this.#work(request, ticketId);
        // The sandbox's finish check runs the repo's tests as the Implementer says it's done; canned tests pass.
        const { finishCheck } = request;
        if (finishCheck !== undefined) await this.progress(runId, { kind: "finishCheck", check: { outcome: "passed", command: finishCheck.command } });
        const diffCheck = request.diffCheck === undefined ? undefined : await checkDiff(this.#cannedDiff(request, ticketId), request.diffCheck);
        await this.finish(runId, cannedTicketSummary(ticketId, work), { ...work, ...(diffCheck !== undefined && { diffCheck }) });
      };
      // In Markdown, as a real agent writes: the Runs tab renders it.
      this.#later(runId, () => this.progress(runId, { kind: "text", text: `Working on Ticket **#${ticketId}**.` }));
      const title = Object.keys(this.#ticketQuestions).find((candidate) => request.prompt.includes(`: ${candidate}\n`));
      if (title === undefined) {
        this.#later(runId, finish, this.#ticketRunMs);
      } else {
        const { questions, preamble } = this.#ticketQuestions[title]!;
        this.#ticketRunsAsking.set(runId, finish);
        this.#later(runId, () => this.ask(runId, questions, preamble));
      }
    } else if (request.role === "verifier") {
      this.#later(runId, () => this.reportCost(runId, cannedCost(CANNED_VERIFIER_RUN_USD)));
      this.#later(
        runId,
        async () => {
          const store = this.#evidenceStore;
          if (store !== undefined && request.collectsEvidence === true) saveCannedEvidence(store, runId, request.prompt);
          await this.finish(runId, cannedVerdict(request.prompt));
        },
        this.#verifierRunMs,
      );
    } else if (request.prompt.startsWith("/mattpocock-skills:setup-matt-pocock-skills")) {
      const branch = `factory/order-${request.orderId.slice(0, 8)}/${request.role}-${runId}`;
      this.#later(runId, async () => {
        // With a repo, the canned Onboarding commits a Run Recipe, so its pull request (or Delivered branch) has a diff.
        const sha =
          this.#repo && request.targetRepo !== undefined
            ? await this.#repo.commit(request.targetRepo, branch, "Onboard to the Software Factory", { [ONBOARDING_FILES.runRecipe]: CANNED_RUN_RECIPE })
            : `canned-${runId}`;
        await this.finish(runId, CANNED_ONBOARDING_SUMMARY, { branch, commits: [sha] });
      });
    } else if (request.role !== "pm") {
      return handle;
    } else if (request.prompt.startsWith("/mattpocock-skills:to-spec")) {
      const repos = [request.targetRepo, ...(request.readOnlyRepos ?? []).map((other) => other.repo)].filter((repo) => repo !== undefined);
      this.#laterPmTurn(runId, () => this.finish(runId, cannedSpec(repos)));
    } else if (request.prompt.startsWith("/mattpocock-skills:to-tickets")) {
      // A multi-repo Order's PM Runs see its other repos read-only.
      const repos = [request.targetRepo, ...(request.readOnlyRepos ?? []).map((other) => other.repo)].filter((repo) => repo !== undefined);
      this.#laterPmTurn(runId, () => this.finish(runId, cannedTicketsMessage(repos)));
    } else if (request.prompt.includes(CANNED_FAILING_PM) && !this.#failedPms.has(request.orderId)) {
      this.#failedPms.add(request.orderId);
      this.#later(runId, () => this.progress(runId, { kind: "text", text: "Reading the repo before the first round." }));
      this.#later(runId, () => this.fail(runId, CANNED_PM_FAILURE));
    } else {
      const proposing = CANNED_PROPOSE_REPO.exec(request.prompt)?.[1];
      if (proposing !== undefined) this.#proposing.set(runId, proposing);
      this.#next(runId);
    }
    return handle;
  }
  /** Canned tests pass, `reviewRunMs` after they start. */
  override async runTests(request: TestRunRequest, onResult: (result: TestRunResult) => Promise<void>): Promise<void> {
    await super.runTests(request, onResult);
    const index = this.testRuns.length - 1;
    setTimeout(() => {
      this.finishTests({ outcome: "passed", output: CANNED_TEST_OUTPUT }, index).catch((error: unknown) => console.error("Canned tests failed to report", error));
    }, this.#reviewRunMs);
  }
  override async resumeRun(runId: string, reply: string, turn?: ResumedTurn): Promise<void> {
    await super.resumeRun(runId, reply, turn);
    const finish = this.#ticketRunsAsking.get(runId);
    if (finish !== undefined) this.#later(runId, finish, this.#ticketRunMs);
    else if (this.#asked.has(runId)) this.#next(runId);
  }
  /**
   * The canned pass's diff, which the real Diff check engine reads: the
   * Ticket's canned change, plus, on the first pass of a Ticket of a Target
   * Repo named `diff-check…` (e.g. kobikis/diff-check-demo), a focused test,
   * so the demo shows a pass sent back and then passing.
   */
  #cannedDiff(request: RunRequest, ticketId: string): string {
    let note = cannedNewFile(`tickets/${ticketId}.md`, [`Canned work on Ticket #${ticketId}.`]);
    if (request.prompt.includes(": Main screen\n")) note += cannedNewFile(`tickets/${ticketId}/package.json`, ['{ "private": true }']);
    const key = `${request.orderId}#${ticketId}`;
    const trips = /\/diff-check/.test(request.targetRepo ?? "") && !this.#trippedDiffChecks.has(key);
    if (!trips) return note;
    this.#trippedDiffChecks.add(key);
    return note + cannedNewFile(`tests/ticket-${ticketId}.test.ts`, ['import { it } from "vitest";', "", `it.only("works on Ticket #${ticketId}", () => {});`]);
  }
  readonly #trippedDiffChecks = new Set<string>();
  /**
   * Commits the Ticket's canned change on its branch, named as the real runner
   * names it. "Main screen" also adds a dependency manifest, which its PM
   * rating didn't predict, so its Ticket gains a security Lens from the
   * changed files.
   */
  async #work(request: RunRequest, ticketId: string): Promise<{ branch?: string; commits?: readonly string[] }> {
    if (!this.#repo || request.targetRepo === undefined) return {};
    const branch = `factory/order-${request.orderId.slice(0, 8)}/ticket-${ticketId}`;
    const files: Record<string, string> = { [`tickets/${ticketId}.md`]: `Canned work on Ticket #${ticketId}.\n` };
    if (request.prompt.includes(": Main screen\n")) files[`tickets/${ticketId}/package.json`] = '{ "private": true }\n';
    // A conflict pass concludes the merge it started with, its work in the merge commit.
    if (request.mergeAtStart !== undefined) {
      const merged = this.#repo.resolveMerge(request.targetRepo, branch, request.mergeAtStart, `Merge ${request.mergeAtStart}`, files);
      return { branch, commits: [merged] };
    }
    const sha = await this.#repo.commit(request.targetRepo, branch, `Canned work on Ticket #${ticketId}`, files, request.baseBranch);
    return { branch, commits: [sha] };
  }
  /** Speaks after the call that prompted it returns, as a real agent would. */
  #next(runId: string): void {
    const asked = this.#asked.get(runId) ?? 0;
    this.#asked.set(runId, asked + 1);
    const round = this.#rounds[asked];
    const proposing = asked === 0 ? this.#proposing.get(runId) : undefined;
    const preamble = proposing === undefined ? round?.preamble : `${round?.preamble ?? ""}\n<proposed-repo>${proposing}: the change needs it too.</proposed-repo>`;
    this.#laterPmTurn(runId, () =>
      round
        ? this.ask(runId, round.questions, preamble)
        : this.finish(runId, CANNED_GRILLING_END),
    );
  }
  /** Ends a PM turn: the Run reports its Cost so far, then speaks unless that stopped it. */
  #laterPmTurn(runId: string, speak: () => Promise<void>): void {
    const turns = (this.#pmTurns.get(runId) ?? 0) + 1;
    this.#pmTurns.set(runId, turns);
    this.#later(runId, async () => {
      await this.reportCost(runId, cannedCost(Math.round(turns * CANNED_PM_TURN_USD * 100) / 100));
      if (this.state(runId) === "Running") await speak();
    });
  }
  #later(runId: string, speak: () => Promise<void>, ms = 0): void {
    setTimeout(() => {
      if (this.state(runId) !== "Running") return;
      speak().catch((error: unknown) => console.error("Canned agent failed to speak", error));
    }, ms);
  }
}

/** A new file in a unified diff, as `git diff -M -U0` prints it. */
function cannedNewFile(path: string, lines: readonly string[]): string {
  return [`diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((text) => `+${text}`), ""].join("\n");
}

/** Scores where nothing is wrong: the Supervisor's model would let the Run continue. */
export const CALM_SCORES: SupervisorScores = {
  meaningful_progress: 0.9,
  worker_stuck: 0.05,
  work_off_track: 0.05,
  instructions_drift: 0.05,
  needs_human: 0.05,
};

/** One scripted answer of the Supervisor's model: scores, raw text (e.g. malformed), or a refusal. */
export type ScriptedAssessment =
  | { readonly scores: Partial<SupervisorScores>; readonly cost?: Cost }
  | { readonly text: string; readonly cost?: Cost }
  | { readonly refuse: string };

/**
 * The Supervisor's model as a script: it records every request and answers
 * with the next scripted answer, or calm scores when the script is empty.
 * Scripted scores fill the checks they leave out with calm ones.
 */
export class ScriptedSupervisor implements SupervisorModel {
  readonly requests: AssessmentRequest[] = [];
  readonly #script: ScriptedAssessment[] = [];
  /** Queues answers, in order. */
  script(...answers: ScriptedAssessment[]): void {
    this.#script.push(...answers);
  }
  async assess(request: AssessmentRequest): Promise<AssessmentReply> {
    this.requests.push(request);
    const next = this.#script.shift() ?? { scores: {} };
    if ("refuse" in next) throw new Error(next.refuse);
    const text = "text" in next ? next.text : JSON.stringify({ ...CALM_SCORES, ...next.scores });
    return { text, ...(next.cost !== undefined && { cost: next.cost }) };
  }
}

/** What each canned assessment costs. */
export const CANNED_ASSESSMENT_USD = 0.002;

/**
 * The canned demo's Supervisor: in each Order, the first Implementer Run it
 * assesses is scored as drifting off its Ticket once, so it is steered once,
 * visibly; every other assessment is calm.
 */
export class CannedSupervisor implements SupervisorModel {
  readonly #steered = new Set<string>();
  async assess(request: AssessmentRequest): Promise<AssessmentReply> {
    const observation = JSON.parse(request.observation) as { run?: { reviewer?: boolean } };
    let scores: SupervisorScores = CALM_SCORES;
    if (!this.#steered.has(request.orderId) && observation.run?.reviewer === false) {
      this.#steered.add(request.orderId);
      scores = { ...CALM_SCORES, meaningful_progress: 0.4, work_off_track: 0.86 };
    }
    return { text: JSON.stringify(scores), cost: cannedCost(CANNED_ASSESSMENT_USD) };
  }
}

/** A file as a test publishes it on the fake GitHub: its text, or its text and executable bit. */
export type FakeSkillFile = string | { readonly text: string; readonly executable?: boolean };

/**
 * A fake GitHub for the Skill Library: each link (a repo, or a folder in one)
 * holds files at one or more commits, newest last. It resolves a link to its
 * one SKILL.md the way the real source does, and fetches the commit it is
 * asked for, by the link or by the pinned folder URL a fetch returned.
 */
export class FakeSkillSource implements SkillSource {
  readonly #links = new Map<string, { readonly commit: string; readonly files: readonly SkillFile[] }[]>();
  #commits = 0;
  /** Every fetch, in order: the link and the commit asked for. */
  readonly fetches: { readonly link: string; readonly commit?: string }[] = [];
  /** While set, every fetch waits for it: a GitHub that hasn't answered yet. */
  #held: Promise<void> | undefined;

  /** Holds every fetch until the returned function is called. */
  hold(): () => void {
    let release!: () => void;
    this.#held = new Promise((resolve) => (release = resolve));
    return () => {
      this.#held = undefined;
      release();
    };
  }

  /** Puts files at the link as a new commit (made up if not given). Returns the commit. */
  publish(link: string, files: Readonly<Record<string, FakeSkillFile>>, commit?: string): string {
    const sha = commit ?? (++this.#commits).toString(16).padStart(40, "c");
    const versions = this.#links.get(trimLink(link)) ?? [];
    const made = Object.entries(files).map(([path, file]): SkillFile => {
      const text = typeof file === "string" ? file : file.text;
      return { path, bytes: new TextEncoder().encode(text), ...(typeof file !== "string" && file.executable && { executable: true }) };
    });
    this.#links.set(trimLink(link), [...versions, { commit: sha, files: made }]);
    return sha;
  }

  /** The newest commit at the link. */
  latest(link: string): string | undefined {
    return this.#links.get(trimLink(link))?.at(-1)?.commit;
  }

  async fetch(link: string, commit?: string): Promise<SkillFetch> {
    this.fetches.push({ link, ...(commit !== undefined && { commit }) });
    await this.#held;
    const found = this.#find(trimLink(link), commit);
    if (found === undefined) return { ok: false, error: `GitHub has nothing at ${link}${commit === undefined ? "" : ` at commit ${commit}`}.` };
    const { at, version } = found;
    const folder = findSkillFolder(version.files.map((file) => file.path), link);
    if (!folder.ok) return folder;
    const files = splitAtFolder(version.files, folder.folder).inside;
    const { repo, path } = fakeGitHubLink(at);
    const skillPath = [path, folder.folder].filter(Boolean).join("/");
    const url = `https://github.com/${repo}/tree/${version.commit}${skillPath ? `/${skillPath}` : ""}`;
    return { ok: true, skill: { origin: { kind: "github", repo, path: skillPath, commit: version.commit, url }, files } };
  }

  #find(link: string, commit: string | undefined) {
    const pick = (at: string) => {
      const versions = this.#links.get(at) ?? [];
      const version = commit === undefined ? versions.at(-1) : versions.find((candidate) => candidate.commit === commit);
      return version === undefined ? undefined : { at, version };
    };
    if (this.#links.has(link)) return pick(link);
    // The default branch, which in the fake is main.
    const head = link.replace(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/tree)\/HEAD(?=\/|$)/, "$1/main");
    if (head !== link && this.#links.has(head)) return pick(head);
    // A pinned folder URL, as a fetch returned it: github.com/owner/name/tree/<commit>/<path>.
    for (const at of this.#links.keys()) {
      const { repo, path } = fakeGitHubLink(at);
      const pinned = new RegExp(`^https://github\\.com/${repo.replace(/[.]/g, "\\.")}/tree/([0-9a-f]{40})(/.*)?$`).exec(link);
      if (pinned && (commit === undefined || commit === pinned[1])) {
        const found = (this.#links.get(at) ?? []).find((candidate) => candidate.commit === pinned[1]);
        const folder = found && findSkillFolder(found.files.map((file) => file.path), at);
        const skillPath = folder?.ok ? [path, folder.folder].filter(Boolean).join("/") : undefined;
        if (found && `/${skillPath}` === (pinned[2] ?? "/")) return { at, version: found };
      }
    }
    return undefined;
  }
}

function trimLink(link: string): string {
  return link.trim().replace(/\/+$/, "");
}

/** The repo and folder of a fake GitHub link: https://github.com/owner/name[/tree/<ref>/<path>]. */
function fakeGitHubLink(link: string): { repo: string; path: string } {
  const [owner = "", name = "", , , ...path] = link.replace(/^https:\/\/github\.com\//, "").split("/");
  return { repo: `${owner}/${name}`, path: path.join("/") };
}

export interface FakePorts extends ForemanPorts {
  readonly agentRunner: ScriptedAgentRunner;
  readonly tracker: InMemoryTracker;
  readonly repo: InMemoryRepo;
  readonly brainStore: InMemoryBrainStore;
  readonly repoDocs: InMemoryRepoDocs;
  readonly clock: FakeClock;
  readonly eventLog: InMemoryEventLog;
  readonly repoHost: InMemoryRepoHost;
  readonly localRepos: InMemoryLocalRepos;
  readonly assistant: ScriptedAssistant;
  readonly secretStore: InMemorySecretStore;
  readonly stateStore: InMemoryStateStore;
  readonly evidenceStore: InMemoryEvidenceStore;
  readonly supervisor: ScriptedSupervisor;
  readonly skillSource: FakeSkillSource;
  readonly hostResolver: FakeHostResolver;
  readonly connectionSecrets: InMemoryConnectionSecrets;
  readonly oauthHttp: FakeOAuthHttp;
  readonly claudeAccountCheck: FakeClaudeAccountCheck;
  readonly sandboxImages: FakeSandboxImages;
}

/** A listing as a test scripts it: the tools, and the gateway's drift report only to override the one worked out. */
export type ScriptedMcpListing =
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[]; readonly drift?: AssistantMcpToolDrift }
  | Extract<AssistantMcpToolsResult, { ok: false }>;

/**
 * The Assistant as a script: each Task waits until the test answers it,
 * fails it or reports its Cost, and each heartbeat until the test reports
 * what it found.
 */
export class ScriptedAssistant implements AssistantPort {
  readonly tasks: AssistantTaskRequest[] = [];
  readonly heartbeats: AssistantHeartbeatRequest[] = [];
  readonly #reporters = new Map<string, (report: AssistantReport) => Promise<void>>();
  readonly #heartbeatReporters = new Map<string, (report: AssistantHeartbeatReport) => Promise<void>>();

  async heartbeat(request: AssistantHeartbeatRequest, onReport: (report: AssistantHeartbeatReport) => Promise<void>): Promise<void> {
    this.heartbeats.push(request);
    this.#heartbeatReporters.set(request.heartbeatId, onReport);
  }
  /** Reports what the latest heartbeat (or the given one) found. */
  reportHeartbeat(found: { digest?: string; urgent?: readonly string[]; watched?: readonly AssistantWatched[] }, heartbeatId = this.heartbeats.at(-1)?.heartbeatId): Promise<void> {
    return this.#reportHeartbeat({
      type: "HeartbeatReported",
      heartbeatId: heartbeatId ?? "",
      ...(found.digest !== undefined && { digest: found.digest }),
      urgent: found.urgent ?? [],
      ...(found.watched !== undefined && { watched: found.watched }),
    });
  }
  failHeartbeat(reason: string, heartbeatId = this.heartbeats.at(-1)?.heartbeatId): Promise<void> {
    return this.#reportHeartbeat({ type: "HeartbeatFailed", heartbeatId: heartbeatId ?? "", reason });
  }
  #reportHeartbeat(report: AssistantHeartbeatReport): Promise<void> {
    const onReport = this.#heartbeatReporters.get(report.heartbeatId);
    if (!onReport) throw new Error(`No Assistant heartbeat ${report.heartbeatId}`);
    this.#heartbeatReporters.delete(report.heartbeatId);
    return onReport(report);
  }

  async startTask(request: AssistantTaskRequest, onReport: (report: AssistantReport) => Promise<void>): Promise<void> {
    this.tasks.push(request);
    this.#reporters.set(request.taskId, onReport);
  }
  /** Answers the Task; `also` adds what an answer may carry beside it, as the Assistant would say it. */
  answer(taskId: string, result: string, also: Partial<Omit<AssistantAnswer, "type" | "taskId" | "result">> = {}): Promise<void> {
    return this.#report({ type: "Answered", taskId, result, ...also });
  }
  fail(taskId: string, reason: string, also: Partial<Omit<AssistantFailure, "type" | "taskId" | "reason">> = {}): Promise<void> {
    return this.#report({ type: "Failed", taskId, reason, ...also });
  }
  reportCost(taskId: string, cost: Cost): Promise<void> {
    return this.#report({ type: "CostReported", taskId, cost });
  }

  /** The owner's decisions on proposed actions, in the order the Assistant got them. */
  readonly decisions: AssistantActionDecision[] = [];
  readonly #settlers = new Map<string, (outcome: AssistantActionOutcome) => void>();

  /** The Assistant would take an action; it waits for the owner. */
  proposeAction(taskId: string, actionId: string, action: AssistantOutboundAction): Promise<void> {
    return this.#report({ type: "ActionProposed", taskId, actionId, action });
  }
  /** The Assistant suggests an Order. */
  suggestOrder(taskId: string, suggestionId: string, suggestion: AssistantOrderSuggestion): Promise<void> {
    return this.#report({ type: "OrderSuggested", taskId, suggestionId, suggestion });
  }
  /** Any report, as it would arrive from the Assistant's process: unchecked. */
  report(report: AssistantReport): Promise<void> {
    return this.#report(report);
  }
  /** A rejected action settles at once; an approved one waits until the test says what came of it. */
  async decideAction(decision: AssistantActionDecision): Promise<AssistantActionOutcome> {
    this.decisions.push(decision);
    if (!decision.approved) return { performed: false, detail: "Rejected by the owner." };
    return new Promise((resolve) => this.#settlers.set(decision.actionId, resolve));
  }
  /** The approved GitHub writes handed to the gateway, in order. */
  readonly githubWrites: AssistantGitHubWriteRequest[] = [];
  readonly #githubSettlers = new Map<string, (outcome: AssistantActionOutcome) => void>();
  /** An approved GitHub write waits until the test says what the gateway made of it. */
  async writeGitHub(request: AssistantGitHubWriteRequest, _onLate?: (outcome: AssistantActionOutcome) => void): Promise<AssistantActionOutcome> {
    this.githubWrites.push(request);
    return new Promise((resolve) => this.#githubSettlers.set(request.writeId, resolve));
  }
  /** The approved MCP calls handed to the gateway, in order. */
  readonly mcpCalls: AssistantMcpCallRequest[] = [];
  readonly #mcpCallSettlers = new Map<string, (outcome: AssistantActionOutcome) => void>();
  /** An approved MCP call waits until the test says what the gateway made of it. */
  async callMcpTool(request: AssistantMcpCallRequest, _onLate?: (outcome: AssistantActionOutcome) => void): Promise<AssistantActionOutcome> {
    this.mcpCalls.push(request);
    return new Promise((resolve) => this.#mcpCallSettlers.set(request.callId, resolve));
  }
  /** Says what the gateway made of an approved MCP call. */
  async settleMcpCall(callId: string, outcome: AssistantActionOutcome): Promise<void> {
    const settle = this.#mcpCallSettlers.get(callId);
    if (!settle) throw new Error(`No approved MCP call ${callId}`);
    this.#mcpCallSettlers.delete(callId);
    settle(outcome);
  }
  /** Says what the gateway made of an approved GitHub write. */
  async settleGitHubWrite(writeId: string, outcome: AssistantActionOutcome): Promise<void> {
    const settle = this.#githubSettlers.get(writeId);
    if (!settle) throw new Error(`No approved GitHub write ${writeId}`);
    this.#githubSettlers.delete(writeId);
    settle(outcome);
  }

  /** Says what came of carrying out an approved action. */
  async settleAction(actionId: string, outcome: AssistantActionOutcome): Promise<void> {
    const settle = this.#settlers.get(actionId);
    if (!settle) throw new Error(`No approved action ${actionId}`);
    this.#settlers.delete(actionId);
    settle(outcome);
  }

  #orderStatus: ((orderId: string | undefined) => string) | undefined;
  onOrderStatusAsked(answer: (orderId: string | undefined) => string): void {
    this.#orderStatus = answer;
  }
  /** A Task's model calls `order_status`: what the factory answers, as text. */
  askOrderStatus(orderId?: string): string {
    if (this.#orderStatus === undefined) throw new Error("Nothing answers order_status.");
    return this.#orderStatus(orderId);
  }

  #sayGitHub: ((state: AssistantGitHubState) => void) | undefined;
  #github = new Promise<AssistantGitHubState>((resolve) => (this.#sayGitHub = resolve));
  readonly #githubListeners: ((state: AssistantGitHubState) => void)[] = [];
  /** Whether the Assistant reads the owner's GitHub and its notifications: it says once the test reports it. */
  github(): Promise<AssistantGitHubState> {
    return this.#github;
  }
  onGitHubChanged(listener: (state: AssistantGitHubState) => void): void {
    this.#githubListeners.push(listener);
  }
  /** The Assistant says whether it reads the owner's GitHub and its notifications. */
  reportGitHub(state: AssistantGitHubState): void {
    this.#sayGitHub!(state);
  }
  /** The running Assistant says its GitHub state changed (GitHub refused a token, say). */
  changeGitHub(state: AssistantGitHubState): void {
    this.#github = Promise.resolve(state);
    for (const listener of this.#githubListeners) listener(state);
  }
  /** The Assistant restarted and says `state` when asked again; it tells no listener by itself. */
  restartWithGitHub(state: AssistantGitHubState): void {
    this.#github = Promise.resolve(state);
  }

  #accessEntries: AssistantAccessEntry[] = [];
  #accessFailure: Error | undefined;
  /** The Assistant looked something up: an entry for its access log. */
  recordAccess(entry: AssistantAccessEntry): void {
    this.#accessEntries.push(entry);
  }
  /** The Assistant can't read or clear its access log from now on (its process stopped, say). */
  failAccessLog(error: Error): void {
    this.#accessFailure = error;
  }
  /** Its access log, newest first: the latest recorded first among equal times. */
  async accessLog(): Promise<readonly AssistantAccessEntry[]> {
    if (this.#accessFailure) throw this.#accessFailure;
    return this.#accessEntries.toReversed().sort((a, b) => b.at.localeCompare(a.at));
  }
  async clearAccessLog(): Promise<number> {
    if (this.#accessFailure) throw this.#accessFailure;
    const removed = this.#accessEntries.length;
    this.#accessEntries = [];
    return removed;
  }

  /** How many unread messages `countUnreadMail` finds, whatever the query. */
  unreadMail = 0;
  /** Set to make `countUnreadMail` fail with this reason. */
  mailCountFailure: string | undefined;
  /** What the factory asked the Assistant to count, oldest first. */
  readonly mailCounts: AssistantMailQuery[] = [];
  async countUnreadMail(query: AssistantMailQuery): Promise<number> {
    this.mailCounts.push(query);
    if (this.mailCountFailure !== undefined) throw new Error(this.mailCountFailure);
    return this.unreadMail;
  }

  /** What the Assistant remembers, in the order it remembered it: tests put entries here. */
  memory: AssistantMemoryEntry[] = [];
  /** Whether the owner paused new memories. */
  memoryPaused = false;
  /** Set to make memory requests fail with this reason. */
  memoryFailure: string | undefined;
  /** What the factory asked to see of the memory, oldest first. */
  readonly memoryQueries: AssistantMemoryQuery[] = [];
  async listMemory(query: AssistantMemoryQuery): Promise<AssistantMemoryPage> {
    this.memoryQueries.push(query);
    if (this.memoryFailure !== undefined) throw new Error(this.memoryFailure);
    const words = (query.search ?? "").toLowerCase().split(/\s+/).filter((word) => word !== "");
    const matching = this.memory
      .filter((entry) => words.every((word) => `${entry.request ?? ""} ${entry.content}`.toLowerCase().includes(word)))
      .toSorted((a, b) => b.at.localeCompare(a.at));
    return { entries: matching.slice(0, query.limit), total: matching.length, paused: this.memoryPaused };
  }
  async changeMemory(change: AssistantMemoryChange): Promise<AssistantMemoryChangeOutcome> {
    if (this.memoryFailure !== undefined) throw new Error(this.memoryFailure);
    const before = this.memory.length;
    if ("forget" in change) this.memory = this.memory.filter((entry) => entry.id !== change.forget);
    if ("forgetEverything" in change) this.memory = [];
    if ("paused" in change) this.memoryPaused = change.paused;
    return { forgotten: before - this.memory.length, paused: this.memoryPaused };
  }

  /**
   * The owner's lists, as the zone would keep them (spec #273): the fake keeps
   * no other notes, and refuses every other note action. A test may put lists here.
   */
  noteList: AssistantNote[] = [];
  /** Set to make note actions fail with this reason. */
  notesFailure: string | undefined;
  #noteIds = 0;
  /** The note actions the factory asked for, oldest first. */
  readonly noteRequests: AssistantNoteRequest[] = [];
  async notes<R extends AssistantNoteRequest>(request: R): Promise<AssistantNoteAnswer<R>> {
    this.noteRequests.push(request);
    if (this.notesFailure !== undefined) throw new Error(this.notesFailure);
    const answer = (value: object) => value as AssistantNoteAnswer<R>;
    const find = (noteId: string) => this.noteList.find((note) => note.id === noteId) ?? (() => { throw new Error(`There is no note ${noteId}.`); })();
    switch (request.type) {
      case "ListLists":
        return answer({ notes: [...this.noteList], total: this.noteList.length });
      case "GetNote":
        return answer({ note: find(request.noteId) });
      case "DeleteNote": {
        const before = this.noteList.length;
        this.noteList = this.noteList.filter((note) => note.id !== request.noteId);
        return answer({ deleted: this.noteList.length < before });
      }
      case "SaveList": {
        const name = request.title.trim().toLowerCase();
        const named = this.noteList.find((note) => note.id !== request.noteId && note.title.toLowerCase() === name);
        if (named !== undefined) throw new Error(`There's a list named ${named.title} already.`);
        const at = new Date(0).toISOString();
        if (request.noteId === undefined) {
          const list: AssistantNote = { id: `list-${++this.#noteIds}`, title: request.title.trim(), body: "", createdAt: at, updatedAt: at, attachments: [], items: request.items };
          this.noteList.push(list);
          return answer({ note: list });
        }
        const list = { ...find(request.noteId), title: request.title.trim(), items: request.items };
        this.noteList = this.noteList.map((note) => (note.id === list.id ? list : note));
        return answer({ note: list });
      }
      default:
        throw new Error("The fake Assistant keeps no notes but lists.");
    }
  }

  /** The owner's facts, in order, as the zone would keep them. */
  factList: AssistantFact[] = [];
  /** Set to make fact actions fail with this reason. */
  factsFailure: string | undefined;
  #factIds = 0;
  /** The fact actions the factory asked for, oldest first. */
  readonly factRequests: AssistantFactRequest[] = [];
  async facts(request: AssistantFactRequest): Promise<AssistantFactsAnswer> {
    this.factRequests.push(request);
    if (this.factsFailure !== undefined) throw new Error(this.factsFailure);
    const at = "factId" in request ? this.factList.findIndex((fact) => fact.id === request.factId) : -1;
    if ("factId" in request && at === -1) throw new Error("There's no such fact (it may be forgotten already).");
    let factId: string | undefined;
    if (request.type === "AddFact") {
      factId = `fact-${++this.#factIds}`;
      this.factList.push({ id: factId, text: request.text.replace(/\s+/g, " ").trim() });
    } else if (request.type === "UpdateFact") {
      factId = request.factId;
      this.factList[at] = { id: factId, text: request.text };
    } else if (request.type === "MoveFact") {
      factId = request.factId;
      const [fact] = this.factList.splice(at, 1);
      this.factList.splice(Math.min(request.to, this.factList.length), 0, fact!);
    } else if (request.type === "DeleteFact") {
      factId = request.factId;
      this.factList.splice(at, 1);
    }
    return { facts: [...this.factList], ...(factId !== undefined && { factId }) };
  }

  /** Every MCP connection set the factory handed the gateway, oldest first. */
  readonly mcpSets: (readonly AssistantMcpConnection[])[] = [];
  setMcpConnections(connections: readonly AssistantMcpConnection[]): void {
    this.mcpSets.push(connections);
  }
  /** The MCP connection set the gateway holds now: the last one sent. */
  get mcpConnections(): readonly AssistantMcpConnection[] {
    return this.mcpSets.at(-1) ?? [];
  }
  /** The connections whose tools the factory asked the gateway to list, in order. */
  readonly mcpListings: string[] = [];
  /**
   * What the server lists, or why the gateway can't say, by connection: a
   * test sets it (a function to wait or vary). Unset names hold no
   * connection. The gateway's report of what drifted is worked out against
   * the set it holds, as the real gateway does.
   */
  mcpTools: Record<string, ScriptedMcpListing | (() => Promise<ScriptedMcpListing>)> = {};
  readonly #renewalListeners: ((renewal: AssistantMcpRefreshTokenRenewal) => void)[] = [];
  onMcpRefreshTokenRenewed(listener: (renewal: AssistantMcpRefreshTokenRenewal) => void): void {
    this.#renewalListeners.push(listener);
  }
  /** The gateway was handed a new refresh token for an OAuth connection, in place of `replaces`. */
  renewMcpRefreshToken(renewal: AssistantMcpRefreshTokenRenewal): void {
    for (const listener of this.#renewalListeners) listener(renewal);
  }
  readonly #signInRefusedListeners: ((refused: AssistantMcpSignInRefused) => void)[] = [];
  onMcpSignInRefused(listener: (refused: AssistantMcpSignInRefused) => void): void {
    this.#signInRefusedListeners.push(listener);
  }
  /** A call to one of the connection's tools found its credential refused, or its sign-in expired. */
  refuseMcpSignIn(refused: AssistantMcpSignInRefused): void {
    for (const listener of this.#signInRefusedListeners) listener(refused);
  }
  async listMcpTools(name: string): Promise<AssistantMcpToolsResult> {
    this.mcpListings.push(name);
    const answer = this.mcpTools[name];
    if (answer === undefined) return { ok: false, refusal: "no-connection", reason: `The Assistant gateway holds no MCP connection named ${name}.` };
    const listing = typeof answer === "function" ? await answer() : answer;
    if (!listing.ok) return listing;
    const held = this.mcpConnections.find((connection) => connection.name === name)?.tools ?? [];
    return { ok: true, tools: listing.tools, drift: listing.drift ?? mcpToolDrift(held, listing.tools) };
  }

  #report(report: AssistantReport): Promise<void> {
    const onReport = this.#reporters.get(report.taskId);
    if (!onReport) throw new Error(`No Assistant Task ${report.taskId}`);
    return onReport(report);
  }
}

/** DNS as a table: a name not in it doesn't resolve. */
export class FakeHostResolver implements HostResolver {
  readonly names: Record<string, string[]> = {};
  /** Every name asked, in order. */
  readonly asked: string[] = [];
  async resolve(hostname: string): Promise<readonly string[]> {
    this.asked.push(hostname);
    const addresses = this.names[hostname];
    if (addresses === undefined || addresses.length === 0) throw new Error(`getaddrinfo ENOTFOUND ${hostname}`);
    return addresses;
  }
}

/**
 * The check of the factory's Claude credential, as a test scripts it: Claude
 * takes the credential unless `answer` says otherwise, or answers when the
 * test's own promise does.
 */
export class FakeClaudeAccountCheck implements ClaudeAccountCheck {
  answer: ClaudeAccountCheckResult | (() => Promise<ClaudeAccountCheckResult>) = { ok: true };
  /** How many times the check was asked. */
  checks = 0;
  async check(): Promise<ClaudeAccountCheckResult> {
    this.checks += 1;
    return typeof this.answer === "function" ? this.answer() : this.answer;
  }
}

/** The fake Base image's tag: built from the start unless a test says otherwise. */
export const FAKE_BASE_IMAGE = "software-factory-sandbox:fake0base0";

/** The log a canned failed build ends with, as `FakeSandboxImages.failNext` and the e2e's failing build give it. */
export const CANNED_BUILD_LOG = [
  "#5 [ 2/14] RUN apt-get update && apt-get install -y --no-install-recommends git gh",
  "#5 12.31 E: Unable to locate package gh",
  "#5 ERROR: process \"/bin/sh -c apt-get update && apt-get install -y --no-install-recommends git gh\" did not complete successfully: exit code: 100",
].join("\n");

/**
 * Sandbox images as a test scripts them: the Base image is built from the
 * start, unless `built` is false; then each build goes as the next entry in
 * `outcomes` says (a function answers when its own promise does), and
 * succeeds when there is none left. Nothing runs Docker.
 */
export class FakeSandboxImages implements SandboxImages {
  /** The Base image's tag for the factory's current definition. */
  baseImage = FAKE_BASE_IMAGE;
  /** Whether an image with that tag exists. */
  built = true;
  /** How each next build goes, oldest first. */
  readonly outcomes: (SandboxImageBuild | (() => Promise<SandboxImageBuild>))[] = [];
  /** How many times the Base image was asked to be ensured, and how many of those built it. */
  ensured = 0;
  builds = 0;

  async builtBase(): Promise<string | undefined> {
    return this.built ? this.baseImage : undefined;
  }

  async ensureBase(): Promise<SandboxImageBuild> {
    this.ensured += 1;
    if (this.built) return { ok: true, image: this.baseImage };
    this.builds += 1;
    const next = this.outcomes.shift();
    const result = next === undefined ? { ok: true as const, image: this.baseImage } : typeof next === "function" ? await next() : next;
    if (result.ok) this.built = true;
    this.#logs.set("", result.ok ? cannedBuiltLog(result.image) : result.logTail);
    return result;
  }

  /** The next build fails, with `log` as its log's end, after `afterMs` when given (a real build takes a while). */
  failNext(options: { readonly log?: string; readonly timedOut?: boolean; readonly afterMs?: number } = {}): void {
    const failed: SandboxImageBuild = {
      ok: false,
      image: this.baseImage,
      error: options.timedOut ? `The build ran past its time limit (${duration(SANDBOX_BUILD_TIMEOUT_MS)}) and was stopped.` : "docker build exited with code 1.",
      logTail: options.log ?? CANNED_BUILD_LOG,
      ...(options.timedOut && { timedOut: true }),
    };
    const { afterMs } = options;
    this.outcomes.push(afterMs === undefined ? failed : () => new Promise((resolve) => setTimeout(() => resolve(failed), afterMs)));
  }

  /** The next build waits until the test calls `finish`, which it does with success unless told otherwise. */
  holdNext(): { finish(result?: SandboxImageBuild): void } {
    let finish!: (result: SandboxImageBuild) => void;
    const done = new Promise<SandboxImageBuild>((resolve) => (finish = resolve));
    this.outcomes.push(() => done);
    return { finish: (result) => finish(result ?? { ok: true, image: this.baseImage }) };
  }

  /** The Repo images that exist, by tag. */
  readonly repoImages = new Set<string>();
  /** Every Repo image build, oldest first: what it was asked to build. */
  readonly repoBuilds: (RepoImageRequest & { readonly image: string; readonly rebuild?: true; readonly onboarding?: true })[] = [];
  /** Every image removed (Onboarding's proofs), oldest first. */
  readonly removed: string[] = [];
  /** How each next Repo image build goes, oldest first; it succeeds when there is none left. */
  readonly repoOutcomes: ((image: string) => SandboxImageBuild | Promise<SandboxImageBuild>)[] = [];

  /** The Repo image's tag: `sandcastle:<owner>-<name>-<hash of the Dockerfile, the Base image and a Rebuild's revision>`, as the real one makes it. */
  repoImage(request: RepoImageRequest, options: RepoImageBuildOptions = {}): string {
    const revision = request.revision === undefined ? "" : `\n${request.revision}`;
    // A Warm step's script and inputs too, as the real one hashes them; none leaves the tag as it was.
    const warm = request.warm === undefined ? "" : `\n${JSON.stringify(request.warm)}`;
    return `${options.onboarding ? ONBOARDING_IMAGE_REPOSITORY : REPO_IMAGE_REPOSITORY}:${repoImageSlug(request.targetRepo)}-${fakeHash(`${request.dockerfile}\n${request.baseImage}${revision}${warm}`)}`;
  }

  async builtRepo(request: RepoImageRequest): Promise<string | undefined> {
    const image = this.repoImage(request);
    return this.repoImages.has(image) ? image : undefined;
  }

  async ensureRepo(request: RepoImageRequest, options: RepoImageBuildOptions = {}): Promise<SandboxImageBuild> {
    const image = this.repoImage(request, options);
    if (this.repoImages.has(image) && !options.rebuild) return { ok: true, image };
    this.repoBuilds.push({ ...request, image, ...(options.rebuild && { rebuild: true }), ...(options.onboarding && { onboarding: true }) });
    const next = this.repoOutcomes.shift();
    const result =
      next !== undefined
        ? await next(image)
        : this.repoBuildMs > 0
          ? await new Promise<SandboxImageBuild>((resolve) => setTimeout(() => resolve({ ok: true, image }), this.repoBuildMs))
          : { ok: true as const, image };
    if (result.ok) this.repoImages.add(image);
    this.#logs.set(options.onboarding ? `onboarding ${request.targetRepo}` : request.targetRepo, result.ok ? cannedBuiltLog(result.image) : result.logTail);
    return result;
  }

  async removeImage(image: string): Promise<void> {
    this.removed.push(image);
    this.repoImages.delete(image);
  }

  /** How long a Repo image build with no outcome set takes (0: at once), as a real build takes a while. */
  repoBuildMs = 0;
  /** Every clean-up asked, oldest first. */
  readonly prunes: PruneImagesRequest[] = [];
  /** Each image's last build log, by repo ("" for the Base image's). */
  readonly #logs = new Map<string, string>([["", cannedBuiltLog(FAKE_BASE_IMAGE)]]);

  async pruneImages(request: PruneImagesRequest): Promise<void> {
    this.prunes.push(request);
    if (request.targetRepo === undefined) return;
    const prefix = `${REPO_IMAGE_REPOSITORY}:${repoImageSlug(request.targetRepo)}-`;
    for (const image of [...this.repoImages]) {
      const kept = request.keep.includes(image) || request.inUse?.includes(image);
      if (image.startsWith(prefix) && /^[0-9a-f]+$/.test(image.slice(prefix.length)) && !kept) this.repoImages.delete(image);
    }
  }

  async buildLog(targetRepo?: string): Promise<string | undefined> {
    return this.#logs.get(targetRepo ?? "");
  }

  /** The next Repo image build fails, with `log` as its log's end, after `afterMs` when given; `notStarted`: it never ran (Docker down). */
  failNextRepo(options: { readonly log?: string; readonly timedOut?: boolean; readonly afterMs?: number; readonly notStarted?: true } = {}): void {
    const failed = (image: string): SandboxImageBuild =>
      options.notStarted
        ? { ok: false, image, error: "The build couldn't start: Cannot connect to the Docker daemon.", logTail: "", notStarted: true }
        : {
            ok: false,
            image,
            error: options.timedOut ? `The build ran past its time limit (${duration(SANDBOX_BUILD_TIMEOUT_MS)}) and was stopped.` : "docker build exited with code 1.",
            logTail: options.log ?? CANNED_REPO_BUILD_LOG,
            ...(options.timedOut && { timedOut: true }),
          };
    const { afterMs } = options;
    this.repoOutcomes.push((image) => (afterMs === undefined ? failed(image) : new Promise((resolve) => setTimeout(() => resolve(failed(image)), afterMs))));
  }

  /** The next Repo image build waits until the test calls `finish`, which it does with success unless told otherwise. */
  holdNextRepo(): { finish(result?: SandboxImageBuild): void } {
    let finish!: (result: SandboxImageBuild | undefined) => void;
    const done = new Promise<SandboxImageBuild | undefined>((resolve) => (finish = resolve));
    this.repoOutcomes.push(async (image) => (await done) ?? { ok: true, image });
    return { finish: (result) => finish(result) };
  }
}

/** A Target Repo's short `.sandcastle/Dockerfile`, its toolchain on the Base image, as the fake world gives one. */
export const CANNED_REPO_DOCKERFILE = [
  "ARG FACTORY_BASE_IMAGE",
  "FROM ${FACTORY_BASE_IMAGE}",
  "USER root",
  "RUN apt-get update && apt-get install -y --no-install-recommends postgresql-15-pgvector redis-server",
  "USER agent",
  "",
].join("\n");

/** A Target Repo's `.sandcastle/Dockerfile` still in the old full-template form (its own `FROM node:22-bookworm`), which the factory refuses. */
export const CANNED_OLD_FORM_DOCKERFILE = [
  "# syntax=docker/dockerfile:1",
  "FROM node:22-bookworm",
  "RUN apt-get update && apt-get install -y git curl jq && rm -rf /var/lib/apt/lists/*",
  "ARG AGENT_UID=1000",
  "ARG AGENT_GID=1000",
  "RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node",
  "USER ${AGENT_UID}:${AGENT_GID}",
  "",
].join("\n");

/** The log a canned failed Repo image build ends with, as `FakeSandboxImages.failNextRepo` and the e2e's failing build give it. */
export const CANNED_REPO_BUILD_LOG = [
  "#6 [stage-0 2/3] RUN apt-get update && apt-get install -y --no-install-recommends postgresql-15-pgvector",
  "#6 9.87 E: Unable to locate package postgresql-15-pgvector",
  "#6 ERROR: process \"/bin/sh -c apt-get update && apt-get install -y --no-install-recommends postgresql-15-pgvector\" did not complete successfully: exit code: 100",
].join("\n");

/** The log of a fake build that went well. */
function cannedBuiltLog(image: string): string {
  return [`#1 [internal] load build definition from Dockerfile`, `#9 naming to docker.io/library/${image} done`, "#9 DONE 0.1s"].join("\n");
}

/** A short, steady hex hash for the fake's tags (FNV-1a), so the fake needs no crypto. */
function fakeHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** A fake that can be saved as plain JSON and put back. */
export interface SavableFake {
  snapshot(): unknown;
  restore(saved: unknown): void;
}

/**
 * A state store that saves the fakes standing in for the outside world (the
 * tracker, the repo, the repo host) with the Foreman's checkpoint, in the same
 * save, and puts them back before the Foreman reads it. A UI server running on
 * fakes then restarts into the same world, as a real one would find GitHub
 * and git as it left them.
 */
export function withFakeWorld(store: StateStore, world: Readonly<Record<string, SavableFake>>): StateStore {
  return {
    async load() {
      const saved = (await store.load()) as { checkpoint?: unknown; fakeWorld?: Record<string, unknown> } | undefined;
      if (typeof saved !== "object" || saved === null || saved.fakeWorld === undefined) return undefined;
      for (const [name, fake] of Object.entries(world)) {
        if (saved.fakeWorld[name] !== undefined) fake.restore(saved.fakeWorld[name]);
      }
      return saved.checkpoint;
    },
    save(state) {
      const fakeWorld = Object.fromEntries(Object.entries(world).map(([name, fake]) => [name, fake.snapshot()]));
      return store.save({ checkpoint: state, fakeWorld });
    },
  };
}

/** A full set of in-memory ports, for tests and for running the UI locally. */
export function createFakePorts(
  options: {
    now?: Date;
    agentRunner?: ScriptedAgentRunner;
    repo?: InMemoryRepo;
    assistant?: ScriptedAssistant;
    evidenceStore?: InMemoryEvidenceStore;
    supervisor?: ScriptedSupervisor;
    /** FACTORY_LOCAL_REPOS_ROOT for the fake folders; unset refuses every path. */
    localReposRoot?: string;
  } = {},
): FakePorts {
  const repo = options.repo ?? new InMemoryRepo();
  const localRepos = new InMemoryLocalRepos({ root: options.localReposRoot });
  return {
    agentRunner: options.agentRunner ?? new ScriptedAgentRunner(),
    tracker: new InMemoryTracker(),
    repo,
    brainStore: new InMemoryBrainStore(),
    repoDocs: new InMemoryRepoDocs(),
    clock: new FakeClock(options.now),
    eventLog: new InMemoryEventLog(),
    repoHost: new InMemoryRepoHost({ repo, localRepos }),
    localRepos,
    assistant: options.assistant ?? new ScriptedAssistant(),
    secretStore: new InMemorySecretStore(),
    evidenceStore: options.evidenceStore ?? new InMemoryEvidenceStore(),
    stateStore: new InMemoryStateStore(),
    supervisor: options.supervisor ?? new ScriptedSupervisor(),
    skillSource: new FakeSkillSource(),
    hostResolver: new FakeHostResolver(),
    connectionSecrets: new InMemoryConnectionSecrets(),
    oauthHttp: new FakeOAuthHttp(),
    claudeAccountCheck: new FakeClaudeAccountCheck(),
    sandboxImages: new FakeSandboxImages(),
  };
}
