import { fakeMcpOn, getFakeMcp } from "@/server/mcp-connections";

export const dynamic = "force-dynamic";

// Test-only, with FACTORY_FAKE_MCP=1: a remote MCP server for every MCP
// connection, at `/api/fake-mcp/<host>/<path>`, for the Assistant gateway to
// reach on loopback (ASSISTANT_MCP_TEST_BASE). It answers without the
// owner's session, as an MCP server answers the gateway. With OAuth on for a
// host, it is that server's authorization server too: its metadata, client
// registration, consent page (the owner's browser goes there) and token
// endpoint, which the factory and the gateway reach the same way.

type Context = { params: Promise<{ path: string[] }> };

async function answer(request: Request, { params }: Context): Promise<Response> {
  if (!fakeMcpOn()) return new Response(null, { status: 404 });
  const [host = "", ...rest] = (await params).path;
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => (headers[name] = value));
  // The URL as the gateway or the factory meant it, before the fake base stood in for the host.
  const url = `https://${host}/${rest.map(encodeURIComponent).join("/")}${new URL(request.url).search}`;
  const reply = await getFakeMcp(host).handle({ method: request.method, url, headers, body: request.method === "POST" ? await request.text() : "" });
  return new Response(reply.body === "" ? null : reply.body, { status: reply.status, headers: { ...reply.headers, "cache-control": "no-store" } });
}

export const GET = answer;
export const POST = answer;
export const DELETE = answer;

/**
 * Test-only, PUT `/api/fake-mcp/<host>` with `{"requireHeader": {"name",
 * "value"}}`: the fake for that host answers 401 to any request without that
 * header holding that value, as a server taking an API key; `{}` takes the
 * requirement off. With `{"oauth": {"register"?, "rotate"?}}` it takes OAuth
 * access tokens only, from its own fake authorization server (`register:
 * false` offers no client registration; `{"oauth": "expire"}` ends every
 * grant, as an expired sign-in). The end-to-end tests set it up this way.
 */
export async function PUT(request: Request, { params }: Context): Promise<Response> {
  if (!fakeMcpOn()) return new Response(null, { status: 404 });
  const [host = "", ...rest] = (await params).path;
  if (rest.length > 0) return new Response(null, { status: 404 });
  const { requireHeader, oauth } = ((await request.json().catch(() => ({}))) ?? {}) as { requireHeader?: { name?: unknown; value?: unknown }; oauth?: unknown };
  const server = getFakeMcp(host);
  if (oauth === "expire") {
    server.oauth?.expire();
    return new Response(null, { status: 204 });
  }
  if (typeof oauth === "object" && oauth !== null) {
    const { register, rotate } = oauth as { register?: unknown; rotate?: unknown };
    const authorization = server.oauth ?? server.useOAuth();
    authorization.register = register !== false;
    authorization.rotate = rotate === true;
    return new Response(null, { status: 204 });
  }
  const { name, value } = requireHeader ?? {};
  server.requireHeader = typeof name === "string" && typeof value === "string" ? { name: name.toLowerCase(), value } : undefined;
  return new Response(null, { status: 204 });
}
