import type {
  NewPullRequest,
  NewTicket,
  PullRequest,
  Ticket,
  TicketComment,
  TicketFilter,
  TicketState,
  Tracker,
} from "@software-factory/foreman";
import { crossRepoTicket } from "@software-factory/foreman";
import { GhError, runGh, type GhExec, type GhResult } from "./gh.ts";
import { blockersInBody, withBlockedByLine } from "./blocked-by-line.ts";

export interface GitHubTrackerOptions {
  /** "owner/name" of the Target Repo whose issues hold the Tickets. */
  readonly repo: string;
  /** Defaults to the real `gh` CLI. */
  readonly gh?: GhExec;
}

/** Most Tickets one list call returns. An Order has far fewer. */
const LIST_LIMIT = 1000;
const TICKET_FIELDS = ["number", "title", "body", "labels", "state", "url"];

/**
 * The Tracker on GitHub Issues, through the gh CLI and REST API. A Ticket's id
 * is its issue number.
 *
 * Blocking uses native issue dependencies. Where GitHub won't take them, the
 * blocker goes into a `Blocked by: #n, #n` line at the top of the body (the
 * to-tickets convention), and reads merge both sources. A blocker in another
 * repo (a multi-repo Order's) is `owner/name#n`, written and read back the
 * same two ways: a native dependency by the issue's URL where GitHub takes
 * it, else the body line.
 */
export class GitHubTracker implements Tracker {
  readonly #repo: string;
  readonly #gh: GhExec;
  /** False once gh has said it can't read `blockedBy` (old gh or GHES). */
  #nativeDependencies = true;

