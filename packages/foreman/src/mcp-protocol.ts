/**
 * MCP as the factory speaks it (ADR-0023): the shapes the MCP client
 * (mcp-client.ts), the fake MCP server (fakes/fake-mcp.ts) and the MCP
 * connections module (mcp-connections.ts) share. Plain values and types
 * only, importing nothing, so browser code can take the types too.
 * Restored from spec #147's gateway-protocol.ts, without the Assistant's
 * parts.
 */

/** How a connection signs in to its server. */
export type McpSignIn = "none" | "header-token" | "oauth";

/** How an OAuth client proves itself at the token endpoint: a public client (none), or its secret in a Basic header or the form. */
export type McpOAuthClientAuth = "none" | "client_secret_basic" | "client_secret_post";

/** A tool's three-way switch: Off reaches nothing, Ask waits for the owner's approval of each call, On runs it. */
export type McpToolSwitch = "off" | "ask" | "on";

/** A tool as an MCP server defines it, as far as the factory uses it: what a pin holds. */
export interface McpToolDefinition {
  readonly name: string;
  readonly description?: string;
  /** The tool's input JSON Schema, as the server gave it. */
  readonly inputSchema: { readonly [key: string]: unknown };
}

/**
 * How the MCP client signs in to a server: it adds this to every request,
 * and never says it anywhere else. A header token as the owner pasted it,
 * or an OAuth connection's access token (sent as `Authorization: Bearer …`),
 * which the MCP connections module refreshes; never the refresh token.
 */
export type McpCredential =
  | {
      readonly kind: "header-token";
      /** The header the token goes in, as the owner named it; none for `Authorization: Bearer …`. */
      readonly header?: string;
      readonly token: string;
    }
  | { readonly kind: "oauth"; readonly token: string };

/** One server as the MCP client reaches it: its URL and the credential, if any. Never in a view, an event or a log. */
export interface McpServerAccess {
  /** HTTPS on a public address; the client checks it again after DNS. */
  readonly url: string;
  readonly credential?: McpCredential;
}

/**
 * Why the MCP client didn't list (or call) a server's tools:
 * - `refused-host`: the URL isn't HTTPS, or its name or an address it resolves to isn't on the public internet;
 * - `server-refused`: the server answered 401 or 403;
 * - `sign-in-expired`: an OAuth connection's authorization server refused its refresh token: the owner connects again;
 * - `unreachable`: the name didn't resolve, or the server couldn't be reached;
 * - `timeout`: the server took too long;
 * - `server-error`: the server answered, but not as an MCP server would (an error, a redirect, too much, not JSON-RPC).
 */
export type McpRefusal = "refused-host" | "server-refused" | "sign-in-expired" | "unreachable" | "timeout" | "server-error";

/** What came of listing a server's tools: their definitions, in the server's order, or why not, in words for the owner. */
export type McpToolsResult =
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[] }
  | { readonly ok: false; readonly refusal: McpRefusal; readonly reason: string };

/** One piece of a tool's result: a text, or only the type of anything else (an image, audio, a resource), never its data. */
export type McpCallContent = { readonly type: "text"; readonly text: string } | { readonly type: string; readonly text?: undefined };

/** What a tool call answered: its content, and whether the server says the tool failed. */
export interface McpCallAnswer {
  readonly isError: boolean;
  readonly content: readonly McpCallContent[];
}

/** What came of a tool call: the answer, or why the client didn't get one. */
export type McpCallResult = ({ readonly ok: true } & McpCallAnswer) | { readonly ok: false; readonly refusal: McpRefusal; readonly reason: string };

/** The headers a credential adds to every request to its server. */
export function mcpCredentialHeaders(credential: McpCredential | undefined): Record<string, string> {
  if (credential === undefined) return {};
  if (credential.kind === "oauth" || credential.header === undefined) return { authorization: `Bearer ${credential.token}` };
  return { [credential.header.toLowerCase()]: credential.token };
}

/** The longest tool name the factory takes from a server, as MCP allows it. */
export const MCP_TOOL_NAME_LIMIT = 128;

/**
 * A tool's definition, field by field, or nothing: a name (one line of
 * printable text, at most 128 characters), an optional description and an
 * input schema that is a JSON object. Anything else a server sends with it
 * (a title, annotations, an output schema) is left out.
 */
export function checkMcpToolDefinition(value: unknown): McpToolDefinition | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { name, description, inputSchema } = value as Record<string, unknown>;
  if (typeof name !== "string" || name === "" || name.length > MCP_TOOL_NAME_LIMIT || !/^[\x21-\x7e]+$/.test(name)) return undefined;
  if (typeof inputSchema !== "object" || inputSchema === null || Array.isArray(inputSchema)) return undefined;
  return { name, ...(typeof description === "string" && { description }), inputSchema: inputSchema as McpToolDefinition["inputSchema"] };
}

/** JSON with every object's keys in order: how two definitions are compared, so key order never counts as a change. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonicalJson(inner)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** A definition as compared and pinned: its name, description and input schema, nothing else. */
export function mcpDefinitionOf(value: McpToolDefinition): McpToolDefinition {
  return { name: value.name, ...(value.description !== undefined && { description: value.description }), inputSchema: value.inputSchema };
}

/** Whether two definitions are the same tool as a pin compares them. */
export function sameMcpDefinition(a: McpToolDefinition, b: McpToolDefinition): boolean {
  return canonicalJson(mcpDefinitionOf(a)) === canonicalJson(mcpDefinitionOf(b));
}
