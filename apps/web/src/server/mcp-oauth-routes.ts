import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { NextResponse } from "next/server";
import { getForeman } from "./foreman";
import { fakeMcpOn } from "./fake-mcp-flag";
import { isLoopbackHost } from "./loopback";
import { continueTo, cookie, requestOrigin } from "./oauth-callback";
import { isHttps } from "./owner-auth";

/**
 * An OAuth MCP connection's Connect (ADR-0023): start and callback, behind
 * the owner's session but for the callback, which checks its own attempt.
 * The Foreman keeps the attempt (state, PKCE verifier) in the server's
 * memory; the browser holds only the attempt's id, in a cookie scoped to
 * these routes, which the callback spends. Restored from spec #147.
 */

export const MCP_SIGN_IN_CALLBACK_PATH = "/api/connections/mcp/callback";
/** The browser's attempt cookie: only an attempt id, which means nothing outside this server's memory. */
export const MCP_SIGN_IN_COOKIE = "sf_mcp_sign_in";
export const MCP_SIGN_IN_COOKIE_PATH = "/api/connections/mcp";
/** How long the cookie lasts: the Foreman's ten minutes on the consent page. */
const MCP_SIGN_IN_COOKIE_SECONDS = 10 * 60;
/** Where the owner comes back to: the MCP connections on Factory settings. */
const BACK = SETTINGS_PAGES.factory;

/** Whether an authorization server may send the browser back to `origin`: HTTPS, or plain http on this machine's loopback (OAuth's rule for redirect URIs). */
function redirectable(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
  } catch {
    return false;
  }
}

/**
 * Where the owner's browser goes for the consent page: the URL itself; or,
 * with the test-only fake MCP servers (FACTORY_FAKE_MCP=1), which live in
 * this process, their stand-in at `/api/fake-mcp/<host><path>` here.
 */
function browserUrl(url: string, origin: string): string {
  if (!fakeMcpOn()) return url;
  const parsed = new URL(url);
  return `${origin}/api/fake-mcp/${parsed.hostname}${parsed.pathname}${parsed.search}`;
}

/** `POST /api/connections/mcp/start` with `{name}`: a fresh attempt, and the consent page for the browser to go to. */
export async function startMcpSignIn(request: Request, body: Record<string, unknown>): Promise<Response> {
  const origin = requestOrigin(request);
  if (!redirectable(origin)) {
    return NextResponse.json(
      { ok: false, error: "Connect from the factory's own machine (http://127.0.0.1) or over HTTPS: an authorization server sends the browser back only there." },
      { status: 400 },
    );
  }
  const started = await getForeman().startMcpSignIn({ name: String(body.name ?? ""), redirectUri: `${origin}${MCP_SIGN_IN_CALLBACK_PATH}` });
  if (!started.ok) return NextResponse.json({ ok: false, error: started.error }, { status: 400 });
  const response = NextResponse.json({ ok: true, url: browserUrl(started.url, origin) });
  // Lax, not Strict: the authorization server's redirect back is a top-level cross-site navigation.
  response.cookies.set(MCP_SIGN_IN_COOKIE, started.attemptId, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps(request),
    path: MCP_SIGN_IN_COOKIE_PATH,
    maxAge: MCP_SIGN_IN_COOKIE_SECONDS,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}

/**
 * `GET /api/connections/mcp/callback?code=…&state=…`: open without the
 * owner's session, which a cross-site redirect doesn't carry. Only the
 * browser that started the attempt holds its id, and only its state and its
 * PKCE verifier redeem the code. It goes back to Factory settings, naming
 * the connection and the outcome; the card says why when it failed.
 */
export async function finishMcpSignIn(request: Request): Promise<Response> {
  const result = await getForeman().finishMcpSignIn({ query: new URL(request.url).searchParams, attemptId: cookie(request, MCP_SIGN_IN_COOKIE) });
  const back = new URLSearchParams({ ...(result.name !== undefined && { mcp: result.name }), "sign-in": result.outcome });
  const response = continueTo(`${BACK.path}?${back}#mcp-connections`, BACK.title);
  response.cookies.set(MCP_SIGN_IN_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: isHttps(request), path: MCP_SIGN_IN_COOKIE_PATH, maxAge: 0 });
  response.headers.set("cache-control", "no-store");
  // The callback's URL holds the code.
  response.headers.set("referrer-policy", "no-referrer");
  return response;
}
