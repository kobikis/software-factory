import { afterEach, describe, expect, it } from "vitest";
import { startFakeGitHub } from "../fake-github.ts";
import { startGateway } from "../gateway/gateway.ts";
import { NotConnectedError } from "./connectors.ts";
import { demoGitHub, GITHUB_PR_FILES_MAX, GITHUB_READ_BODY_CUT, GITHUB_COMMENT_MAX, GITHUB_COMMENTS_MAX, GITHUB_FILE_TEXT_MAX, GITHUB_FOLDER_MAX, NO_GITHUB } from "./github-connector.ts";
import { GatewayGitHub, GitHubRefusedError, githubReadOnlyFetch, type GitHubFetchFn } from "./github-gateway-connector.ts";

// The Assistant's GitHub connector, reached only through its Assistant
// gateway (which holds the token), against the fake GitHub on loopback.

const KEY = "gateway-key-k1-0123456789";
const token = (marker = "") => ["github_pat_", `PLANTED${marker}0123456789abcdef`].join("");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function connector(options: { token?: string; events?: string[] } = {}) {
  const fake = await startFakeGitHub();
  closers.push(() => fake.close());
  const gateway = await startGateway({ key: KEY, github: { token: options.token ?? token(), apiBase: fake.url } });
  closers.push(() => gateway.close());
  const url = `http://127.0.0.1:${gateway.port}`;
  const github = new GatewayGitHub({
    key: KEY,
    gatewayUrl: url,
    fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, url),
    onRefused: () => options.events?.push("refused"),
    onGatewayDown: () => options.events?.push("down"),
  });
  return { github, fake, url };
}

