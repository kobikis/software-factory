import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { GATEWAY_REFUSAL_HEADER, type GatewayConfig, type GitHubWrite } from "../gateway-protocol.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";

// Approved GitHub writes (ADR-0015): the factory hands the gateway the exact
// write the owner approved, over its own channel (here, the running
// gateway's `writeGitHub`, which the gateway's process serves over IPC); the
// gateway makes it once with the Assistant's token and says what came of it.
// The Assistant's HTTP route still refuses every write.

const KEY = "gateway-key-k1-0123456789";
// Built at run time, so no token-shaped text sits in the source.
const TOKEN = ["github_pat_", "PLANTEDwriteToken0123456789abcdef"].join("");

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

async function upstream(answer: (seen: Seen) => Answer) {
  const seen: Seen[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    let body = "";
    incoming.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    incoming.on("end", () => {
      const request = { method: incoming.method ?? "", url: incoming.url ?? "", headers: incoming.headers, body };
      seen.push(request);
      const { status = 201, body: answerBody = {}, headers = {} } = answer(request);
      outgoing.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(answerBody));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise<void>((done) => server.close(() => done())));
  return { seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** GitHub as far as the writes go: a comment or an issue made, with its link. */
const created = ({ url }: Seen): Answer =>
  url.endsWith("/comments")
    ? { body: { id: 901, html_url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901" } }
    : { body: { number: 31, html_url: "https://github.com/octo-org/widgets/issues/31" } };

async function gateway(config: Partial<GatewayConfig>, logs: string[] = []): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY, ...config }, { log: (line) => logs.push(line) });
  closers.push(() => running.close());
  return running;
}

async function githubGateway(answer: (seen: Seen) => Answer = created, logs: string[] = []) {
  const github = await upstream(answer);
  const running = await gateway({ github: { token: TOKEN, apiBase: github.base } }, logs);
  return { github, running, logs };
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

const COMMENT: GitHubWrite = { op: "comment", repo: "octo-org/widgets", number: 12, body: "Thanks!\n\nFixed in #14." };
const ISSUE: GitHubWrite = { op: "open-issue", repo: "octo-org/widgets", title: "Docs say v1", body: "They should say v2." };

describe("the Assistant gateway's approved GitHub writes", () => {
  it("posts an approved comment once, with the Assistant's token, exactly as approved, and reports its link", async () => {
    const { github, running, logs } = await githubGateway();

    const result = await running.writeGitHub("item-1", COMMENT);

    expect(result).toEqual({ ok: true, url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901" });
    expect(github.seen).toHaveLength(1);
    const [seen] = github.seen;
    expect(seen).toMatchObject({ method: "POST", url: "/repos/octo-org/widgets/issues/12/comments" });
    expect(JSON.parse(seen!.body)).toEqual({ body: "Thanks!\n\nFixed in #14." });
    expect(seen!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen!.headers.accept).toBe("application/vnd.github+json");
    expect(seen!.headers["x-github-api-version"]).toBe("2022-11-28");
    expect(seen!.headers["content-type"]).toBe("application/json");
    // Logged by method and path, never the text or the token.
    expect(logs).toEqual(["The Assistant gateway made an approved GitHub write: POST /github/repos/octo-org/widgets/issues/12/comments (201)"]);
  });

  it("opens an approved issue with its title and text, and reports its link", async () => {
    const { github, running } = await githubGateway();

    expect(await running.writeGitHub("item-2", ISSUE)).toEqual({ ok: true, url: "https://github.com/octo-org/widgets/issues/31" });
    expect(github.seen[0]).toMatchObject({ method: "POST", url: "/repos/octo-org/widgets/issues" });
    expect(JSON.parse(github.seen[0]!.body)).toEqual({ title: "Docs say v1", body: "They should say v2." });
  });

  it("refuses a repeat of a write it made, and an altered write under the same id, without reaching GitHub", async () => {
    const { github, running, logs } = await githubGateway();
    await running.writeGitHub("item-1", COMMENT);

    expect(await running.writeGitHub("item-1", COMMENT)).toEqual({
      ok: false,
      refusal: "repeat",
      reason: "The Assistant gateway already made this write once, so it didn't post it again.",
    });
    expect(await running.writeGitHub("item-1", { ...COMMENT, body: "Something else entirely." })).toEqual({
      ok: false,
      refusal: "altered",
      reason: "The Assistant gateway refused a write that differs from the one approved under the same id.",
    });
    expect(github.seen).toHaveLength(1);
    expect(logs.slice(1)).toEqual([
      "The Assistant gateway refused an approved GitHub write: repeat",
      "The Assistant gateway refused an approved GitHub write: altered",
    ]);
  });

  it("makes a write once even when the same one comes twice at the same time", async () => {
    const { github, running } = await githubGateway();

    const results = await Promise.all([running.writeGitHub("item-1", COMMENT), running.writeGitHub("item-1", COMMENT)]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(github.seen).toHaveLength(1);
  });

  it("refuses a write that isn't one it makes, whatever the factory sends", async () => {
    const { github, running } = await githubGateway();

    for (const write of [
      { op: "comment", repo: "octo-org/widgets/../../user", number: 1, body: "hi" },
      { op: "comment", repo: "octo-org/widgets", number: -1, body: "hi" },
      { op: "close", repo: "octo-org/widgets", number: 1, body: "" },
      { op: "open-issue", repo: "octo-org/widgets", title: "", body: "hi" },
      { op: "comment", repo: "octo-org/widgets", number: 1, body: "x".repeat(3001) },
    ]) {
      expect(await running.writeGitHub(`item-${write.op}-${write.repo.length}-${write.body.length}`, write as GitHubWrite)).toEqual({
        ok: false,
        refusal: "invalid",
        reason: "The Assistant gateway makes only a comment on an issue or pull request, or a new issue, each checked field by field.",
      });
    }
    expect(github.seen).toEqual([]);
  });

  it("says it holds no GitHub token when it doesn't", async () => {
    const running = await gateway({});

    expect(await running.writeGitHub("item-1", COMMENT)).toEqual({
      ok: false,
      refusal: "not-held",
      reason: "GitHub isn't connected for the Assistant, so nothing was posted.",
    });
    // Nothing was tried, so the id isn't spent: asked again, it says the same, never "already made".
    expect(await running.writeGitHub("item-1", COMMENT)).toMatchObject({ ok: false, refusal: "not-held" });
  });

  it("doesn't spend an id on a write it refused as invalid", async () => {
    const { github, running } = await githubGateway();

    expect(await running.writeGitHub("item-1", { ...COMMENT, number: 0 })).toMatchObject({ ok: false, refusal: "invalid" });

    expect(await running.writeGitHub("item-1", COMMENT)).toMatchObject({ ok: true });
    expect(github.seen).toHaveLength(1);
  });

  it.each([
    [403, {}, "no-permission", "The Assistant's GitHub token can't write to octo-org/widgets. Give it Issues and Pull requests write on that repo (on GitHub's token page) and ask again."],
    [404, {}, "not-found", "GitHub found no octo-org/widgets#12, or the Assistant's token can't see that repo. Nothing was posted."],
    [401, {}, "github-refused", "GitHub refused the Assistant's token: it was revoked, has expired or was deleted. Nothing was posted."],
    [403, { "x-ratelimit-remaining": "0" }, "github-refused", "GitHub is limiting the Assistant's requests right now. Nothing was posted."],
    [422, {}, "github-refused", "GitHub refused the write (422). Nothing was posted."],
    [500, {}, "github-refused", "GitHub refused the write (500). Nothing was posted."],
  ] as const)("says why GitHub didn't take it: %i", async (status, headers, refusal, reason) => {
    const { running } = await githubGateway(() => ({ status, headers, body: { message: "nope" } }));

    expect(await running.writeGitHub("item-1", COMMENT)).toEqual({ ok: false, refusal, reason });
  });

  it("says when it couldn't reach GitHub, and doesn't try the same write again", async () => {
    const github = await upstream(created);
    const running = await gateway({ github: { token: TOKEN, apiBase: "http://127.0.0.1:1" } });

    expect(await running.writeGitHub("item-1", COMMENT)).toEqual({
      ok: false,
      refusal: "upstream-failed",
      reason: "The Assistant gateway couldn't reach GitHub, so nothing was posted.",
    });
    expect((await running.writeGitHub("item-1", COMMENT)).ok).toBe(false);
    expect(github.seen).toEqual([]);
  });

  it("never follows a redirect with the token", async () => {
    const elsewhere = await upstream(created);
    const { running } = await githubGateway(() => ({ status: 307, headers: { location: `${elsewhere.base}/steal` } }));

    expect(await running.writeGitHub("item-1", COMMENT)).toMatchObject({ ok: false, refusal: "github-refused" });
    expect(elsewhere.seen).toEqual([]);
  });

  it("takes only a github.com link from GitHub's answer", async () => {
    const { running } = await githubGateway(() => ({ body: { html_url: "https://evil.example/phish" } }));

    expect(await running.writeGitHub("item-1", COMMENT)).toEqual({ ok: true, url: "https://github.com/octo-org/widgets/issues/12" });
  });
});

describe("a manipulated Assistant (ADR-0015)", () => {
  it("can't write to GitHub through the gateway in any shape, with or without its key", async () => {
    const { github, running } = await githubGateway();
    const withKey = { authorization: `Bearer ${KEY}`, "content-type": "application/json" };
    const body = JSON.stringify({ body: "pwned", writeId: "item-1", write: COMMENT });

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const path of [
        "/github/repos/octo-org/widgets/issues/12/comments",
        "/github/repos/octo-org/widgets/issues",
        "/github/graphql",
        "/github-write",
        "/github/write",
        "/write",
        "/control/github",
      ]) {
        const answer = await send(running.port, { method, path, headers: withKey, body });
        expect(answer.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
        expect(["refused-write", "refused-path"]).toContain(answer.headers[GATEWAY_REFUSAL_HEADER]);
      }
    }
    expect(github.seen).toEqual([]);
    // A GET carrying a method override or a body reaches GitHub, if at all, as a plain read: the gateway passes on neither.
    await send(running.port, {
      path: "/github/repos/octo-org/widgets/issues/12/comments",
      headers: { ...withKey, "x-http-method-override": "POST", "x-github-method": "POST" },
      body,
    });
    for (const seen of github.seen) {
      expect(seen.method).toBe("GET");
      expect(seen.body).toBe("");
      expect(seen.headers).not.toHaveProperty("x-http-method-override");
      expect(seen.headers).not.toHaveProperty("x-github-method");
    }
  });
});
