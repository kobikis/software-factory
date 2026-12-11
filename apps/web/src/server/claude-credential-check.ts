import Anthropic from "@anthropic-ai/sdk";
import type { ClaudeAccountCheckResult } from "@software-factory/foreman";

/**
 * One of the Assistant's Claude credentials: a Console API key (the
 * recommended one), or a Claude subscription token from `claude setup-token`
 * (personal use only, under Anthropic's terms).
 */
export interface ClaudeCredential {
  readonly kind: "api-key" | "oauth-token";
  readonly value: string;
}

/** What a check of the Assistant's Claude credential found, in words for the owner. Never holds the credential. */
export type ClaudeCredentialCheckResult = { readonly ok: boolean; readonly message: string };

/** Checks a Claude credential with Claude. */
export type ClaudeCredentialCheck = (credential: ClaudeCredential) => Promise<ClaudeCredentialCheckResult>;

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** How the owner's words name each kind. */
const NAMED: Readonly<Record<ClaudeCredential["kind"], string>> = { "api-key": "the API key", "oauth-token": "the token" };

/** A Claude subscription token (`claude setup-token` makes them): never an API key. */
export function isSubscriptionToken(value: string): boolean {
  return value.startsWith("sk-ant-oat");
}

/**
 * Why `value` can't be an Anthropic API key, if it can't: a subscription
 * token, or not an Anthropic key at all. Any other `sk-ant-` key is left to
 * Claude to decide (they don't all start `sk-ant-api`). The words never repeat it.
 */
export function apiKeyProblem(value: string): string | undefined {
  if (isSubscriptionToken(value)) {
    return "That's a Claude subscription token, not an Anthropic API key. Make an API key in the Claude Console (or pick the subscription token option).";
  }
  return value.startsWith("sk-ant-") ? undefined : "That isn't an Anthropic API key (they start sk-ant-). Make one in the Claude Console.";
}

/** Why `token` can't be the Assistant's subscription token because it is a Console API key, if it is one. The words never repeat it. */
export function consoleKeyProblem(token: string): string | undefined {
  return token.startsWith("sk-ant-") && !isSubscriptionToken(token) ? "That's a Console API key: paste it as the API key, the recommended option, not as a subscription token." : undefined;
}

/** Why `credential` can't be checked or saved as its kind, if it can't. */
export function credentialKindProblem(credential: ClaudeCredential): string | undefined {
  return credential.kind === "api-key" ? apiKeyProblem(credential.value) : consoleKeyProblem(credential.value);
}

/** The cheapest model: one token in reply costs a fraction of a cent. */
const CHECK_MODEL = "claude-haiku-5-5";

/**
 * Sends Claude one minimal request (the cheapest model, a one-word prompt,
 * one token back) with the credential as the Agent SDK sends it (an API key
 * as `x-api-key`, a token from `claude setup-token` as an OAuth bearer), and
 * says whether Claude took it. The credential goes only into this request's
 * header: never into the env, a command line or a log line. Only the owner's
 * Check button runs it.
 */
export async function checkClaudeCredential(credential: ClaudeCredential, { fetch }: { readonly fetch?: Fetch } = {}): Promise<ClaudeCredentialCheckResult> {
  const wrongKind = credentialKindProblem(credential);
  if (wrongKind !== undefined) return { ok: false, message: wrongKind };
  const refused = await askClaude(credential, fetch);
  return refused === undefined ? { ok: true, message: `Claude took ${NAMED[credential.kind]}.` } : failure(refused.error, credential);
}

/** One minimal request to Claude with the credential: nothing when Claude answered, else what it threw. */
async function askClaude(credential: ClaudeCredential, fetch: Fetch | undefined): Promise<{ readonly error: unknown } | undefined> {
  const apiKey = credential.kind === "api-key";
  const client = new Anthropic({
    // An API key goes as Anthropic documents it, x-api-key, whatever this SDK's version would do with `apiKey`.
    ...(apiKey ? { apiKey: null, authToken: null, defaultHeaders: { "x-api-key": credential.value } } : { authToken: credential.value, apiKey: null }),
    // Explicit, so nothing in the server's env (ANTHROPIC_BASE_URL, a profile) changes where the credential goes.
    baseURL: "https://api.anthropic.com",
    maxRetries: 0,
    timeout: 30_000,
    // The SDK logs nothing of its own: its log lines could carry a request.
    logLevel: "off",
    ...(fetch !== undefined && { fetch }),
  });
  try {
    await client.beta.messages.create({
      model: CHECK_MODEL,
      max_tokens: 1,
      messages: [{ role: "user", content: "Hi" }],
      ...(!apiKey && { betas: ["oauth-2025-04-20"] }),
    });
    return undefined;
  } catch (error) {
    return { error };
  }
}

