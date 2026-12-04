import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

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
  const host = env.FACTORY_LISTEN_HOST?.trim() || "127.0.0.1";
  if (!isLoopback(host)) {
    return { mode: "refuse", reason: `FACTORY_OWNER_TOKEN is not set and the UI listens on ${host}, beyond loopback.` };
  }
  return { mode: "open" };
}

function isLoopback(host: string): boolean {
  if (host === "localhost") return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  if (isIP(host) === 6) return host === "::1" || host === "0:0:0:0:0:0:0:1";
  return false;
}

/** The session cookie's value: an HMAC keyed by the token, so the cookie never holds the token itself. */
export function ownerSessionValue(token: string): string {
  return createHmac("sha256", token).update("software-factory owner session v1").digest("hex");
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

/** Compares two secrets in constant time. */
export function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
