import { createHash } from "node:crypto";
import type { GhExec, GhResult } from "./gh.ts";

/**
 * An in-memory GitHub that answers the `gh` commands the GitHub tracker sends,
 * shaped like gh 2.95 output (checked against live calls; see the opt-in
 * contract test for the real thing). It is a test double, not a gh emulator:
 * anything it doesn't recognise fails loudly.
 */
export interface FakeGitHubOptions {
  /** "unavailable" mimics a GitHub (or gh) without native issue dependencies. */
  readonly dependencies?: "native" | "unavailable";
  /** How many blockers `--json blockedBy` returns before truncating. */
  readonly blockedByPageSize?: number;
  /**
   * The other repos on the same GitHub, by "owner/name": a command about one
   * of them goes to it, and an issue here can be blocked by an issue there.
   */
  readonly others?: (repo: string) => FakeGitHub | undefined;
}

interface FakeIssue {
  readonly number: number;
  title: string;
  body: string;
  labels: string[];
  state: "open" | "closed";
  /** Native blockers in this repo, by number. */
  blockedBy: number[];
  /** Native blockers in other repos, as `owner/name#n`. */
  crossRepoBlockedBy: string[];
  comments: { author: string; body: string }[];
}

interface FakePull {
  readonly number: number;
  title: string;
  body: string;
  readonly head: string;
  readonly base: string;
  state: "open" | "closed" | "merged";
  comments: string[];
  /** The head commit's sha, as `gh pr view --json headRefOid` gives it. */
  headRefOid: string;
  /** As `gh pr view --json statusCheckRollup` gives it: check runs and commit statuses mixed. */
  statusCheckRollup: Record<string, unknown>[];
  /** The REST pull request's size fields. */
  size: { additions: number; deletions: number; changed_files: number };
  /** The commit on the default branch it merged as, once merged (`gh pr view --json mergeCommit`). */
  mergeCommit?: string;
  /** As `gh pr view --json mergeStateStatus` gives it: BEHIND while main moved past it on a branch that requires it up to date. */
  mergeStateStatus: string;
  /** As `gh pr view --json reviewDecision` gives it: "" on a branch that needs no review. */
  reviewDecision: string;
}

/** A commit's Checks as the REST API gives them: its check runs and its commit statuses. */
export interface FakeCommitChecks {
  readonly checkRuns: readonly { name: string; status: string; conclusion: string | null; html_url: string }[];
  readonly statuses: readonly { context: string; state: string; target_url: string | null }[];
}

const LOGIN = "factory-bot";

export class FakeGitHub {
  readonly #repo: string;
  readonly #options: FakeGitHubOptions;
  readonly #issues = new Map<number, FakeIssue>();
  readonly #pulls = new Map<number, FakePull>();
  /** Files on the default branch: their content, by path. */
  readonly #files = new Map<string, string>();
  /** Pull requests GitHub refuses to merge, with why. */
  readonly #unmergeable = new Map<number, string>();
  /** Pull requests `gh pr update-branch` fails for, with why. */
  readonly #updateRefusals = new Map<number, string>();
  /** The Checks on each commit, by sha, as the REST API reports them. */
  readonly #commitChecks = new Map<string, FakeCommitChecks>();
  #nextNumber = 1;

  constructor(repo: string, options: FakeGitHubOptions = {}) {
    this.#repo = repo;
    this.#options = options;
  }

  /** Puts a file on the default branch. */
  addFile(path: string, content = ""): void {
    this.#files.set(path, content);
  }

  /** Makes GitHub refuse to merge the pull request, e.g. for a conflict. */
  refuseMerge(number: number, reason: string): void {
    this.#unmergeable.set(number, reason);
  }

  /**
   * Main moved past the pull request, and main requires branches up to date
   * before merging: GitHub reports it BEHIND and won't merge it until
   * `gh pr update-branch` brings it up to date.
   */
  fallBehind(number: number): void {
    const pull = this.#pulls.get(number);
    if (!pull) throw new Error(`No pull request #${number}`);
    pull.mergeStateStatus = "BEHIND";
  }

