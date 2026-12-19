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
 *   (`null` stops).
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

/** A tool's definition as a test sends it: a name, an input schema object and an optional description. */
function toolDefinition(value: unknown): McpToolDefinition | undefined {
  const { name, description, inputSchema } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof name !== "string" || name === "" || typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) return undefined;
  return { name, ...(typeof description === "string" && { description }), inputSchema: inputSchema as McpToolDefinition["inputSchema"] };
}