describe("the Assistant's GitHub connector, through its gateway", () => {
  it("finds the open PRs on a repo with GitHub's issue search, newest first", async () => {
    const { github, fake } = await connector();

    const hits = await github.search({ text: "repo:octo-org/widgets", kind: "pr", state: "open" });

    expect(hits).toEqual([
      {
        repo: "octo-org/widgets",
        number: 14,
        kind: "pr",
        title: "Fix the crash on empty input",
        state: "open",
        author: "sam",
        updatedAt: "2026-12-05T08:30:00Z",
        link: "https://github.com/octo-org/widgets/pull/14",
        labels: [],
        comments: 1,
      },
      {
        repo: "octo-org/widgets",
        number: 15,
        kind: "pr",
        title: "Add a dark theme",
        state: "open",
        author: "lee",
        updatedAt: "2026-12-03T16:00:00Z",
        link: "https://github.com/octo-org/widgets/pull/15",
        labels: ["ui"],
        comments: 0,
        draft: true,
      },
    ]);
    expect(fake.github.requests()).toEqual([{ method: "GET", path: "/search/issues" }]);
  });

  it("searches issues and PRs both when the query names neither, as GitHub wants one of them per search", async () => {
    const { github, fake } = await connector();

    const hits = await github.search({ text: "crash", limit: 5 });

    expect(hits.map((hit) => `${hit.kind} ${hit.repo}#${hit.number}`)).toEqual(["pr octo-org/widgets#14", "issue octo-org/widgets#12"]);
    expect(fake.github.requests()).toHaveLength(2);
  });

  it("passes on a query that already says issue or PR as it is", async () => {
    const { github, fake } = await connector();

    const hits = await github.search({ text: "is:issue author:dana" });

    expect(hits.map((hit) => hit.number)).toEqual([12, 3]);
    expect(fake.github.requests()).toHaveLength(1);
  });

  it("says GitHub refused the token, as not connected, and tells the Assistant", async () => {
    const events: string[] = [];
    const { github } = await connector({ token: token("refused"), events });

    const failure = await github.search({ text: "crash", kind: "issue" }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(GitHubRefusedError);
    expect(failure).toBeInstanceOf(NotConnectedError);
    expect((failure as Error).message).toBe(
      "GitHub refused the Assistant's token: it was revoked, has expired or was deleted. The owner can connect GitHub for the Assistant again on the factory's Connections page (Settings → Connections).",
    );
    expect(events).toEqual(["refused"]);
  });

  it("says the gateway is down when it doesn't answer, and never reaches GitHub another way", async () => {
    const events: string[] = [];
    const github = new GatewayGitHub({ key: KEY, gatewayUrl: "http://127.0.0.1:1", fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, "http://127.0.0.1:1"), onGatewayDown: () => events.push("down") });

    const failure = await github.search({ text: "crash", kind: "issue" }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(NotConnectedError);
    expect((failure as Error).message).toContain("The Assistant gateway isn't answering, so it can't reach GitHub right now.");
    expect(events).toEqual(["down"]);
  });

  it("can only GET GitHub paths on its gateway: anything else is refused before it leaves the process", async () => {
    const seen: string[] = [];
    const fetch = githubReadOnlyFetch(async (url, init) => {
      seen.push(`${init?.method ?? "GET"} ${url}`);
      return new Response("{}");
    }, "http://127.0.0.1:4100");

    await expect(fetch("http://127.0.0.1:4100/github/repos/o/r/issues", { method: "POST", body: "{}" })).rejects.toThrow("only read");
    await expect(fetch("http://127.0.0.1:4100/google/gmail/v1/users/me/messages")).rejects.toThrow("only read");
    await expect(fetch("https://api.github.com/search/issues?q=x")).rejects.toThrow("only read");
    await fetch("http://127.0.0.1:4100/github/search/issues?q=x");
    expect(seen).toEqual(["GET http://127.0.0.1:4100/github/search/issues?q=x"]);
  });

  it("without a GitHub token, says GitHub isn't connected rather than finding nothing", async () => {
    await expect(NO_GITHUB.search({ text: "crash" })).rejects.toThrow(
      "GitHub isn't connected, so I can't search issues and pull requests. The owner can connect GitHub for the Assistant on the factory's Connections page (Settings → Connections).",
    );
    await expect(NO_GITHUB.read({ repo: "octo-org/widgets", number: 12 })).rejects.toThrow("GitHub isn't connected, so I can't read issues and pull requests.");
    await expect(NO_GITHUB.file({ repo: "octo-org/widgets" })).rejects.toThrow("GitHub isn't connected, so I can't read files.");
    await expect(NO_GITHUB.ci({ repo: "octo-org/widgets" })).rejects.toThrow("GitHub isn't connected, so I can't read CI status.");
    for (const failure of [NO_GITHUB.read({ repo: "o/r", number: 1 }), NO_GITHUB.file({ repo: "o/r" }), NO_GITHUB.ci({ repo: "o/r" })]) {
      await expect(failure).rejects.toBeInstanceOf(NotConnectedError);
    }
  });

  it("says the gateway is down for a read, a file and CI too", async () => {
    const github = new GatewayGitHub({ key: KEY, gatewayUrl: "http://127.0.0.1:1", fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, "http://127.0.0.1:1") });

    for (const failure of [github.read({ repo: "o/r", number: 1 }), github.file({ repo: "o/r" }), github.ci({ repo: "o/r" })]) {
      await expect(failure).rejects.toThrow("The Assistant gateway isn't answering, so it can't reach GitHub right now.");
    }
  });
});

