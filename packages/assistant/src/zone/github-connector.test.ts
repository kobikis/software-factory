import { afterEach, describe, expect, it } from "vitest";
import { startFakeGitHub } from "../fake-github.ts";
import { startGateway } from "../gateway/gateway.ts";
import { NotConnectedError } from "./connectors.ts";
import { demoGitHub, NO_GITHUB } from "./github-connector.ts";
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
  });

  it("has made-up issues and PRs for the demo", async () => {
    const hits = await demoGitHub().search({ text: "repo:demo-org/demo is:pr is:open" });

    expect(hits.map((hit) => hit.title)).toEqual(["Demo: fix the login page"]);
  });
});
