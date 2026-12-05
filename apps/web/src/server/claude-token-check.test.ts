import { describe, expect, it } from "vitest";
import { checkClaudeToken, claudeTokenCheckFromEnv, fakeClaudeFetch } from "./claude-token-check";

const TOKEN = "sk-ant-oat01-PLANTED-token-value";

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

describe("checking the Assistant's Claude token", () => {
  it("sends one minimal request to Claude with the token as its OAuth bearer, and says it worked", async () => {
    const { fetch, requests } = claude(200, ANSWER);

    const result = await checkClaudeToken(TOKEN, { fetch });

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
    const check = claudeTokenCheckFromEnv({ FACTORY_FAKE_CLAUDE_CHECK: "1", ASSISTANT_MODEL: "claude-opus-5-5" });

    expect(await check(TOKEN)).toEqual({ ok: true, message: "Claude took the token." });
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
      const result = await checkClaudeToken(TOKEN, claude(status, body));
      expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    }
  });

  it("counts a rate limit as a token that works: Claude knew whose it was", async () => {
    const result = await checkClaudeToken(TOKEN, claude(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }));

    expect(result).toEqual({ ok: true, message: "Claude took the token, but is rate-limiting it right now." });
  });

  it("says when Claude can't be reached", async () => {
    const result = await checkClaudeToken(TOKEN, {
      fetch: async () => {
        throw new TypeError("getaddrinfo ENOTFOUND api.anthropic.com");
      },
    });

    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^Couldn't reach Claude/) });
  });

  it("refuses a Console API key without asking Claude: the Assistant's token comes from claude setup-token", async () => {
    const { fetch, requests } = claude(200, ANSWER);

    const result = await checkClaudeToken("sk-ant-api03-PLANTED", { fetch });

    expect(result).toEqual({ ok: false, message: "That's a Console API key, not a Claude token. Make a token with `claude setup-token`." });
    expect(requests).toEqual([]);
  });

  it("checks against a fake Claude with FACTORY_FAKE_CLAUDE_CHECK=1, which refuses tokens that say so and reaches nothing", async () => {
    const fake = claudeTokenCheckFromEnv({ FACTORY_FAKE_CLAUDE_CHECK: "1" });

    expect(await fake("sk-ant-oat01-e2e-good")).toEqual({ ok: true, message: "Claude took the token." });
    expect(await fake("sk-ant-oat01-e2e-refused")).toMatchObject({ ok: false, message: expect.stringMatching(/refused the token/) });
    const response = await fakeClaudeFetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { authorization: "Bearer x" }, body: JSON.stringify({ model: "claude-haiku-5-5" }) });
    expect(response.status).toBe(200);
  });
});