describe("github_read, through the gateway", () => {
  it("reads an issue: its title, state, author, body and comments", async () => {
    const { github, fake } = await connector();

    const issue = await github.read({ repo: "octo-org/widgets", number: 12 });

    expect(issue).toEqual({
      repo: "octo-org/widgets",
      number: 12,
      kind: "issue",
      title: "Widgets crash on empty input",
      state: "open",
      author: "dana",
      createdAt: "2026-12-01T08:00:00Z",
      updatedAt: "2026-12-04T09:00:00Z",
      link: "https://github.com/octo-org/widgets/issues/12",
      labels: ["bug"],
      body: 'Calling widget("") throws a TypeError.',
      commentCount: 3,
      comments: [
        { author: "sam", createdAt: "2026-12-02T09:00:00Z", body: "I can reproduce it on main." },
        { author: "dana", createdAt: "2026-12-03T09:00:00Z", body: "It started after the list rewrite." },
        { author: "sam", createdAt: "2026-12-04T09:00:00Z", body: "Fix in #14." },
      ],
    });
    expect(fake.github.requests()).toEqual([
      { method: "GET", path: "/repos/octo-org/widgets/issues/12" },
      { method: "GET", path: "/repos/octo-org/widgets/issues/12/comments" },
    ]);
  });

  it("reads a pull request with its branch, reviews and a summary of its checks naming each failed one", async () => {
    const { github } = await connector();

    const pr = await github.read({ repo: "octo-org/widgets", number: 14 });

    expect(pr).toMatchObject({
      kind: "pr",
      title: "Fix the crash on empty input",
      state: "open",
      author: "sam",
      body: "Returns an empty widget for empty input. Fixes #12.",
      draft: false,
      merged: false,
      head: "fix-empty-input",
      base: "main",
      commentCount: 1,
      comments: [{ author: "dana", body: "Thanks! The tests fail though." }],
      reviews: [
        { author: "lee", state: "changes_requested", submittedAt: "2026-12-04T12:00:00Z", body: "Please add a test for whitespace." },
        { author: "dana", state: "commented", submittedAt: "2026-12-05T08:00:00Z", body: "" },
      ],
      checks: {
        result: "failure",
        total: 4,
        passed: 2,
        failed: 2,
        pending: 0,
        failures: [
          { name: "test", conclusion: "failure", link: "https://github.com/octo-org/widgets/runs/202" },
          { name: "lint", conclusion: "timed_out", link: "https://github.com/octo-org/widgets/runs/203" },
        ],
      },
    });
  });

  it("names a pull request's changed files, and how many it changes", async () => {
    const { github, fake } = await connector();

    const pr = await github.read({ repo: "octo-org/widgets", number: 14 });

    expect(pr).toMatchObject({ changedFiles: 2, files: ["src/index.ts", "test/index.test.ts"] });
    expect(fake.github.requests()).toContainEqual({ method: "GET", path: "/repos/octo-org/widgets/pulls/14/files" });
  });

  it("names at most GITHUB_PR_FILES_MAX of a pull request's changed files", async () => {
    const names = Array.from({ length: GITHUB_PR_FILES_MAX + 20 }, (_, at) => ({ filename: `src/f${at}.ts` }));
    const github = new GatewayGitHub({
      key: KEY,
      gatewayUrl: "http://127.0.0.1:4100",
      fetch: async (url) => {
        const { pathname } = new URL(url);
        if (pathname.endsWith("/files")) return Response.json(names.slice(0, 100));
        if (pathname.endsWith("/reviews") || pathname.endsWith("/comments")) return Response.json([]);
        if (pathname.endsWith("/check-runs")) return Response.json({ check_runs: [] });
        if (pathname.includes("/pulls/")) return Response.json({ head: { sha: "a".repeat(40) }, changed_files: names.length });
        return Response.json({ number: 1, title: "Big", state: "open", user: { login: "a" }, pull_request: {}, comments: 0, labels: [] });
      },
    });

    const pr = await github.read({ repo: "o/r", number: 1 });

    expect(pr.changedFiles).toBe(GITHUB_PR_FILES_MAX + 20);
    expect(pr.files).toHaveLength(GITHUB_PR_FILES_MAX);
  });

  it("says a merged pull request is merged, and one whose checks are running is pending", async () => {
    const { github } = await connector();

    expect(await github.read({ repo: "octo-org/widgets", number: 9 })).toMatchObject({ state: "closed", merged: true, reviews: [{ author: "lee", state: "approved" }] });
    expect(await github.read({ repo: "octo-org/widgets", number: 15 })).toMatchObject({ draft: true, checks: { result: "pending", pending: 1 } });
  });

  it("keeps a pull request's reviews and comments when its token can't read check runs, and says so", async () => {
    const { github } = await connector({ token: token("nochecks") });

    const pr = await github.read({ repo: "octo-org/widgets", number: 14 });

    expect(pr.reviews).toHaveLength(2);
    expect(pr.checks).toEqual({ unreadable: "GitHub answered 403 to /repos/octo-org/widgets/commits/2222222222222222222222222222222222222222/check-runs: Resource not accessible by personal access token" });
  });

  it("bounds what it returns: a long body and long comments are cut, and only the latest comments are kept", async () => {
    const long = "word ".repeat(5_000);
    const comments = Array.from({ length: 45 }, (_, at) => ({ user: { login: `u${at}` }, created_at: `2026-12-01T00:${String(at).padStart(2, "0")}:00Z`, body: at === 44 ? long : `comment ${at}` }));
    const seen: string[] = [];
    const github = new GatewayGitHub({
      key: KEY,
      gatewayUrl: "http://127.0.0.1:4100",
      fetch: async (url) => {
        const { pathname, searchParams } = new URL(url);
        seen.push(`${pathname}?${searchParams}`);
        if (pathname.endsWith("/comments")) {
          const perPage = Number(searchParams.get("per_page"));
          const at = Number(searchParams.get("page"));
          return Response.json(comments.slice((at - 1) * perPage, at * perPage));
        }
        return Response.json({ number: 1, title: "Long", state: "open", user: { login: "a" }, html_url: "https://github.com/o/r/issues/1", body: long, comments: 45, labels: [] });
      },
    });

    const issue = await github.read({ repo: "o/r", number: 1 });

    expect(issue.body).toHaveLength(GITHUB_READ_BODY_CUT + 1);
    expect(issue.body.endsWith("…")).toBe(true);
    expect(issue.bodyTruncated).toBe(true);
    expect(issue.commentCount).toBe(45);
    expect(issue.comments.map((comment) => comment.author)).toEqual(Array.from({ length: GITHUB_COMMENTS_MAX }, (_, at) => `u${45 - GITHUB_COMMENTS_MAX + at}`));
    expect(issue.comments.at(-1)).toMatchObject({ truncated: true });
    expect(issue.comments.at(-1)!.body).toHaveLength(GITHUB_COMMENT_MAX + 1);
    expect(JSON.stringify(issue).length).toBeLessThan(GITHUB_READ_BODY_CUT + GITHUB_COMMENTS_MAX * (GITHUB_COMMENT_MAX + 200) + 2_000);
  });

  it("refuses a repo that isn't owner/name or a number that isn't one, before asking GitHub", async () => {
    const { github, fake } = await connector();

    await expect(github.read({ repo: "widgets", number: 12 })).rejects.toThrow('"widgets" isn\'t a GitHub repo: give it as owner/name.');
    await expect(github.read({ repo: "octo-org/widgets", number: 0 })).rejects.toThrow("0 isn't an issue or pull request number.");
    expect(fake.github.requests()).toEqual([]);
  });

  it("says plainly when there is no such issue", async () => {
    const { github } = await connector();

    await expect(github.read({ repo: "octo-org/widgets", number: 999 })).rejects.toThrow("GitHub answered 404 to /repos/octo-org/widgets/issues/999: Not Found");
  });
});

