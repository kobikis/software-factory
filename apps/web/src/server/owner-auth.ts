import { createHmac, timingSafeEqual } from "node:crypto";
import { fakeGitHubAssistantOn } from "./fake-github-flag";
import { fakeGoogleAssistantOn } from "./fake-google-flag";
import { fakeMcpOn } from "./fake-mcp-flag";
import { fakeSkillSourceOn } from "./fake-skill-source-flag";
import { isLoopbackHost } from "./loopback";

/** The cookie that proves the owner logged in on this browser. */
export const OWNER_SESSION_COOKIE = "sf_owner";

/** Long enough to be a generated secret (`openssl rand -hex 32` gives 64 characters). */
const MIN_TOKEN_LENGTH = 32;

export type OwnerAuthPolicy =
  | { readonly mode: "token"; readonly token: string }
  /** Loopback with canned agents (`make dev`): nothing on this machine can act as an agent, so no login. */
  | { readonly mode: "open" }
  | { readonly mode: "refuse"; readonly reason: string };

/**
 * Who may use the UI and its API. Agents in their sandboxes reach this server
 * (for the Brain's MCP server), so with real agents, or anywhere beyond
 * loopback, every page and route but `/api/mcp` needs the owner's login, made
 * with FACTORY_OWNER_TOKEN. The listen address comes from FACTORY_LISTEN_HOST,
 * which the service launcher sets; `npm run dev` and `start` listen on 127.0.0.1.
 */
export function ownerAuthPolicy(env: Readonly<Record<string, string | undefined>>): OwnerAuthPolicy {
  const host = env.FACTORY_LISTEN_HOST?.trim() || "127.0.0.1";
  if (env.FACTORY_FAKE_GOOGLE_LOGIN === "1" && (env.FACTORY_AGENT_RUNNER === "sandcastle" || !isLoopbackHost(host))) {
    // The fake signs anyone in as any address: it is for the end-to-end tests only.
    return { mode: "refuse", reason: "FACTORY_FAKE_GOOGLE_LOGIN is a test-only fake Google: never use it with real agents or beyond loopback." };
  }
  if (fakeGoogleAssistantOn(env) && (env.FACTORY_AGENT_RUNNER === "sandcastle" || !isLoopbackHost(host))) {
    // Its consent page and APIs answer without a login: they are for the end-to-end tests only.
    return { mode: "refuse", reason: "FACTORY_FAKE_GOOGLE_ASSISTANT is a test-only fake Google: never use it with real agents or beyond loopback." };
  }
  if (fakeGitHubAssistantOn(env) && (env.FACTORY_AGENT_RUNNER === "sandcastle" || !isLoopbackHost(host))) {
    // Its API answers without a login: it is for the end-to-end tests only.
    return { mode: "refuse", reason: "FACTORY_FAKE_GITHUB_ASSISTANT is a test-only fake GitHub: never use it with real agents or beyond loopback." };
  }
  if (fakeMcpOn(env) && (env.FACTORY_AGENT_RUNNER === "sandcastle" || !isLoopbackHost(host))) {
    // It answers without a login, and its DNS says every name is public: it is for the end-to-end tests only.
    return { mode: "refuse", reason: "FACTORY_FAKE_MCP is a test-only fake MCP server: never use it with real agents or beyond loopback." };
  }
  if (fakeSkillSourceOn(env) && (env.FACTORY_AGENT_RUNNER === "sandcastle" || !isLoopbackHost(host))) {
    // Its made-up Skills, scripts among them, could reach real Runs: it is for the end-to-end tests only.
    return { mode: "refuse", reason: "FACTORY_FAKE_SKILL_SOURCE is a test-only fake GitHub for Skills: never use it with real agents or beyond loopback." };
  }
  const token = env.FACTORY_OWNER_TOKEN?.trim() ?? "";
  if (token !== "") {
    if (token.length < MIN_TOKEN_LENGTH) {
      return { mode: "refuse", reason: `FACTORY_OWNER_TOKEN is too short: use at least ${MIN_TOKEN_LENGTH} characters (openssl rand -hex 32).` };
    }
    return { mode: "token", token };
  }
  if (env.FACTORY_AGENT_RUNNER === "sandcastle") {
    return { mode: "refuse", reason: "FACTORY_OWNER_TOKEN is not set: real agents can reach this server, so it needs the owner's login." };
  }
  if (!isLoopbackHost(host)) {
    return { mode: "refuse", reason: `FACTORY_OWNER_TOKEN is not set and the UI listens on ${host}, beyond loopback.` };
  }
  return { mode: "open" };
}

/** The session cookie's value: an HMAC keyed by the token, so the cookie never holds the token itself. */
export function ownerSessionValue(token: string): string {
  return createHmac("sha256", token).update("software-factory owner session v1").digest("hex");
}

/** Whether the browser reached this server over https (directly, or through `tailscale serve`). */
export function isHttps(request: Request): boolean {
  return new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

interface CookieJar {
  set(name: string, value: string, options: { httpOnly: boolean; sameSite: "strict" | "lax"; secure: boolean; path: string; maxAge: number }): unknown;
}

/** Sets the owner's session cookie, the same for every way of logging in (owner token or Google). */
export function setOwnerSession(response: { readonly cookies: CookieJar }, request: Request, token: string): void {
  response.cookies.set(OWNER_SESSION_COOKIE, ownerSessionValue(token), {
    httpOnly: true,
    sameSite: "strict",
    secure: isHttps(request),
    path: "/",
    maxAge: 60 * 60 * 24 * 90,
  });
}

export function isOwnerSession(cookie: string | undefined, token: string): boolean {
  return cookie !== undefined && sameSecret(cookie, ownerSessionValue(token));
}

/** Whether an `Authorization` header carries exactly this bearer token. */
export function hasBearerToken(authorization: string | null | undefined, token: string): boolean {
  const presented = /^Bearer (.+)$/.exec(authorization ?? "")?.[1];
  return presented !== undefined && sameSecret(presented, token);
}

/**
 * `path` on the host the browser asked for (its Host header), not the name
 * Next knows itself by (localhost for 127.0.0.1), so a cookie set on the way
 * stays with the browser's host.
 */
export function onRequestedHost(path: string, request: Request): URL {
  const url = new URL(request.url);
  const host = request.headers.get("host");
  return new URL(path, host ? `${url.protocol}//${host}` : url);
}

const RETURN_PATH_BASE = "http://factory.invalid";

/**
 * Where a login may send the owner afterwards: only a path on this server.
 * Anything else, including what a browser would read as another host
 * (`//host`, backslashes, tabs or newlines the URL parser drops), is `/`.
 */
export function returnPath(next: unknown): string {
  // Control characters and backslashes have no place in a path, and URL parsers drop or rewrite them.
  if (typeof next !== "string" || !next.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(next)) return "/";
  let url: URL;
  try {
    url = new URL(next, RETURN_PATH_BASE);
  } catch {
    return "/";
  }
  return url.origin === RETURN_PATH_BASE ? `${url.pathname}${url.search}${url.hash}` : "/";
}

/** Compares two secrets in constant time. */
export function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