  /** The base branch's rules want an approving review, which the pull request doesn't have: gh won't merge it. */
  requireReview(number: number): void {
    const pull = this.#pulls.get(number);
    if (!pull) throw new Error(`No pull request #${number}`);
    pull.reviewDecision = "REVIEW_REQUIRED";
  }

  /** Makes `gh pr update-branch` fail for the pull request, e.g. for a merge conflict. */
  refuseUpdate(number: number, reason: string): void {
    this.#updateRefusals.set(number, reason);
  }

  /** Sets the Checks GitHub reports on the pull request's head commit. */
  setStatusCheckRollup(number: number, rollup: Record<string, unknown>[]): void {
    const pull = this.#pulls.get(number);
    if (!pull) throw new Error(`No pull request #${number}`);
    pull.statusCheckRollup = rollup;
  }

  /** Sets the check runs and commit statuses GitHub reports on a commit, such as a merge commit on main. */
  setCommitChecks(sha: string, checks: FakeCommitChecks): void {
    this.#commitChecks.set(sha, checks);
  }

  /** Moves the pull request's head to `sha`, as a push to its branch does once GitHub has taken it in. */
  setHead(number: number, sha: string): void {
    const pull = this.#pulls.get(number);
    if (!pull) throw new Error(`No pull request #${number}`);
    pull.headRefOid = sha;
  }

  /** Sets the size GitHub reports for the pull request. */
  setChangeSize(number: number, size: { additions: number; deletions: number; changed_files: number }): void {
    const pull = this.#pulls.get(number);
    if (!pull) throw new Error(`No pull request #${number}`);
    pull.size = size;
  }

  /** The stored pull request, for assertions about what reached GitHub. */
  pull(number: number): Readonly<FakePull> | undefined {
    return this.#pulls.get(number);
  }