describe("github_file, through the gateway", () => {
  it("reads a text file on the default branch", async () => {
    const { github, fake } = await connector();

    expect(await github.file({ repo: "octo-org/widgets", path: "README.md" })).toEqual({
      kind: "file",
      repo: "octo-org/widgets",
      path: "README.md",
      size: 39,
      text: "# Widgets\n\nSmall widgets for big jobs.\n",
      truncated: false,
      link: "https://github.com/octo-org/widgets/blob/main/README.md",
    });
    expect(fake.github.requests()).toEqual([{ method: "GET", path: "/repos/octo-org/widgets/contents/README.md" }]);
  });

  it("reads the same file at a named ref", async () => {
    const { github } = await connector();

    const file = await github.file({ repo: "octo-org/widgets", path: "/src/index.ts", ref: "fix-empty-input" });

    expect(file).toMatchObject({ kind: "file", path: "src/index.ts", ref: "fix-empty-input", text: expect.stringContaining('if (input === "") return "";') });
  });

  it("reads a file whose name has a space", async () => {
    const { github } = await connector();

    expect(await github.file({ repo: "octo-org/widgets", path: "src/widget list.ts" })).toMatchObject({ kind: "file", text: "export const list = [];\n" });
  });

  it("lists a folder, and the top folder when no path is given", async () => {
    const { github } = await connector();

    expect(await github.file({ repo: "octo-org/widgets", path: "src" })).toEqual({
      kind: "folder",
      repo: "octo-org/widgets",
      path: "src",
      entries: [
        { name: "index.ts", path: "src/index.ts", type: "file", size: 80 },
        { name: "widget list.ts", path: "src/widget list.ts", type: "file", size: 24 },
      ],
      truncated: false,
    });
    const top = await github.file({ repo: "octo-org/widgets" });
    expect(top).toMatchObject({ kind: "folder", path: "" });
    expect((top as { readonly entries: readonly { name: string; type: string }[] }).entries.map((entry) => `${entry.type} ${entry.name}`)).toEqual(["dir assets", "dir docs", "file README.md", "dir src"]);
  });

  it("refuses a binary file rather than handing the model its bytes", async () => {
    const { github } = await connector();

    await expect(github.file({ repo: "octo-org/widgets", path: "assets/logo.png" })).rejects.toThrow("octo-org/widgets:assets/logo.png is a binary file, so I can't read it as text.");
  });

  it("refuses a file larger than GitHub sends this way, and cuts a long text file at its cap", async () => {
    const { github } = await connector();

    await expect(github.file({ repo: "octo-org/widgets", path: "docs/huge.log" })).rejects.toThrow(
      "octo-org/widgets:docs/huge.log is too large to read (5000000 bytes; I read files up to 1000000 bytes).",
    );
    const long = await github.file({ repo: "octo-org/widgets", path: "docs/notes.txt" });
    expect(long).toMatchObject({ kind: "file", size: 150_000, truncated: true });
    expect((long as { text: string }).text).toHaveLength(GITHUB_FILE_TEXT_MAX + 1);
  });

  it("refuses a path that climbs out, and says plainly when there's no such file or ref", async () => {
    const { github, fake } = await connector();

    await expect(github.file({ repo: "octo-org/widgets", path: "src/../../secrets" })).rejects.toThrow('"src/../../secrets" isn\'t a path in the repo.');
    expect(fake.github.requests()).toEqual([]);
    await expect(github.file({ repo: "octo-org/widgets", path: "nope.md" })).rejects.toThrow("GitHub answered 404 to /repos/octo-org/widgets/contents/nope.md: Not Found");
    await expect(github.file({ repo: "octo-org/widgets", path: "README.md", ref: "no-such-branch" })).rejects.toThrow("No commit found for the ref no-such-branch");
  });

  it("lists at most GITHUB_FOLDER_MAX entries of a huge folder", async () => {
    const entries = Array.from({ length: GITHUB_FOLDER_MAX + 5 }, (_, at) => ({ type: "file", name: `f${at}`, path: `big/f${at}`, size: 1 }));
    const github = new GatewayGitHub({ key: KEY, gatewayUrl: "http://127.0.0.1:4100", fetch: async () => Response.json(entries) });

    const folder = await github.file({ repo: "o/r", path: "big" });

    expect(folder).toMatchObject({ kind: "folder", truncated: true });
    expect((folder as { readonly entries: readonly unknown[] }).entries).toHaveLength(GITHUB_FOLDER_MAX);
  });
});

