import { NextResponse, type NextRequest } from "next/server";
import { fakeGitHubAssistantOn } from "@/server/fake-github-flag";
import { fakeGoogleAssistantOn } from "@/server/fake-google-flag";
import { fakeMcpOn } from "@/server/fake-mcp-flag";
import { isOwnerSession, onRequestedHost, OWNER_SESSION_COOKIE, ownerAuthPolicy } from "@/server/owner-auth";

/**
 * The owner's login in front of every page and `/api/*` route (README
 * "Owner login"). Agents reach this server from their sandboxes for the
 * Brain's MCP server, so nothing else may answer them: `/api/mcp` checks its
 * own bearer token instead, and only the login page and routes are open
 * (with the test-only fake Google's consent page when it is on). Google for
 * the Assistant's callback is open too: Google's cross-site redirect doesn't
 * carry the owner's Strict session, so the callback checks its own attempt.
 */
const OPEN_PATHS = new Set(["/api/mcp", "/login", "/api/login", "/api/auth/google/start", "/api/auth/google/callback", "/api/connections/google/callback", "/api/connections/mcp/callback"]);

export function proxy(request: NextRequest): NextResponse {
  const path = request.nextUrl.pathname;
  if (OPEN_PATHS.has(path)) return NextResponse.next();

  const policy = ownerAuthPolicy(process.env);
  if (policy.mode === "open") return NextResponse.next();
  if (policy.mode === "refuse") return new NextResponse(`The factory refuses to serve: ${policy.reason}`, { status: 503 });
  // ownerAuthPolicy refuses the fake Google with real agents or beyond loopback.
  if (path === "/api/fake-google/authorize" && process.env.FACTORY_FAKE_GOOGLE_LOGIN === "1") return NextResponse.next();
  // The Assistant's fake Google: its consent page, and the token refresh and APIs its process calls without a login.
  if (fakeGoogleAssistantOn() && (path === "/api/fake-google/authorize" || path.startsWith("/api/fake-google/assistant/"))) {
    return NextResponse.next();
  }
  // The Assistant's fake GitHub: the API its Assistant gateway reads, with a token rather than a login.
  if (fakeGitHubAssistantOn() && path.startsWith("/api/fake-github/api/")) return NextResponse.next();
  // The fake MCP server: what the Assistant gateway lists, as a remote server answers it, without a login.
  if (fakeMcpOn() && path.startsWith("/api/fake-mcp/")) return NextResponse.next();
  if (isOwnerSession(request.cookies.get(OWNER_SESSION_COOKIE)?.value, policy.token)) return NextResponse.next();

  if (path.startsWith("/api/")) return NextResponse.json({ ok: false, error: "Log in as the owner first." }, { status: 401 });
  const login = onRequestedHost(`/login?${new URLSearchParams({ next: `${path}${request.nextUrl.search}` })}`, request);
  return NextResponse.redirect(login, 303);
}

export const config = {
  // Next's own build assets and the tab icon (app/icon.svg, so the login page has it too) carry nothing of the factory's.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};
