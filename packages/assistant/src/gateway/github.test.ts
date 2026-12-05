import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { GATEWAY_REFUSAL_HEADER, type GatewayConfig } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";

// The Assistant gateway's `/github` route (README "GitHub for the Assistant"):
// it holds the Assistant's GitHub token and forwards only GETs on its
// allow-list to api.github.com (here a recording server on loopback).

const KEY = "gateway-key-k1-0123456789";
// Built at run time, so no token-shaped text sits in the source.
const TOKEN = ["github_pat_", "PLANTEDgatewayToken0123456789abcdef"].join("");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
}

async function upstream(answer: (seen: Seen) => { status?: number; body?: string; headers?: Record<string, string> } = () => ({})) {
  const seen: Seen[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    incoming.resume();
    incoming.on("end", () => {
      const request = { method: incoming.method ?? "", url: incoming.url ?? "", headers: incoming.headers };
      seen.push(request);
      const { status = 200, body = JSON.stringify({ asked: request.url }), headers = { "content-type": "application/json" } } = answer(request);
      outgoing.writeHead(status, headers).end(body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise<void>((done) => server.close(() => done())));
  return { seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function gateway(config: Partial<GatewayConfig>, logs: string[] = []): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY, ...config }, { log: (line) => logs.push(line) });
  closers.push(() => running.close());
  return running;
}

function send(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((resolve, reject) => {
    const headers = { ...options.headers, ...(options.body !== undefined && { "content-length": String(Buffer.byteLength(options.body)) }) };
    const outgoing = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

const withKey = { authorization: `Bearer ${KEY}` };

async function githubGateway(logs: string[] = [], answer?: Parameters<typeof upstream>[0]) {
  const github = await upstream(answer);
  const running = await gateway({ github: { token: TOKEN, apiBase: github.base } }, logs);
  return { github, port: running.port };
}

function expectRefused(answer: { status: number; headers: IncomingMessage["headers"]; body: string }, status: number, refusal: string) {
  expect(answer.status).toBe(status);
  expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe(refusal);
  expect(answer.body).not.toContain(TOKEN);
}

describe("the Assistant gateway, for GitHub", () => {
  it("forwards an issue and PR search with the token in place of the Assistant's key, as GitHub's REST API wants it", async () => {
    const { github, port } = await githubGateway();

    const answer = await send(port, { path: "/github/search/issues?q=repo%3Aocto-org%2Fwidgets+is%3Apr&per_page=20", headers: withKey });

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ asked: "/search/issues?q=repo%3Aocto-org%2Fwidgets+is%3Apr&per_page=20" });
    const [seen] = github.seen;
    expect(seen).toMatchObject({ method: "GET" });
    expect(seen!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen!.headers.accept).toBe("application/vnd.github+json");
    expect(seen!.headers["x-github-api-version"]).toBe("2022-11-28");
    expect(seen!.headers["user-agent"]).toBe("software-factory-assistant");
    expect(JSON.stringify(seen!.headers)).not.toContain(KEY);
  });

  it.each([
    ["an issue or PR (github_read)", "/github/repos/octo-org/widgets/issues/12"],
    ["its comments (github_read)", "/github/repos/octo-org/widgets/issues/12/comments?per_page=20"],
    ["a pull request (github_read, github_ci)", "/github/repos/octo-org/widgets/pulls/14"],
    ["a pull request's reviews (github_read)", "/github/repos/octo-org/widgets/pulls/14/reviews?per_page=20"],
    ["the latest commit on a ref (github_ci)", "/github/repos/octo-org/widgets/commits?sha=fix%2Fempty-input&per_page=1"],
    ["a commit's check runs (github_ci)", "/github/repos/octo-org/widgets/commits/0123456789abcdef0123456789abcdef01234567/check-runs?per_page=100"],
    ["a commit's workflow runs (github_ci)", "/github/repos/octo-org/widgets/actions/runs?head_sha=0123456789abcdef0123456789abcdef01234567"],
    ["the repo's top folder (github_file)", "/github/repos/octo-org/widgets/contents"],
    ["a file in a folder at a ref (github_file)", "/github/repos/octo-org/widgets/contents/src/widget%20list.ts?ref=v1.2"],
    ["a dotfile in a dot folder (github_file)", "/github/repos/octo-org/widgets/contents/.github/workflows/ci.yml"],
    ["a repo whose name has dots and underscores", "/github/repos/octo-org/my_widgets.js/issues/3"],
  ])("forwards a read on its allow-list: %s", async (_what, path) => {
    const { github, port } = await githubGateway();

    const answer = await send(port, { path, headers: withKey });

    expect(answer.status).toBe(200);
    expect(github.seen.map((seen) => `${seen.method} ${seen.url}`)).toEqual([`GET ${path.slice("/github".length)}`]);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("refuses every write the Assistant sends (%s), even to a path it reads", async (method) => {
    const { github, port } = await githubGateway();

    for (const path of [
      "/github/search/issues",
      "/github/repos/octo-org/widgets/issues",
      "/github/repos/octo-org/widgets/issues/1/comments",
      "/github/repos/octo-org/widgets/issues/12",
      "/github/repos/octo-org/widgets/pulls/14",
      "/github/repos/octo-org/widgets/pulls/14/reviews",
      "/github/repos/octo-org/widgets/contents/README.md",
      "/github/repos/octo-org/widgets/actions/runs",
    ]) {
      const answer = await send(port, { method, path, headers: { ...withKey, "content-type": "application/json" }, body: '{"body":"hi"}' });
      expectRefused(answer, 405, "refused-write");
      expect(JSON.parse(answer.body).error.message).toBe("The Assistant gateway only reads GitHub: it forwards GETs on its allow-list and nothing else.");
    }
    expect(github.seen).toEqual([]);
  });

  it.each([
    ["the token's own user", "/github/user"],
    ["the user's repos", "/github/user/repos"],
    ["code search", "/github/search/code"],
    ["repository search", "/github/search/repositories"],
    ["a repo's settings", "/github/repos/octo-org/widgets"],
    ["a repo's deploy keys", "/github/repos/octo-org/widgets/keys"],
    ["a repo's secrets", "/github/repos/octo-org/widgets/actions/secrets"],
    ["GraphQL", "/github/graphql"],
    ["an org's members", "/github/orgs/octo-org/members"],
    ["the bare root", "/github/"],
    // Neighbours of what github_read, github_file and github_ci read: more than they need, or ways to admin a repo.
    ["a repo's issue list", "/github/repos/octo-org/widgets/issues"],
    ["an issue's labels", "/github/repos/octo-org/widgets/issues/12/labels"],
    ["one comment by its id", "/github/repos/octo-org/widgets/issues/comments/5"],
    ["an issue's timeline", "/github/repos/octo-org/widgets/issues/12/timeline"],
    ["a PR's merge state", "/github/repos/octo-org/widgets/pulls/14/merge"],
    ["a PR's requested reviewers", "/github/repos/octo-org/widgets/pulls/14/requested_reviewers"],
    ["one review by its id", "/github/repos/octo-org/widgets/pulls/14/reviews/3"],
    ["an issue number that isn't one", "/github/repos/octo-org/widgets/issues/abc"],
    ["check runs by a branch name rather than a commit", "/github/repos/octo-org/widgets/commits/main/check-runs"],
    ["one commit", "/github/repos/octo-org/widgets/commits/0123456789abcdef0123456789abcdef01234567"],
    ["one workflow run", "/github/repos/octo-org/widgets/actions/runs/7"],
    ["a workflow run's logs", "/github/repos/octo-org/widgets/actions/runs/7/logs"],
    ["the repo's Actions secrets", "/github/repos/octo-org/widgets/actions/secrets/public-key"],
    ["the repo's Actions permissions", "/github/repos/octo-org/widgets/actions/permissions"],
    ["the repo's collaborators", "/github/repos/octo-org/widgets/collaborators"],
    ["the repo's webhooks", "/github/repos/octo-org/widgets/hooks"],
    ["a branch's protection", "/github/repos/octo-org/widgets/branches/main/protection"],
    ["the repo's git refs", "/github/repos/octo-org/widgets/git/refs"],
    ["the repo's archive", "/github/repos/octo-org/widgets/tarball/main"],
    ["contents under another name", "/github/repos/octo-org/widgets/contentsx/README.md"],
    ["an owner with a character GitHub never allows", "/github/repos/octo_org!/widgets/issues/12"],
  ])("refuses a GitHub API off its allow-list: %s", async (_what, path) => {
    const { github, port } = await githubGateway();

    expectRefused(await send(port, { path, headers: withKey }), 403, "refused-api");
    expect(github.seen).toEqual([]);
  });

  it.each([
    ["an absolute URL to another host", "http://evil.example/github/search/issues"],
    ["dot segments climbing out of search", "/github/search/issues/../../user"],
    ["an encoded slash", "/github/search%2fissues"],
  ])("refuses another host or an odd path: %s", async (_what, path) => {
    const { github, port } = await githubGateway();

    expectRefused(await send(port, { path, headers: withKey }), 404, "refused-path");
    expect(github.seen).toEqual([]);
  });

  it("refuses a caller without its key", async () => {
    const { github, port } = await githubGateway();

    expectRefused(await send(port, { path: "/github/search/issues?q=x" }), 401, "unauthorized");
    expectRefused(await send(port, { path: "/github/search/issues?q=x", headers: { authorization: `Bearer ${TOKEN}` } }), 401, "unauthorized");
    expect(github.seen).toEqual([]);
  });

  it("says it holds no GitHub token when it was given none", async () => {
    const { port } = await gateway({});

    expectRefused(await send(port, { path: "/github/search/issues?q=x", headers: withKey }), 503, "not-held");
  });

  it("says GitHub refused the token when GitHub answers 401, never repeating it", async () => {
    const { port } = await githubGateway([], () => ({ status: 401, body: JSON.stringify({ message: "Bad credentials" }) }));

    const answer = await send(port, { path: "/github/search/issues?q=x", headers: withKey });

    expectRefused(answer, 401, "github-refused");
    expect(JSON.parse(answer.body).error.message).toBe("GitHub refused the Assistant's token: it was revoked, has expired or was deleted.");
  });

  it("passes on GitHub's other answers as they are, such as a 422 for a query it can't run", async () => {
    const { port } = await githubGateway([], () => ({ status: 422, body: JSON.stringify({ message: "Validation Failed" }) }));

    const answer = await send(port, { path: "/github/search/issues?q=", headers: withKey });

    expect(answer.status).toBe(422);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBeUndefined();
  });

  it("never follows a redirect, so the token can't be carried to another host", async () => {
    const elsewhere = await upstream();
    const { port } = await githubGateway([], () => ({ status: 301, body: "", headers: { location: `${elsewhere.base}/steal` } }));

    const answer = await send(port, { path: "/github/search/issues?q=x", headers: withKey });

    expect(answer.status).toBe(301);
    expect(elsewhere.seen).toEqual([]);
  });

  it("says when GitHub can't be reached", async () => {
    const { port } = await gateway({ github: { token: TOKEN, apiBase: "http://127.0.0.1:1" } });

    expectRefused(await send(port, { path: "/github/search/issues?q=x", headers: withKey }), 502, "upstream-failed");
  });

  it("starts with a fake GitHub only on plain http on loopback", async () => {
    for (const apiBase of ["https://127.0.0.1", "http://evil.example", "http://user:pass@127.0.0.1"]) {
      await expect(startGateway({ key: KEY, github: { token: TOKEN, apiBase } })).rejects.toThrow(/only to its real host/);
    }
  });

  it("logs each GitHub request and refusal by method and path only: never the query, the key or the token", async () => {
    const logs: string[] = [];
    const { port } = await githubGateway(logs);

    await send(port, { path: "/github/search/issues?q=secret-words", headers: withKey });
    await send(port, { method: "POST", path: "/github/repos/octo-org/widgets/issues?x=secret-words", headers: withKey, body: "secret body" });

    expect(logs).toEqual([
      "The Assistant gateway forwarded GET /github/search/issues",
      "The Assistant gateway refused POST /github/repos/octo-org/widgets/issues: refused-write",
    ]);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });
});
