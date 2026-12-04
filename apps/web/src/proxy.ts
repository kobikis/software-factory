import { NextResponse, type NextRequest } from "next/server";
import { isOwnerSession, onRequestedHost, OWNER_SESSION_COOKIE, ownerAuthPolicy } from "@/server/owner-auth";

/**
 * The owner's login in front of every page and `/api/*` route (README
 * "Owner login"). Agents reach this server from their sandboxes for the
 * Brain's MCP server, so nothing else may answer them: `/api/mcp` checks its
 * own bearer token instead, and only the login page and route are open.
 */
export function proxy(request: NextRequest): NextResponse {
  const path = request.nextUrl.pathname;
  if (path === "/api/mcp" || path === "/login" || path === "/api/login") return NextResponse.next();

  const policy = ownerAuthPolicy(process.env);
  if (policy.mode === "open") return NextResponse.next();
  if (policy.mode === "refuse") return new NextResponse(`The factory refuses to serve: ${policy.reason}`, { status: 503 });
  if (isOwnerSession(request.cookies.get(OWNER_SESSION_COOKIE)?.value, policy.token)) return NextResponse.next();

  if (path.startsWith("/api/")) return NextResponse.json({ ok: false, error: "Log in as the owner first." }, { status: 401 });
  const login = onRequestedHost(`/login?${new URLSearchParams({ next: `${path}${request.nextUrl.search}` })}`, request);
  return NextResponse.redirect(login, 303);
}

export const config = {
  // Next's own build assets carry nothing of the factory's.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
