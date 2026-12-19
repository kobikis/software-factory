import type { McpToolDefinition } from "@software-factory/foreman";
import { fakeMcpOn, getFakeMcpServers } from "@/server/mcp-connections";

export const dynamic = "force-dynamic";

/**
 * Test-only, with FACTORY_FAKE_MCP=1: changes the fake MCP server for one
 * host, as the end-to-end tests set it up. PUT `/api/fake-mcp/<host>` with
 * any of:
 * - `{"requireHeader": {"name", "value"}}`: answer 401 to any request
 *   without that header holding that value, as a server taking an API key
 *   (`{"requireHeader": null}` takes it off);
 * - `{"setTool": <definition>}` and/or `{"removeTool": "<name>"}`: change
 *   or add a tool, or stop listing one, as a server changing its tools;
 * - `{"redirect": "<url>"}`: answer every request with a redirect there
 *   (`null` stops);
 * - `{"oauth": {"register"?, "rotate"?}}`: take OAuth access tokens only,
 *   from its own fake authorization server (`register: false` offers no
 *   client registration; `rotate: true` rotates refresh tokens), and
 *   `{"oauth": "expire"}` ends every grant, as an expired sign-in;
 * - `{"oauthClient": {"id", "secret"?, "redirectUri"}}`: a client the owner
 *   registered with that authorization server by hand, to paste on the card.
 * The fakes live in the factory's own process: the Foreman's MCP client
 * reaches them through its McpTransport port, never over the network.
 */
type Context = { params: Promise<{ path: string[] }> };

export async function PUT(request: Request, { params }: Context): Promise<Response> {
  if (!fakeMcpOn()) return new Response(null, { status: 404 });
  const [host = "", ...rest] = (await params).path;
  if (host === "" || rest.length > 0) return new Response(null, { status: 404 });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const server = getFakeMcpServers().server(host);
  if (body.oauth === "expire") server.oauth?.expire();
  else if (typeof body.oauth === "object" && body.oauth !== null) {
    const { register, rotate } = body.oauth as { register?: unknown; rotate?: unknown };
    const authorization = server.oauth ?? server.useOAuth();
    authorization.register = register !== false;
    authorization.rotate = rotate === true;
  }
  if (typeof body.oauthClient === "object" && body.oauthClient !== null) {
    const { id, secret, redirectUri } = body.oauthClient as { id?: unknown; secret?: unknown; redirectUri?: unknown };
    if (typeof id !== "string" || typeof redirectUri !== "string" || (secret !== undefined && typeof secret !== "string")) return new Response(null, { status: 400 });
    (server.oauth ?? server.useOAuth()).addClient(id, { ...(secret !== undefined && { secret }), redirectUris: [redirectUri] });
  }
  if ("requireHeader" in body) {
    const { name, value } = (body.requireHeader ?? {}) as { name?: unknown; value?: unknown };
    server.requireHeader = typeof name === "string" && typeof value === "string" ? { name: name.toLowerCase(), value } : undefined;
  }
  if ("redirect" in body) server.redirect = typeof body.redirect === "string" ? body.redirect : undefined;
  if (body.setTool !== undefined) {
    const tool = toolDefinition(body.setTool);
    if (tool === undefined) return new Response(null, { status: 400 });
    server.setTool(tool);
  }
  if (typeof body.removeTool === "string") server.removeTool(body.removeTool);
  return new Response(null, { status: 204 });
}

/**
 * Test-only, with FACTORY_FAKE_MCP=1: the fake authorization server's
 * consent page for the owner's browser, GET `/api/fake-mcp/<host>/authorize?…`
 * (and its Allow and Deny, `…/decide?…`), as the start route points the
 * browser here in place of `https://<host>/authorize`. Behind the owner's
 * session like every page; it answers only a host set up with `oauth`.
 */
export async function GET(request: Request, { params }: Context): Promise<Response> {
  if (!fakeMcpOn()) return new Response(null, { status: 404 });
  const [host = "", ...rest] = (await params).path;
  const oauth = getFakeMcpServers().servers.get(host)?.oauth;
  const page = rest.at(-1);
  if (oauth === undefined || rest.length !== 1 || (page !== "authorize" && page !== "decide")) return new Response(null, { status: 404 });
  // The URL as the authorization server published it, before this route stood in for the host.
  const answer = oauth.handle({ method: "GET", url: `https://${host}/${page}${new URL(request.url).search}`, headers: {}, body: "" });
  if (answer === undefined) return new Response(null, { status: 404 });
  return new Response(answer.body === "" ? null : answer.body, { status: answer.status, headers: { ...answer.headers, "cache-control": "no-store" } });
}

/** A tool's definition as a test sends it: a name, an input schema object and an optional description. */
function toolDefinition(value: unknown): McpToolDefinition | undefined {
  const { name, description, inputSchema } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof name !== "string" || name === "" || typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) return undefined;
  return { name, ...(typeof description === "string" && { description }), inputSchema: inputSchema as McpToolDefinition["inputSchema"] };
}