  constructor(options: GitHubTrackerOptions) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo)) throw new Error(`Not an owner/name repo: ${options.repo}`);
    this.#repo = options.repo;
    this.#gh = options.gh ?? runGh;
  }

  async createTicket(input: NewTicket): Promise<Ticket> {
    for (const blockerId of input.blockedBy ?? []) await this.#requireBlocker(blockerId);
    const created = await this.#api<{ number: number }>("POST", "issues", {
      title: input.title,
      body: input.body,
      labels: [...new Set(input.labels ?? [])],
    });
    const id = String(created.number);
    for (const blockerId of input.blockedBy ?? []) await this.addBlocker(id, blockerId);
    return this.#requireTicket(id);
  }

  async getTicket(id: string): Promise<Ticket | undefined> {
    return (await this.#readIssue(id))?.ticket;
  }

  async listTickets(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    return (await this.#listIssues(filter)).map((issue) => issue.ticket);
  }

  async frontier(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    const open = await this.#listIssues({ ...filter, state: "open" });
    const known = new Map<string, TicketState | undefined>();
    for (const issue of open) known.set(issue.ticket.id, "open");
    const frontier: Ticket[] = [];
    for (const issue of open) {
      let unblocked = true;
      for (const blockerId of issue.ticket.blockedBy) {
        const state = issue.blockerStates.get(blockerId) ?? (await this.#stateOf(blockerId, known));
        if (state !== "closed") unblocked = false;
      }
      if (unblocked) frontier.push(issue.ticket);
    }
    return frontier;
  }

  async addLabels(id: string, labels: readonly string[]): Promise<void> {
    if (labels.length === 0) return;
    await this.#api("POST", `issues/${issueNumber(id)}/labels`, { labels: [...labels] });
  }

  async removeLabels(id: string, labels: readonly string[]): Promise<void> {
    for (const label of labels) {
      const path = `issues/${issueNumber(id)}/labels/${encodeURIComponent(label)}`;
      const result = await this.#run(["api", "--method", "DELETE", this.#path(path)]);
      if (result.code !== 0 && !/HTTP 404/.test(result.stderr)) throw new GhError(["api", path], result);
    }
  }

  async addBlocker(id: string, blockerId: string): Promise<void> {
    const ticket = await this.#requireTicket(id);
    const blocker = await this.#requireBlocker(blockerId);
    const blockedBy = this.#blockerName(blockerId);
    if (ticket.blockedBy.includes(blockedBy)) return;
    if (this.#nativeDependencies) {
      // Another repo's issue goes by its URL, which gh takes across repos.
      const native = await this.#run([
        "issue", "edit", ticket.id, "--repo", this.#repo, "--add-blocked-by", blockedBy.includes("#") ? blocker.url : issueNumber(blockedBy),
      ]);
      if (native.code === 0) return;
    }
    const body = withBlockedByLine(ticket.body, [...blockersInBody(ticket.body, this.#repo), blockedBy]);
    await this.#api("PATCH", `issues/${ticket.id}`, { body });
  }

  async comment(id: string, body: string): Promise<void> {
    await this.#api("POST", `issues/${issueNumber(id)}/comments`, { body });
  }

  async listComments(id: string): Promise<readonly TicketComment[]> {
    const pages = await this.#paginate<{ body: string; user: { login: string } | null }>(
      `issues/${issueNumber(id)}/comments`,
    );
    return pages.map((comment) => ({ author: comment.user?.login ?? "ghost", body: comment.body }));
  }

  async closeTicket(id: string): Promise<void> {
    await this.#api("PATCH", `issues/${issueNumber(id)}`, { state: "closed", state_reason: "completed" });
  }

  async openPullRequest(input: NewPullRequest): Promise<PullRequest> {
    const existing = await this.#json<GhPullRequest[]>([
      "pr", "list", "--repo", this.#repo, "--head", input.head, "--base", input.base, "--state", "open",
      "--json", "number,url,headRefName,baseRefName,title",
    ]);
    const found = existing[0];
    if (found) {
      // It says what the branch holds now, not what it held when it was opened (#359).
      await this.#api("PATCH", `pulls/${found.number}`, { title: input.title, body: input.body });
      return { id: String(found.number), url: found.url, head: found.headRefName, base: found.baseRefName, title: input.title };
    }
    const created = await this.#api<RestPullRequest>("POST", "pulls", {
      title: input.title,
      head: input.head,
      base: input.base,
      body: input.body,
    });
    return {
      id: String(created.number),
      url: created.html_url,
      head: created.head.ref,
      base: created.base.ref,
      title: created.title,
    };
  }

  async #requireTicket(id: string): Promise<Ticket> {
    const ticket = await this.getTicket(id);
    if (!ticket) throw new Error(`No Ticket ${id} in ${this.#repo}`);
    return ticket;
  }

  /** A blocker, of this repo (`n`) or another (`owner/name#n`); throws if GitHub has no such issue. */
  async #requireBlocker(blockerId: string): Promise<Pick<Ticket, "state" | "url">> {
    const blocker = await this.#blocker(blockerId);
    if (!blocker) throw new Error(`No Ticket ${blockerId} for ${this.#repo}`);
    return blocker;
  }

  async #blocker(blockerId: string): Promise<Pick<Ticket, "state" | "url"> | undefined> {
    const elsewhere = crossRepoTicket(this.#blockerName(blockerId));
    if (elsewhere === undefined) return this.getTicket(blockerId);
    if (!/^\d+$/.test(elsewhere.id)) return undefined;
    const result = await this.#run(["issue", "view", elsewhere.id, "--repo", elsewhere.repo, "--json", "state,url"]);
    if (result.code !== 0) {
      if (/Could not resolve to an? (issue|repository)/.test(result.stderr)) return undefined;
      throw new GhError(["issue", "view", elsewhere.id, "--repo", elsewhere.repo], result);
    }
    const issue = JSON.parse(result.stdout) as { state: string; url: string };
    return { state: toState(issue.state), url: issue.url };
  }

  /** A blocker id as this tracker records it: this repo's own by number, even when written `owner/name#n`. */
  #blockerName(blockerId: string): string {
    const elsewhere = crossRepoTicket(blockerId);
    return elsewhere !== undefined && elsewhere.repo.toLowerCase() === this.#repo.toLowerCase() ? elsewhere.id : blockerId;
  }

  async #stateOf(blockerId: string, known: Map<string, TicketState | undefined>): Promise<TicketState | undefined> {
    if (!known.has(blockerId)) known.set(blockerId, (await this.#blocker(blockerId))?.state);
    return known.get(blockerId);
  }

  async #readIssue(id: string): Promise<IssueRecord | undefined> {
    if (!/^\d+$/.test(id)) return undefined;
    const result = await this.#withDependencyFields((fields) => [
      "issue", "view", id, "--repo", this.#repo, "--json", fields.join(","),
    ]);
    if (result.code !== 0) {
      if (/Could not resolve to an issue/.test(result.stderr)) return undefined;
      throw new GhError(["issue", "view", id], result);
    }
    const issue = JSON.parse(result.stdout) as GhIssue;
    if (isPullRequest(issue)) return undefined;
    return this.#toRecord(issue);
  }

  async #listIssues(filter: TicketFilter): Promise<IssueRecord[]> {
    const labelArgs = (filter.labels ?? []).flatMap((label) => ["--label", label]);
    const result = await this.#withDependencyFields((fields) => [
      "issue", "list", "--repo", this.#repo, "--state", filter.state ?? "all", "--limit", String(LIST_LIMIT),
      ...labelArgs, "--json", fields.join(","),
    ]);
    if (result.code !== 0) throw new GhError(["issue", "list"], result);
    const issues = (JSON.parse(result.stdout) as GhIssue[]).filter((issue) => !isPullRequest(issue));
    issues.sort((a, b) => a.number - b.number);
    const records: IssueRecord[] = [];
    for (const issue of issues) records.push(await this.#toRecord(issue));
    return records;
  }

  /** Runs a read with `blockedBy`, dropping it for good if gh doesn't know the field. */
  async #withDependencyFields(command: (fields: readonly string[]) => string[]): Promise<GhResult> {
    if (this.#nativeDependencies) {
      const result = await this.#run(command([...TICKET_FIELDS, "blockedBy"]));
      if (!(result.code !== 0 && /Unknown JSON field: "blockedBy"/.test(result.stderr))) return result;
      this.#nativeDependencies = false;
    }
    return this.#run(command(TICKET_FIELDS));
  }

  async #toRecord(issue: GhIssue): Promise<IssueRecord> {
    const blockerStates = new Map<string, TicketState>();
    const connection = issue.blockedBy;
    if (connection) {
      const nodes =
        connection.totalCount > connection.nodes.length
          ? (await this.#paginate<RestIssue>(`issues/${issue.number}/dependencies/blocked_by`)).map((rest) => ({
              number: rest.number,
              state: rest.state,
              url: rest.html_url,
            }))
          : connection.nodes;
      for (const node of nodes) blockerStates.set(this.#blockerId(node.url, node.number), toState(node.state));
    }
    const blockedBy = [...new Set([...blockerStates.keys(), ...blockersInBody(issue.body, this.#repo)])];
    return {
      ticket: {
        id: String(issue.number),
        title: issue.title,
        body: issue.body,
        labels: issue.labels.map((label) => label.name),
        blockedBy,
        state: toState(issue.state),
        url: issue.url,
      },
      blockerStates,
    };
  }

  /** A blocker in this repo is known by its number; one elsewhere by owner/name#number. */
  #blockerId(url: string, number: number): string {
    const match = /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/\d+/.exec(url);
    return match && match[1]!.toLowerCase() !== this.#repo.toLowerCase() ? `${match[1]}#${number}` : String(number);
  }

  async #api<T = unknown>(method: "POST" | "PATCH", path: string, input: unknown): Promise<T> {
    return this.#json<T>(["api", "--method", method, this.#path(path), "--input", "-"], JSON.stringify(input));
  }

  async #paginate<T>(path: string): Promise<T[]> {
    const pages = await this.#json<T[][]>(["api", this.#path(path), "--paginate", "--slurp"]);
    return pages.flat();
  }

  async #json<T>(args: string[], stdin?: string): Promise<T> {
    const result = await this.#run(args, stdin);
    if (result.code !== 0) throw new GhError(args, result);
    return JSON.parse(result.stdout) as T;
  }

  #run(args: string[], stdin?: string): Promise<GhResult> {
    return this.#gh(args, stdin === undefined ? {} : { stdin });
  }

  #path(path: string): string {
    return `repos/${this.#repo}/${path}`;
  }
}

