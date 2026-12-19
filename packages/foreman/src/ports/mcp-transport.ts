/**
 * How the factory's MCP client (mcp-client.ts) reaches an MCP server
 * (ADR-0023): DNS, and one HTTP request to an address the client already
 * checked, never resolving the name again and never following a redirect.
 * The Foreman checks a connection's URL with `resolve` when the owner saves
 * it, lists the server's tools through `request`, and signs in to an OAuth
 * connection's authorization server through it too (mcp-oauth.ts). In production it is
 * HTTPS on Node (adapters/mcp-transport.ts); tests and the end-to-end
 * server stand a fake MCP server behind it (fakes/fake-mcp.ts).
 */
export interface McpTransport {
  /** Every address the name resolves to. Rejects, or gives none, when it resolves to nothing. */
  resolve(hostname: string): Promise<readonly string[]>;
  /** One request to `url`, connecting to `address` (already checked), never following a redirect. */
  request(request: McpHttpRequest): Promise<McpHttpResponse>;
}

export interface McpHttpRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly url: string;
  readonly address: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Aborted when the client gives up: the request and its body stop. */
  readonly signal: AbortSignal;
}

export interface McpHttpResponse {
  readonly status: number;
  /** Header names in lowercase. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: AsyncIterable<Uint8Array | string>;
}