describe("github_ci, through the gateway", () => {
  const FIX = "2".repeat(40);

  it("reports a pull request's check runs and workflow runs: failed overall, naming each failed one with its link", async () => {
    const { github, fake } = await connector();

    expect(await github.ci({ repo: "octo-org/widgets", pr: 14 })).toEqual({
      repo: "octo-org/widgets",
      target: "PR #14",
      sha: FIX,
      result: "failure",
      checkRuns: {
        result: "failure",
        total: 4,
        passed: 2,
        failed: 2,
        pending: 0,
        failures: [
          { name: "test", conclusion: "failure", link: "https://github.com/octo-org/widgets/runs/202" },
          { name: "lint", conclusion: "timed_out", link: "https://github.com/octo-org/widgets/runs/203" },
        ],
      },
      workflowRuns: {
        result: "failure",
        total: 2,
        passed: 1,
        failed: 1,
        pending: 0,
        failures: [{ name: "CI", conclusion: "failure", link: "https://github.com/octo-org/widgets/actions/runs/902" }],
      },
      // Commit statuses (from services that don't make check runs): an error counts as failed.
      statuses: {
        result: "failure",
        total: 2,
        passed: 1,
        failed: 1,
        pending: 0,
        failures: [{ name: "ci/coverage", conclusion: "error", link: "https://ci.example.com/coverage/2" }],
      },
    });
    // The PR's head first, then its check runs, workflow runs and commit statuses side by side.
    const [first, ...all] = fake.github.requests().map((request) => request.path);
    expect(first).toBe("/repos/octo-org/widgets/pulls/14");
    expect(all.toSorted()).toEqual([
      "/repos/octo-org/widgets/actions/runs",
      `/repos/octo-org/widgets/commits/${FIX}/check-runs`,
      `/repos/octo-org/widgets/commits/${FIX}/status`,
    ]);
  });

  it("reports a branch, by its latest commit, and the default branch when none is named", async () => {
    const { github, fake } = await connector();

    expect(await github.ci({ repo: "octo-org/widgets", ref: "fix-empty-input" })).toMatchObject({ target: "fix-empty-input", sha: FIX, result: "failure" });
    expect(fake.github.requests()[0]).toEqual({ method: "GET", path: "/repos/octo-org/widgets/commits" });
    expect(await github.ci({ repo: "octo-org/widgets" })).toMatchObject({ target: "the default branch", sha: "1".repeat(40), result: "success", checkRuns: { passed: 2, failures: [] } });
  });

  it("says pending while something still runs, and none when a commit has no CI", async () => {
    const { github } = await connector();

    expect(await github.ci({ repo: "octo-org/widgets", ref: "dark-theme" })).toMatchObject({
      result: "pending",
      checkRuns: { pending: 1 },
      workflowRuns: { pending: 1 },
      statuses: { result: "pending", pending: 1 },
    });
    expect(await github.ci({ repo: "octo-org/gadgets" })).toMatchObject({
      result: "none",
      checkRuns: { result: "none", total: 0 },
      workflowRuns: { result: "none", total: 0 },
      statuses: { result: "none", total: 0 },
    });
  });

  it("goes on with what it can read when the token can't read Actions, and says so", async () => {
    const { github } = await connector({ token: token("noactions") });

    const report = await github.ci({ repo: "octo-org/widgets", pr: 14 });

    expect(report).toMatchObject({ result: "failure", checkRuns: { failed: 2 } });
    expect(report.workflowRuns).toEqual({ unreadable: "GitHub answered 403 to /repos/octo-org/widgets/actions/runs: Resource not accessible by personal access token" });
  });

  it("goes on with check runs and workflow runs when the token can't read commit statuses, and says so", async () => {
    const { github } = await connector({ token: token("nostatuses") });

    const report = await github.ci({ repo: "octo-org/widgets", pr: 14 });

    expect(report).toMatchObject({ result: "failure", checkRuns: { failed: 2 }, workflowRuns: { failed: 1 } });
    expect(report.statuses).toEqual({
      unreadable: `GitHub answered 403 to /repos/octo-org/widgets/commits/${FIX}/status: Resource not accessible by personal access token`,
    });
  });

  it("says plainly when there's no such branch or pull request, and refuses to be given both", async () => {
    const { github } = await connector();

    await expect(github.ci({ repo: "octo-org/widgets", ref: "nope" })).rejects.toThrow("GitHub answered 404 to /repos/octo-org/widgets/commits: No commit found for SHA: nope");
    await expect(github.ci({ repo: "octo-org/widgets", pr: 999 })).rejects.toThrow("GitHub answered 404 to /repos/octo-org/widgets/pulls/999: Not Found");
    await expect(github.ci({ repo: "octo-org/widgets", pr: 14, ref: "main" })).rejects.toThrow("Give a pull request or a ref, not both.");
  });
});

describe("the Assistant's GitHub connector, otherwise", () => {

  it("has made-up issues and PRs for the demo", async () => {
    const demo = demoGitHub();
    expect((await demo.read({ repo: "demo-org/demo", number: 7 })).title).toBe("Demo: fix the login page");
    expect(await demo.file({ repo: "demo-org/demo", path: "README.md" })).toMatchObject({ kind: "file", text: expect.stringContaining("Demo") });
    expect(await demo.ci({ repo: "demo-org/demo", pr: 7 })).toMatchObject({ result: "failure" });
  });

  it("has made-up issues and PRs to search for the demo", async () => {
    const hits = await demoGitHub().search({ text: "repo:demo-org/demo is:pr is:open" });

    expect(hits.map((hit) => hit.title)).toEqual(["Demo: fix the login page"]);
  });
});
