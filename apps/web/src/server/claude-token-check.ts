import Anthropic from "@anthropic-ai/sdk";

/** What a check of the Assistant's Claude token found, in words for the owner. Never holds the token. */
export type ClaudeTokenCheckResult = { readonly ok: boolean; readonly message: string };

/** Checks a Claude token with Claude. */
export type ClaudeTokenCheck = (token: string) => Promise<ClaudeTokenCheckResult>;

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Why `token` is a Console API key and not a Claude token, if it is one. The words never repeat it. */
export function consoleKeyProblem(token: string): string | undefined {
  return token.startsWith("sk-ant-api") ? "That's a Console API key, not a Claude token. Make a token with `claude setup-token`." : undefined;
}

/** The cheapest model: one token in reply costs a fraction of a cent. */
const CHECK_MODEL = "claude-haiku-5-5";

/**
 * Sends Claude one minimal request (the cheapest model, a one-word prompt,
 * one token back) with `token` as an OAuth bearer, as the Agent SDK sends a
 * token from `claude setup-token`, and says whether Claude took it. The token
 * goes only into this request's Authorization header: never into the env, a
 * command line or a log line. Only the owner's Check button runs it.
 */
export async function checkClaudeToken(token: string, { fetch }: { readonly fetch?: Fetch } = {}): Promise<ClaudeTokenCheckResult> {
  const consoleKey = consoleKeyProblem(token);
  if (consoleKey !== undefined) return { ok: false, message: consoleKey };
  const client = new Anthropic({
    authToken: token,
    // Explicit, so nothing in the server's env (ANTHROPIC_BASE_URL, a profile) changes where the token goes.
    baseURL: "https://api.anthropic.com",
    maxRetries: 0,
    timeout: 30_000,
    ...(fetch !== undefined && { fetch }),
  });
  try {
    await client.beta.messages.create({
      model: CHECK_MODEL,
      max_tokens: 1,
      messages: [{ role: "user", content: "Hi" }],
      betas: ["oauth-2025-04-20"],
    });
    return { ok: true, message: "Claude took the token." };
  } catch (error) {
    return failure(error, token);
  }
}

function failure(error: unknown, token: string): ClaudeTokenCheckResult {
  const scrub = (text: string) => text.split(token).join("[the token]").slice(0, 200);
  if (error instanceof Anthropic.RateLimitError) return { ok: true, message: "Claude took the token, but is rate-limiting it right now." };
  if (error instanceof Anthropic.AuthenticationError) {
    return { ok: false, message: "Claude refused the token: it's wrong, expired or revoked. Make a new one with `claude setup-token`." };
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return { ok: false, message: "Claude knows the token but won't let this token make requests. Check the Claude subscription it belongs to." };
  }
  if (error instanceof Anthropic.APIConnectionError) return { ok: false, message: scrub(`Couldn't reach Claude: ${causeOf(error)}`) };
  if (error instanceof Anthropic.APIError && error.status !== undefined) {
    if (error.status >= 500) return { ok: false, message: `Claude couldn't answer the check (${error.status}). Try again in a minute.` };
    return { ok: false, message: scrub(`Claude answered the check with an error (${error.status}): ${apiMessage(error)}`) };
  }
  return { ok: false, message: scrub(`The check failed: ${error instanceof Error ? error.message : String(error)}`) };
}

function causeOf(error: Error): string {
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error ? cause.message : error.message;
}

/** The API's own words for the error, without the SDK's status prefix. */
function apiMessage(error: InstanceType<typeof Anthropic.APIError>): string {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  return typeof body?.error?.message === "string" ? body.error.message : error.message;
}

/**
 * A stand-in for Claude's Messages API, for FACTORY_FAKE_CLAUDE_CHECK=1 (the
 * end-to-end tests): it reaches nothing, refuses a token with "refused" in
 * it as Claude refuses a revoked one, and takes any other. It answers only a
 * check on the cheapest model, so a check that used the Assistant's own model
 * would fail.
 */
export async function fakeClaudeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const { model } = (await request.json().catch(() => ({}))) as { model?: unknown };
  if (model !== CHECK_MODEL) {
    return json(400, { type: "error", error: { type: "invalid_request_error", message: `The fake Claude answers only checks on ${CHECK_MODEL}.` } });
  }
  if (request.headers.get("authorization")?.includes("refused")) {
    return json(401, { type: "error", error: { type: "authentication_error", message: "Invalid bearer token" } });
  }
  return json(200, {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: CHECK_MODEL,
    content: [{ type: "text", text: "Hi" }],
    stop_reason: "max_tokens",
    stop_sequence: null,
    usage: { input_tokens: 8, output_tokens: 1 },
  });
}

/** The real check, or with FACTORY_FAKE_CLAUDE_CHECK=1 the same check against the fake Claude. */
export function claudeTokenCheckFromEnv(env: Readonly<Record<string, string | undefined>>): ClaudeTokenCheck {
  const fake = env.FACTORY_FAKE_CLAUDE_CHECK === "1";
  return (token) => checkClaudeToken(token, fake ? { fetch: fakeClaudeFetch } : {});
}
