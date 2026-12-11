import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeClaudeFetch } from "./claude-credential-check";
import { factoryClaudeAccountCheck, factoryClaudeAccountCheckFromEnv } from "./factory-claude-account-check";

// The factory's check before Resume lifts a Claude account hold: one cheap
// call to Claude with the credential a new Run would take, against a fake
// Anthropic. No test here reaches Anthropic.

/** Built at run time, never printed. */
const plantedKey = () => ["sk-ant-", "api03-", "PLANTED", randomBytes(12).toString("hex")].join("");
const plantedToken = () => ["sk-ant-", "oat01-", "PLANTED", randomBytes(12).toString("hex")].join("");

type Env = Readonly<Record<string, string | undefined>>;

/** A fake Anthropic answering every request with `status` and `body`, recording what it was sent. */
function anthropic(status: number, body: unknown = ANSWER) {
  const requests: { url: string; headers: Headers; body: unknown }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, headers: request.headers, body: await request.json() });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { fetch, requests };
}

const ANSWER = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text: "Hi" }],
  stop_reason: "max_tokens",
  usage: { input_tokens: 8, output_tokens: 1 },
};

const error = (type: string, message: string) => ({ type: "error", error: { type, message } });

afterEach(() => vi.restoreAllMocks());

describe("the factory's Claude account check", () => {
  it("checks the env file's API key with one minimal request, sent as x-api-key, and takes Claude's yes", async () => {
    const key = plantedKey();
    const { fetch, requests } = anthropic(200);
    const check = factoryClaudeAccountCheck({ connectionEnv: () => ({ ANTHROPIC_API_KEY: key, CLAUDE_CODE_OAUTH_TOKEN: plantedToken() }), fetch });

    expect(await check.check()).toEqual({ ok: true });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(requests[0]!.headers.get("x-api-key")).toBe(key);
    expect(requests[0]!.headers.get("authorization")).toBeNull();
    expect(requests[0]!.body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1 });
  });

  it("checks the subscription token as its OAuth bearer when the env file has no API key", async () => {
    const token = plantedToken();
    const { fetch, requests } = anthropic(200);
    const check = factoryClaudeAccountCheck({ connectionEnv: () => ({ ANTHROPIC_API_KEY: " ", CLAUDE_CODE_OAUTH_TOKEN: token }), fetch });

    expect(await check.check()).toEqual({ ok: true });

    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(requests[0]!.headers.get("anthropic-beta")).toContain("oauth-2025-04-20");
    expect(requests[0]!.headers.get("x-api-key")).toBeNull();
  });

  it("takes the credential there is when Resume is pressed: a key saved on Claude for the factory since counts", async () => {
    let env: Env = {};
    const key = plantedKey();
    const { fetch, requests } = anthropic(200);
    const check = factoryClaudeAccountCheck({ connectionEnv: () => env, fetch });

    expect(await check.check()).toMatchObject({ ok: false, refusal: "credential", message: expect.stringContaining("no Claude credential") });
    expect(requests).toEqual([]);

    env = { ANTHROPIC_API_KEY: key };
    expect(await check.check()).toEqual({ ok: true });
    expect(requests[0]!.headers.get("x-api-key")).toBe(key);
  });

  it("counts a rate limit as a yes: Claude knew the credential", async () => {
    const check = factoryClaudeAccountCheck({ connectionEnv: () => ({ ANTHROPIC_API_KEY: plantedKey() }), ...anthropic(429, error("rate_limit_error", "slow down")) });

    expect(await check.check()).toEqual({ ok: true });
  });

  it.each([
    ["credit", 400, error("invalid_request_error", "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."), /credit balance is too low/],
    ["credit", 402, error("billing_error", "Billing problem."), /credit/],
    ["credential", 401, error("authentication_error", "invalid x-api-key"), /Claude refused the API key: it's wrong or revoked/],
    ["credential", 403, error("permission_error", "no"), /won't let this API key make requests/],
    ["unreachable", 500, error("api_error", "boom"), /Claude couldn't answer the check \(500\)/],
    ["unreachable", 529, error("overloaded_error", "Overloaded"), /Claude couldn't answer the check \(529\)/],
    ["unreachable", 404, error("not_found_error", "model: claude-haiku-5-5"), /Claude answered the check with an error \(404\)/],
  ] as const)("answers %s for a %i from Claude", async (refusal, status, body, message) => {
    const check = factoryClaudeAccountCheck({ connectionEnv: () => ({ ANTHROPIC_API_KEY: plantedKey() }), ...anthropic(status, body) });

    expect(await check.check()).toEqual({ ok: false, refusal, message: expect.stringMatching(message) });
  });

  it("answers credential for a refused subscription token, in the token's words", async () => {
    const check = factoryClaudeAccountCheck({ connectionEnv: () => ({ CLAUDE_CODE_OAUTH_TOKEN: plantedToken() }), ...anthropic(401, error("authentication_error", "Invalid bearer token")) });

    expect(await check.check()).toEqual({ ok: false, refusal: "credential", message: expect.stringMatching(/Claude refused the token: it's wrong, expired or revoked/) });
  });

  it("answers unreachable when Claude can't be reached", async () => {
    const check = factoryClaudeAccountCheck({
      connectionEnv: () => ({ ANTHROPIC_API_KEY: plantedKey() }),
      fetch: async () => {
        throw new TypeError("getaddrinfo ENOTFOUND api.anthropic.com");
      },
    });

    expect(await check.check()).toEqual({ ok: false, refusal: "unreachable", message: expect.stringMatching(/^Couldn't reach Claude/) });
  });

  it("refuses an env file's API key that isn't one without asking Claude", async () => {
    const { fetch, requests } = anthropic(200);
    const check = factoryClaudeAccountCheck({ connectionEnv: () => ({ ANTHROPIC_API_KEY: "PLANTED-not-a-key" }), fetch });

    expect(await check.check()).toEqual({ ok: false, refusal: "credential", message: expect.stringMatching(/isn't an Anthropic API key/) });
    expect(requests).toEqual([]);
  });
});

describe("Resume on the Foreman with the factory's check", () => {
  /** A factory whose one Order's grilling Run Claude's account refused, checking with `fetch` on `env`. */
  async function held(env: Env, fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman({ ...ports, claudeAccountCheck: factoryClaudeAccountCheck({ connectionEnv: () => env, fetch }) });
    await foreman.ready();
    const events: ForemanEvent[] = [];
    foreman.subscribe((event) => events.push(event));
    await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
    await ports.agentRunner.refuse("run-1", { kind: "credit", message: "Credit balance is too low" });
    const item = () => foreman.inbox().find((candidate) => candidate.kind === "ClaudeAccount");
    return { ports, foreman, events, item };
  }

  it("keeps the hold when Claude still refuses, and the credential is in no event, log line, checkpoint or response", async () => {
    const key = plantedKey();
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level));
    // Claude's error repeats the credential, as an error might.
    const { ports, foreman, events, item } = await held({ ANTHROPIC_API_KEY: key }, anthropic(401, error("authentication_error", `invalid x-api-key ${key}`)).fetch);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item()!.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Claude still refuses the work, so the hold stays: Claude refused the API key/) });
    expect(item()).toMatchObject({ refusal: "credential", message: expect.stringContaining("Claude refused the API key") });
    expect(foreman.orders()[0]!.hold).toMatchObject({ reason: "ClaudeAccount" });
    const seen = JSON.stringify([result, events, foreman.inbox(), await ports.stateStore.load(), logged.map((spy) => spy.mock.calls)]);
    expect(seen).not.toContain(key);
  });

  it("keeps the hold with Claude's own words, scrubbed of the credential, when Claude answers with another error", async () => {
    const token = plantedToken();
    const { foreman, events, item } = await held({ CLAUDE_CODE_OAUTH_TOKEN: token }, anthropic(400, error("invalid_request_error", `bad ${token}`)).fetch);

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item()!.id, decision: "approve", from: "slack" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Resume couldn't check the factory's Claude credential, so the hold stays: .*bad \[the token\]/) });
    expect(item()).toMatchObject({ refusal: "unreachable" });
    expect(JSON.stringify([result, events, foreman.inbox()])).not.toContain(token);
  });

  it("lifts the hold when Claude takes the credential", async () => {
    const { ports, foreman, item } = await held({ ANTHROPIC_API_KEY: plantedKey() }, anthropic(200).fetch);

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId: item()!.id, decision: "approve", from: "ui" })).toEqual({ ok: true });

    expect(item()).toBeUndefined();
    expect(foreman.orders()[0]!.hold).toBeUndefined();
    expect(ports.agentRunner.runs.at(-1)!.runId).toBe("run-2");
  });
});

describe("the fake Claude (FACTORY_FAKE_CLAUDE_CHECK=1) for the factory's check", () => {
  it("answers credit for a credential that says no-credit, and refuses one that says refused", async () => {
    const withKey = (value: string) => factoryClaudeAccountCheck({ connectionEnv: () => ({ ANTHROPIC_API_KEY: value }), fetch: fakeClaudeFetch });

    expect(await withKey(["sk-ant-api03-", "e2e-good"].join("")).check()).toEqual({ ok: true });
    expect(await withKey(["sk-ant-api03-", "e2e-no-credit"].join("")).check()).toMatchObject({ ok: false, refusal: "credit" });
    expect(await withKey(["sk-ant-api03-", "e2e-refused"].join("")).check()).toMatchObject({ ok: false, refusal: "credential" });
  });

  it("is what canned agents always check with, so a demo's Resume reaches nothing", async () => {
    const connectionEnv = () => ({ ANTHROPIC_API_KEY: ["sk-ant-api03-", "e2e-no-credit"].join("") });

    expect(await factoryClaudeAccountCheckFromEnv({}, connectionEnv).check()).toMatchObject({ ok: false, refusal: "credit" });
    expect(await factoryClaudeAccountCheckFromEnv({ FACTORY_AGENT_RUNNER: "sandcastle", FACTORY_FAKE_CLAUDE_CHECK: "1" }, connectionEnv).check()).toMatchObject({
      ok: false,
      refusal: "credit",
    });
  });
});