  /** The stored issue, for assertions about what reached GitHub. */
  /** True if `repo` names this repo: GitHub's owner and repo names ignore case. */
  #isMine(repo: string | undefined): boolean {
    return repo !== undefined && repo.toLowerCase() === this.#repo.toLowerCase();
  }

  issue(number: number): Readonly<FakeIssue> | undefined {
    return this.#issues.get(number);
  }

  readonly gh: GhExec = async (args, options = {}) => {
    const command = parse(args);
    const [group, verb] = command.positional;
    const repo = group === "api" ? /^repos\/([^/]+\/[^/?]+)/.exec(command.positional[1] ?? "")?.[1] : command.flag("repo");
    const other = repo === undefined || this.#isMine(repo) ? undefined : this.#options.others?.(repo);
    if (other) return other.gh(args, options);
    if (group === "api") return this.#api(command, options.stdin ?? "");
    if (!this.#isMine(command.flag("repo"))) return fail(`unexpected repo in: gh ${args.join(" ")}`);
    if (group === "issue" && verb === "list") return this.#issueList(command);
    if (group === "issue" && verb === "view") return this.#issueView(command);
    if (group === "issue" && verb === "edit") return this.#issueEdit(command);
    if (group === "pr" && verb === "list") return this.#prList(command);
    if (group === "pr" && verb === "view") return this.#prView(command);
    if (group === "pr" && verb === "merge") return this.#prMerge(command);
    if (group === "pr" && verb === "update-branch") return this.#prUpdateBranch(command);
    if (group === "pr" && verb === "close") return this.#prClose(command);
    return fail(`FakeGitHub does not understand: gh ${args.join(" ")}`);
  };

  #issueList(command: Command): GhResult {
    const fields = jsonFields(command);
    const fieldError = this.#checkFields(fields);
    if (fieldError) return fieldError;
    const state = command.flag("state") ?? "open";
    const labels = command.flags("label");
    const issues = [...this.#issues.values()]
      .filter((issue) => state === "all" || issue.state === state)
      .filter((issue) => labels.every((label) => issue.labels.includes(label)))
      .sort((a, b) => b.number - a.number)
      .slice(0, Number(command.flag("limit") ?? 30));
    return ok(issues.map((issue) => this.#issueJson(issue, fields)));
  }

  #issueView(command: Command): GhResult {
    const number = Number(command.positional[2]);
    const fields = jsonFields(command);
    const fieldError = this.#checkFields(fields);
    if (fieldError) return fieldError;
    const issue = this.#issues.get(number);
    if (issue) return ok(this.#issueJson(issue, fields));
    const pull = this.#pulls.get(number);
    if (pull) {
      return ok(
        pick(
          {
            number,
            title: pull.title,
            body: "",
            state: "OPEN",
            labels: [],
            url: this.#url("pull", number),
            blockedBy: { nodes: [], totalCount: 0 },
            comments: [],
          },
          fields,
        ),
      );
    }
    return fail(
      `GraphQL: Could not resolve to an issue or pull request with the number of ${number}. (repository.issue)`,
    );
  }

  #issueEdit(command: Command): GhResult {
    const issue = this.#issues.get(Number(command.positional[2]));
    if (!issue) return fail("GraphQL: Could not resolve to an issue or pull request");
    for (const value of command.flags("add-blocked-by")) {
      if (this.#options.dependencies === "unavailable") {
        return fail("GraphQL: Issue dependencies are not available for this repository (addBlockedBy)");
      }
      for (const reference of value.split(",")) {
        // By number in this repo, or by URL, which may be another repo's issue.
        const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(reference);
        const repo = url?.[1] ?? this.#repo;
        const blocker = Number(url?.[2] ?? reference);
        const github = this.#isMine(repo) ? this : this.#options.others?.(repo);
        if (github === undefined || !github.#issues.has(blocker)) return fail(`GraphQL: Could not resolve to an issue with the number of ${blocker}`);
        if (github === this) {
          if (!issue.blockedBy.includes(blocker)) issue.blockedBy.push(blocker);
        } else if (!issue.crossRepoBlockedBy.includes(`${repo}#${blocker}`)) {
          issue.crossRepoBlockedBy.push(`${repo}#${blocker}`);
        }
      }
    }
    return ok(this.#url("issues", issue.number), false);
  }

  #prList(command: Command): GhResult {
    const state = command.flag("state") ?? "open";
    const pulls = [...this.#pulls.values()]
      .filter((pull) => state === "all" || pull.state === state)
      .filter((pull) => pull.head === command.flag("head") && pull.base === command.flag("base"));
    return ok(pulls.map((pull) => pick(this.#pullJson(pull), jsonFields(command))));
  }

  #prView(command: Command): GhResult {
    const pull = this.#pulls.get(Number(command.positional[2]));
    if (!pull) return fail("GraphQL: Could not resolve to a PullRequest with the number of 0. (repository.pullRequest)");
    return ok(pick(this.#pullJson(pull), jsonFields(command)));
  }

  #prMerge(command: Command): GhResult {
    const number = Number(command.positional[2]);
    const pull = this.#pulls.get(number);
    if (!pull) return fail("GraphQL: Could not resolve to a PullRequest with the number of 0. (repository.pullRequest)");
    if (pull.state === "merged") return fail(`X Pull request ${this.#repo}#${number} was already merged`);
    if (pull.state === "closed") return fail(`X Pull request ${this.#repo}#${number} is closed`);
    const matching = command.flag("match-head-commit");
    if (matching !== undefined && matching !== pull.headRefOid) return fail("GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)");
    const refusal = this.#unmergeable.get(number);
    if (refusal !== undefined) return fail(`X Pull request ${this.#repo}#${number} is not mergeable: ${refusal}`);
    if (pull.reviewDecision === "REVIEW_REQUIRED") {
      return fail(`X Pull request ${this.#repo}#${number} is not mergeable: the base branch policy prohibits the merge.`);
    }
    if (pull.mergeStateStatus === "BEHIND") {
      return fail(`X Pull request ${this.#repo}#${number} is not mergeable: the head branch is not up to date with the base branch.`);
    }
    pull.state = "merged";
    pull.mergeCommit = createHash("sha1").update(`${this.#repo}#${number} merged`).digest("hex");
    return ok(`✓ Merged pull request ${this.#repo}#${number}`, false);
  }

  /** Merges the base branch into the pull request's branch: a new head commit, no longer behind. */
  #prUpdateBranch(command: Command): GhResult {
    const number = Number(command.positional[2]);
    const pull = this.#pulls.get(number);
    if (!pull) return fail("GraphQL: Could not resolve to a PullRequest with the number of 0. (repository.pullRequest)");
    const refusal = this.#updateRefusals.get(number);
    if (refusal !== undefined) return fail(`X Cannot update PR branch due to conflicts: ${refusal}`);
    pull.headRefOid = createHash("sha1").update(`${pull.headRefOid} updated`).digest("hex");
    pull.mergeStateStatus = "CLEAN";
    return ok(`✓ PR branch updated`, false);
  }

  #prClose(command: Command): GhResult {
    const number = Number(command.positional[2]);
    const pull = this.#pulls.get(number);
    if (!pull) return fail("GraphQL: Could not resolve to a PullRequest with the number of 0. (repository.pullRequest)");
    if (pull.state !== "open") return fail(`! Pull request ${this.#repo}#${number} is already ${pull.state}`);
    const comment = command.flag("comment");
    if (comment !== undefined) pull.comments.push(comment);
    pull.state = "closed";
    return ok(`✓ Closed pull request ${this.#repo}#${number}`, false);
  }

  #api(command: Command, stdin: string): GhResult {
    const path = command.positional[1] ?? "";
    const method = command.flag("method") ?? "GET";
    const input = stdin ? (JSON.parse(stdin) as Record<string, unknown>) : {};
    if (method === "GET" && path.toLowerCase() === `repos/${this.#repo}`.toLowerCase()) {
      return ok({ full_name: this.#repo, default_branch: "main" });
    }
    const prefix = `repos/${this.#repo}/`;
    if (!path.toLowerCase().startsWith(prefix.toLowerCase())) return fail(`unexpected api path ${path}`);
    const route = path.slice(prefix.length).split("/");

    if (method === "GET" && route[0] === "git" && route[1] === "trees" && route.slice(2).join("/") === "main?recursive=1") {
      // The default branch's whole tree, each file with git's blob id of its content.
      const tree = [...this.#files].map(([file, content]) => ({ path: file, mode: "100644", type: "blob", sha: gitBlobId(content) }));
      return ok({ sha: "fake-tree", tree, truncated: false });
    }
    if (method === "GET" && route[0] === "contents") {
      const file = route.slice(1).map(decodeURIComponent).join("/");
      if (!this.#files.has(file)) return fail("gh: Not Found (HTTP 404)");
      // Like GitHub, a file over 1 MB has no content in JSON; it comes raw when asked for so.
      if (command.flag("H") === "Accept: application/vnd.github.raw+json") return { code: 0, stdout: this.#files.get(file)!, stderr: "" };
      if (Buffer.byteLength(this.#files.get(file)!) > 1_000_000) return ok({ type: "file", path: file, name: file.split("/").at(-1), encoding: "none", content: "" });
      // Like GitHub, the content comes base64-encoded with a line break every 60 characters.
      const content = Buffer.from(this.#files.get(file)!, "utf8").toString("base64").replace(/.{60}/g, "$&\n");
      return ok({ type: "file", path: file, name: file.split("/").at(-1), encoding: "base64", content });
    }
    if (method === "POST" && route.length === 1 && route[0] === "issues") {
      const issue: FakeIssue = {
        number: this.#nextNumber++,
        title: String(input.title),
        body: String(input.body ?? ""),
        labels: [...new Set((input.labels as string[] | undefined) ?? [])],
        state: "open",
        blockedBy: [],
        crossRepoBlockedBy: [],
        comments: [],
      };
      this.#issues.set(issue.number, issue);
      return ok(this.#restIssue(issue));
    }
    if (method === "POST" && route.length === 1 && route[0] === "pulls") {
      const head = String(input.head);
      const base = String(input.base);
      if ([...this.#pulls.values()].some((pull) => pull.state === "open" && pull.head === head && pull.base === base)) {
        return fail(`gh: Validation Failed: A pull request already exists for ${head}. (HTTP 422)`);
      }
      const pull: FakePull = {
        number: this.#nextNumber++,
        title: String(input.title),
        body: String(input.body ?? ""),
        head,
        base,
        state: "open",
        comments: [],
        headRefOid: "0".repeat(40),
        mergeStateStatus: "CLEAN",
        reviewDecision: "",
        statusCheckRollup: [],
        size: { additions: 0, deletions: 0, changed_files: 0 },
      };
      this.#pulls.set(pull.number, pull);
      return ok({
        number: pull.number,
        html_url: this.#url("pull", pull.number),
        title: pull.title,
        head: { ref: head },
        base: { ref: base },
        state: "open",
      });
    }

    if (method === "GET" && route[0] === "commits" && route.length === 3) {
      const checks = this.#commitChecks.get(route[1]!) ?? { checkRuns: [], statuses: [] };
      if (route[2] === "check-runs?per_page=100") return ok({ total_count: checks.checkRuns.length, check_runs: checks.checkRuns });
      if (route[2] === "status") return ok({ sha: route[1], state: "pending", statuses: checks.statuses });
    }
    if (method === "PATCH" && route.length === 2 && route[0] === "pulls") {
      const pull = this.#pulls.get(Number(route[1]));
      if (!pull) return fail("gh: Not Found (HTTP 404)");
      if (typeof input.title === "string") pull.title = input.title;
      if (typeof input.body === "string") pull.body = input.body;
      return ok({ number: pull.number, html_url: this.#url("pull", pull.number), title: pull.title });
    }
    if (method === "GET" && route.length === 2 && route[0] === "pulls") {
      const pull = this.#pulls.get(Number(route[1]));
      if (!pull) return fail("gh: Not Found (HTTP 404)");
      return ok({ number: pull.number, html_url: this.#url("pull", pull.number), state: pull.state === "open" ? "open" : "closed", ...pull.size });
    }

    const issue = route[0] === "issues" ? this.#issues.get(Number(route[1])) : undefined;
    if (!issue) return fail("gh: Not Found (HTTP 404)");
    const rest = route.slice(2).join("/");

    if (method === "PATCH" && rest === "") {
      if (input.state === "open" || input.state === "closed") issue.state = input.state;
      if (typeof input.body === "string") issue.body = input.body;
      if (typeof input.title === "string") issue.title = input.title;
      return ok(this.#restIssue(issue));
    }
    if (method === "POST" && rest === "labels") {
      issue.labels = [...new Set([...issue.labels, ...(input.labels as string[])])];
      return ok(issue.labels.map((name) => ({ name })));
    }
    if (method === "DELETE" && route[2] === "labels" && route.length === 4) {
      const name = decodeURIComponent(route[3] ?? "");
      if (!issue.labels.includes(name)) return fail("gh: Label does not exist (HTTP 404)");
      issue.labels = issue.labels.filter((label) => label !== name);
      return ok(issue.labels.map((label) => ({ name: label })));
    }
    if (method === "POST" && rest === "comments") {
      issue.comments.push({ author: LOGIN, body: String(input.body) });
      return ok({ body: input.body, user: { login: LOGIN } });
    }
    if (method === "GET" && rest === "comments") {
      return ok(pages(issue.comments.map((comment) => ({ body: comment.body, user: { login: comment.author } }))));
    }
    if (method === "GET" && rest === "dependencies/blocked_by") {
      if (this.#options.dependencies === "unavailable") return fail("gh: Not Found (HTTP 404)");
      return ok(pages(this.#blockers(issue).flatMap(({ github, blocker }) => (blocker === undefined ? [] : [github.#restIssue(blocker)]))));
    }
    return fail(`FakeGitHub does not understand: ${method} ${path}`);
  }

  #checkFields(fields: readonly string[]): GhResult | undefined {
    if (this.#options.dependencies === "unavailable" && fields.includes("blockedBy")) {
      return fail('Unknown JSON field: "blockedBy"\nAvailable fields:\n  assignees\n  body\n  ...');
    }
    return undefined;
  }

  #issueJson(issue: FakeIssue, fields: readonly string[]): Record<string, unknown> {
    const pageSize = this.#options.blockedByPageSize ?? 100;
    return pick(
      {
        number: issue.number,
        title: issue.title,
        body: issue.body,
        state: issue.state.toUpperCase(),
        url: this.#url("issues", issue.number),
        labels: issue.labels.map((name) => ({ id: `LA_${name}`, name, description: "", color: "ededed" })),
        blockedBy: {
          nodes: this.#blockers(issue)
            .slice(0, pageSize)
            .map(({ github, number, blocker }) => ({
              id: `I_${number}`,
              number,
              state: blocker?.state.toUpperCase(),
              title: blocker?.title,
              url: github.#url("issues", number),
            })),
          totalCount: issue.blockedBy.length + issue.crossRepoBlockedBy.length,
        },
        comments: issue.comments.map((comment) => ({
          id: "IC_x",
          author: { login: comment.author },
          authorAssociation: "OWNER",
          body: comment.body,
        })),
      },
      fields,
    );
  }

  /** The issue's native blockers, this repo's first, each with the GitHub that holds it. */
  #blockers(issue: FakeIssue): { github: FakeGitHub; number: number; blocker: FakeIssue | undefined }[] {
    const here = issue.blockedBy.map((number) => ({ github: this as FakeGitHub, number, blocker: this.#issues.get(number) }));
    const elsewhere = issue.crossRepoBlockedBy.flatMap((id) => {
      const at = id.lastIndexOf("#");
      const github = this.#options.others?.(id.slice(0, at));
      const number = Number(id.slice(at + 1));
      return github === undefined ? [] : [{ github, number, blocker: github.#issues.get(number) }];
    });
    return [...here, ...elsewhere];
  }

  #restIssue(issue: FakeIssue): Record<string, unknown> {
    return {
      id: 6_000_000_000 + issue.number,
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      labels: issue.labels.map((name) => ({ name })),
      html_url: this.#url("issues", issue.number),
    };
  }

  #pullJson(pull: FakePull): Record<string, unknown> {
    return {
      number: pull.number,
      url: this.#url("pull", pull.number),
      title: pull.title,
      headRefName: pull.head,
      baseRefName: pull.base,
      state: pull.state.toUpperCase(),
      headRefOid: pull.headRefOid,
      statusCheckRollup: pull.statusCheckRollup,
      mergeCommit: pull.mergeCommit === undefined ? null : { oid: pull.mergeCommit },
      mergeStateStatus: pull.mergeStateStatus,
      reviewDecision: pull.reviewDecision,
    };
  }

  #url(kind: "issues" | "pull", number: number): string {
    return `https://github.com/${this.#repo}/${kind}/${number}`;
  }
}

interface Command {
  readonly positional: readonly string[];
  flag(name: string): string | undefined;
  flags(name: string): readonly string[];
}

const ALIASES: Record<string, string> = { R: "repo", X: "method", L: "limit", s: "state", l: "label" };
const BOOLEAN_FLAGS = new Set(["paginate", "slurp"]);

function parse(args: readonly string[]): Command {
  const positional: string[] = [];
  const values = new Map<string, string[]>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const raw = arg.replace(/^-+/, "");
    const name = ALIASES[raw] ?? raw;
    const value = BOOLEAN_FLAGS.has(name) ? "true" : (args[++i] ?? "");
    values.set(name, [...(values.get(name) ?? []), value]);
  }
  return {
    positional,
    flag: (name) => values.get(name)?.at(-1),
    flags: (name) => values.get(name) ?? [],
  };
}

function jsonFields(command: Command): string[] {
  return (command.flag("json") ?? "").split(",").filter(Boolean);
}

function pick(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((field) => [field, source[field]]));
}

/** `gh api --paginate --slurp` output: an array of pages. */
function pages(items: readonly unknown[]): unknown[][] {
  return [[...items]];
}

/** git's blob id of `content` (`git hash-object`). */
function gitBlobId(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function ok(value: unknown, json = true): GhResult {
  return { code: 0, stdout: json ? JSON.stringify(value) : `${String(value)}\n`, stderr: "" };
}

function fail(stderr: string): GhResult {
  return { code: 1, stdout: "", stderr: `${stderr}\n` };
}
