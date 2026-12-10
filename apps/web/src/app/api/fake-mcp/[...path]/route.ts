import type { McpToolDefinition } from "@software-factory/assistant/fake-mcp";
import { fakeMcpOn, getFakeMcp } from "@/server/mcp-connections";

export const dynamic = "force-dynamic";

// Test-only, with FACTORY_FAKE_MCP=1: a remote MCP server for every MCP
// connection, at `/api/fake-mcp/<host>/<path>`, for the Assistant gateway to
// reach on loopback (ASSISTANT_MCP_TEST_BASE). It answers without the
// owner's session, as an MCP server answers the gateway.

type Context = { params: Promise<{ path: string[] }> };

async function answer(request: Request, { params }: Context): Promise<Response> {
  if (!fakeMcpOn()) return new Response(null, { status: 404 });
  const [host = ""] = (await params).path;
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => (headers[name] = value));
  const reply = await getFakeMcp(host).handle({ method: request.method, headers, body: request.method === "POST" ? await request.text() : "" });
  return new Response(reply.body === "" ? null : reply.body, { status: reply.status, headers: { ...reply.headers, "cache-control": "no-store" } });
}

export const POST = answer;
export const DELETE = answer;

/**
 * Test-only, PUT `/api/fake-mcp/<host>` with `{"requireHeader": {"name",
 * "value"}}`: the fake for that host answers 401 to any request without that
 * header holding that value, as a server taking an API key; `{}` takes the
 * requirement off. The end-to-end tests plant a token this way.
 *
 * With `{"setTool": <definition>}` and/or `{"removeTool": "<name>"}`
 * instead, the fake changes or adds that tool, or stops listing one, as a
 * server changing its tools after the owner pinned them; any header
 * requirement stays as it was.
 */
export async function PUT(request: Request, { params }: Context): Promise<Response> {
  if (!fakeMcpOn()) return new Response(null, { status: 404 });
  const [host = "", ...rest] = (await params).path;
  if (rest.length > 0) return new Response(null, { status: 404 });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as { requireHeader?: { name?: unknown; value?: unknown }; setTool?: unknown; removeTool?: unknown };
  if (body.setTool !== undefined || body.removeTool !== undefined) {
    const tool = toolDefinition(body.setTool);
    if (body.setTool !== undefined && tool === undefined) return new Response(null, { status: 400 });
    if (tool !== undefined) getFakeMcp(host).setTool(tool);
    if (typeof body.removeTool === "string") getFakeMcp(host).removeTool(body.removeTool);
    return new Response(null, { status: 204 });
  }
  const { requireHeader } = body;
  const { name, value } = requireHeader ?? {};
  getFakeMcp(host).requireHeader = typeof name === "string" && typeof value === "string" ? { name: name.toLowerCase(), value } : undefined;
  return new Response(null, { status: 204 });
}

/** A tool's definition as a test sends it: a name, an input schema object and an optional description. */
function toolDefinition(value: unknown): McpToolDefinition | undefined {
  const { name, description, inputSchema } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof name !== "string" || name === "" || typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) return undefined;
  return { name, ...(typeof description === "string" && { description }), inputSchema: inputSchema as McpToolDefinition["inputSchema"] };
}