interface IssueRecord {
  readonly ticket: Ticket;
  /** States of the native blockers, as GitHub reported them with the issue. */
  readonly blockerStates: ReadonlyMap<string, TicketState>;
}

interface GhIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: string;
  readonly url: string;
  readonly labels: readonly { readonly name: string }[];
  readonly blockedBy?: {
    readonly nodes: readonly { readonly number: number; readonly state: string; readonly url: string }[];
    readonly totalCount: number;
  };
}

interface RestIssue {
  readonly number: number;
  readonly state: string;
  readonly html_url: string;
}

interface GhPullRequest {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly headRefName: string;
  readonly baseRefName: string;
}

interface RestPullRequest {
  readonly number: number;
  readonly html_url: string;
  readonly title: string;
  readonly head: { readonly ref: string };
  readonly base: { readonly ref: string };
}

/** gh issue view also answers for pull requests; those are never Tickets. */
function isPullRequest(issue: GhIssue): boolean {
  return /\/pull\/\d+$/.test(issue.url);
}

function toState(state: string): TicketState {
  return state.toLowerCase() === "open" ? "open" : "closed";
}

function issueNumber(id: string): string {
  if (!/^\d+$/.test(id)) throw new Error(`Not a Ticket id in this repo: ${id}`);
  return id;
}
