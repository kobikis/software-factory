import { describe, expect, it } from "vitest";
import { checkClaudeCredential, claudeCredentialCheckFromEnv, fakeClaudeFetch } from "./claude-credential-check";

const TOKEN = "sk-ant-oat01-PLANTED-token-value";
/** Built at runtime so no key-shaped literal sits in the source. */
const API_KEY = ["sk-ant-api03-", "PLANTED-key-value"].join("");
const OAUTH = { kind: "oauth-token", value: TOKEN } as const;
const KEY = { kind: "api-key", value: API_KEY } as const;

/** A fetch that answers like Claude's Messages API would, and records what it was sent. */
function claude(status: number, body: unknown = {}) {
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

describe("checking the Assistant's Console API key (the recommended credential)", () => {
  it("sends one minimal request to Claude with the key as x-api-key, and says it worked", async () => {
    const { fetch, requests } = claude(200, ANSWER);

    const result = await checkClaudeCredential(KEY, { fetch });

    expect(result).toEqual({ ok: true, message: "Claude took the API key." });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(requests[0]!.headers.get("x-api-key")).toBe(API_KEY);
    expect(requests[0]!.headers.get("authorization")).toBeNull();
    expect(requests[0]!.headers.get("anthropic-beta") ?? "").not.toContain("oauth");
    expect(requests[0]!.body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1 });
  });

  it("says clearly why Claude refused the key, and never repeats it", async () => {
    const cases = [
      [401, { type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${API_KEY}` } }, /Claude refused the API key: it's wrong or revoked\. Make a new one in the Claude Console/],
      [403, { type: "error", error: { type: "permission_error", message: "no" } }, /won't let this API key make requests/],
      [400, { type: "error", error: { type: "invalid_request_error", message: `bad ${API_KEY}` } }, /\(400\): bad \[the API key\]/],
    ] as const;

    for (const [status, body, message] of cases) {
      const result = await checkClaudeCredential(KEY, claude(status, body));
      expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) });
      expect(JSON.stringify(result)).not.toContain(API_KEY);
    }
  });

  it("refuses a subscription token, or anything that isn't an Anthropic key, as an API key without asking Claude", async () => {
    const { fetch, requests } = claude(200, ANSWER);

    const token = await checkClaudeCredential({ kind: "api-key", value: TOKEN }, { fetch });
    const other = await checkClaudeCredential({ kind: "api-key", value: "PLANTED-not-a-key" }, { fetch });

    expect(token).toEqual({
      ok: false,
      message: "That's a Claude subscription token, not an Anthropic API key. Make an API key in the Claude Console (or pick the subscription token option).",
    });
    expect(other).toEqual({ ok: false, message: "That isn't an Anthropic API key (they start sk-ant-). Make one in the Claude Console." });
    expect(requests).toEqual([]);
  });

  it("lets Claude decide on any other Anthropic key, whatever follows sk-ant- (keys don't all start sk-ant-api)", async () => {
    const { fetch, requests } = claude(200, ANSWER);
    const userKey = ["sk-ant-", "usr01-", "PLANTED-key-value"].join("");

    const result = await checkClaudeCredential({ kind: "api-key", value: userKey }, { fetch });

    expect(result).toEqual({ ok: true, message: "Claude took the API key." });
    expect(requests[0]!.headers.get("x-api-key")).toBe(userKey);
  });
});

describe("checking the Assistant's Claude subscription token (personal use only)", () => {
  it("sends one minimal request to Claude with the token as its OAuth bearer, and says it worked", async () => {
    const { fetch, requests } = claude(200, ANSWER);

    const result = await checkClaudeCredential(OAUTH, { fetch });

    expect(result).toEqual({ ok: true, message: "Claude took the token." });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]!.headers.get("anthropic-beta")).toContain("oauth-2025-04-20");
    expect(requests[0]!.headers.get("x-api-key")).toBeNull();
    // The cheapest model, one token out: a fraction of a cent.
    expect(requests[0]!.body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1 });
  });

  it("checks with the cheapest model whatever model the Assistant runs on: the fake Claude takes no other", async () => {
    const check = claudeCredentialCheckFromEnv({ FACTORY_FAKE_CLAUDE_CHECK: "1", ASSISTANT_MODEL: "claude-opus-5-5" });

    expect(await check(OAUTH)).toEqual({ ok: true, message: "Claude took the token." });
    const refused = await fakeClaudeFetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1 }),
    });
    expect(refused.status).toBe(400);
  });

  it("says clearly why Claude refused, and never repeats the token", async () => {
    const cases = [
      [401, { type: "error", error: { type: "authentication_error", message: `invalid token ${TOKEN}` } }, /Claude refused the token: it's wrong, expired or revoked/],
      [403, { type: "error", error: { type: "permission_error", message: "no" } }, /won't let this token make requests/],
      [500, { type: "error", error: { type: "api_error", message: "boom" } }, /Claude couldn't answer the check \(500\)/],
      [400, { type: "error", error: { type: "invalid_request_error", message: `bad ${TOKEN}` } }, /Claude answered the check with an error \(400\): bad \[the token\]/],
    ] as const;

    for (const [status, body, message] of cases) {
      const result = await checkClaudeCredential(OAUTH, claude(status, body));
      expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    }
  });

  it("counts a rate limit as a token that works: Claude knew whose it was", async () => {
    const result = await checkClaudeCredential(OAUTH, claude(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }));

    expect(result).toEqual({ ok: true, message: "Claude took the token, but is rate-limiting it right now." });
  });

  it("says when Claude can't be reached", async () => {
    const result = await checkClaudeCredential(OAUTH, {
      fetch: async () => {
        throw new TypeError("getaddrinfo ENOTFOUND api.anthropic.com");
      },
    });

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^Couldn't reach Claude/) });
  });

  it("refuses a Console API key as the token without asking Claude: it goes in the API key field", async () => {
    const { fetch, requests } = claude(200, ANSWER);

    const result = await checkClaudeCredential({ kind: "oauth-token", value: API_KEY }, { fetch });
    const userKey = await checkClaudeCredential({ kind: "oauth-token", value: ["sk-ant-", "usr01-", "PLANTED"].join("") }, { fetch });

    expect(result).toEqual({ ok: false, message: "That's a Console API key: paste it as the API key, the recommended option, not as a subscription token." });
    expect(userKey).toEqual(result);
    expect(requests).toEqual([]);
  });
});

describe("the fake Claude (FACTORY_FAKE_CLAUDE_CHECK=1)", () => {
  it("refuses credentials that say so, takes the rest of either kind, and reaches nothing", async () => {
    const fake = claudeCredentialCheckFromEnv({ FACTORY_FAKE_CLAUDE_CHECK: "1" });

    expect(await fake({ kind: "oauth-token", value: "sk-ant-oat01-e2e-good" })).toEqual({ ok: true, message: "Claude took the token." });
    expect(await fake({ kind: "oauth-token", value: "sk-ant-oat01-e2e-refused" })).toMatchObject({ ok: false, message: expect.stringMatching(/refused the token/) });
    expect(await fake({ kind: "api-key", value: ["sk-ant-api03-", "e2e-good"].join("") })).toEqual({ ok: true, message: "Claude took the API key." });
    expect(await fake({ kind: "api-key", value: ["sk-ant-api03-", "e2e-refused"].join("") })).toMatchObject({ ok: false, message: expect.stringMatching(/refused the API key/) });
    const response = await fakeClaudeFetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { authorization: "Bearer x" }, body: JSON.stringify({ model: "claude-haiku-5-5" }) });
    expect(response.status).toBe(200);
  });
});