/**
 * Whether Claude takes the factory's Claude credential now, the one a new
 * Run would take, for Resume on a Claude account item: the same minimal
 * request as the card's Check, sorted into the account hold's reasons. A
 * rate limit counts as a yes (Claude knew the credential); an answer Claude
 * couldn't give, or a request that didn't reach it, is `unreachable`. The
 * words never repeat the credential.
 */
export async function checkClaudeAccount(credential: ClaudeCredential | undefined, { fetch }: { readonly fetch?: Fetch } = {}): Promise<ClaudeAccountCheckResult> {
  if (credential === undefined) {
    return {
      ok: false,
      refusal: "credential",
      message:
        "The factory has no Claude credential. Set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN in the env file, or paste an API key on Factory settings → Claude for the factory.",
    };
  }
  const wrongKind = credentialKindProblem(credential);
  if (wrongKind !== undefined) return { ok: false, refusal: "credential", message: wrongKind };
  const refused = await askClaude(credential, fetch);
  if (refused === undefined || refused.error instanceof Anthropic.RateLimitError) return { ok: true };
  const { error } = refused;
  const { message } = failure(error, credential);
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { ok: false, refusal: "credential", message };
  if (error instanceof Anthropic.APIError && isCreditError(error)) {
    return { ok: false, refusal: "credit", message: scrubbed(`Claude says the credit ran out: ${apiMessage(error)}`, credential) };
  }
  return { ok: false, refusal: "unreachable", message };
}

/** Claude's answer when the account has no credit left: "Your credit balance is too low…", or a billing error. */
function isCreditError(error: InstanceType<typeof Anthropic.APIError>): boolean {
  const body = error.error as { error?: { type?: unknown } } | undefined;
  return error.status === 402 || body?.error?.type === "billing_error" || /credit balance/i.test(apiMessage(error));
}

/** `text` without the credential, cut short. */
function scrubbed(text: string, credential: ClaudeCredential): string {
  return text.split(credential.value).join(`[${NAMED[credential.kind]}]`).slice(0, 200);
}

function failure(error: unknown, credential: ClaudeCredential): ClaudeCredentialCheckResult {
  const named = NAMED[credential.kind];
  const scrub = (text: string) => scrubbed(text, credential);
  const apiKey = credential.kind === "api-key";
  if (error instanceof Anthropic.RateLimitError) return { ok: true, message: `Claude took ${named}, but is rate-limiting it right now.` };
  if (error instanceof Anthropic.AuthenticationError) {
    return {
      ok: false,
      message: apiKey
        ? "Claude refused the API key: it's wrong or revoked. Make a new one in the Claude Console."
        : "Claude refused the token: it's wrong, expired or revoked. Make a new one with `claude setup-token`.",
    };
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return {
      ok: false,
      message: apiKey
        ? "Claude knows the API key but won't let this API key make requests. Check its workspace and billing in the Claude Console."
        : "Claude knows the token but won't let this token make requests. Check the Claude subscription it belongs to.",
    };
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
 * end-to-end tests): it reaches nothing, refuses a credential (bearer token
 * or API key) with "refused" in it as Claude refuses a revoked one, answers
 * one with "no-credit" in it as Claude answers an account out of credit, and
 * takes any other. It answers only a check on the cheapest model, so a check that
 * used the Assistant's own model would fail.
 */
export async function fakeClaudeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const { model } = (await request.json().catch(() => ({}))) as { model?: unknown };
  if (model !== CHECK_MODEL) {
    return json(400, { type: "error", error: { type: "invalid_request_error", message: `The fake Claude answers only checks on ${CHECK_MODEL}.` } });
  }
  const credential = `${request.headers.get("authorization") ?? ""} ${request.headers.get("x-api-key") ?? ""}`;
  if (credential.includes("refused")) {
    return json(401, { type: "error", error: { type: "authentication_error", message: "Invalid credential" } });
  }
  if (credential.includes("no-credit")) {
    return json(400, {
      type: "error",
      error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." },
    });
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
export function claudeCredentialCheckFromEnv(env: Readonly<Record<string, string | undefined>>): ClaudeCredentialCheck {
  const fake = env.FACTORY_FAKE_CLAUDE_CHECK === "1";
  return (credential) => checkClaudeCredential(credential, fake ? { fetch: fakeClaudeFetch } : {});
}
