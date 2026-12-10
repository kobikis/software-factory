/**
 * The network under the gateway's MCP client (mcp-client.ts): resolves names,
 * and sends each request to the address the client already checked, never
 * resolving the name again. TLS still checks the certificate against the
 * URL's name. Nothing of the Assistant's request crosses: only the client's
 * own headers.
 */
import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import type { McpHttpRequest, McpHttpResponse, McpTransport } from "./mcp-client.ts";

/** How long one request may sit idle before it's given up. */
const IDLE_TIMEOUT_MS = 20_000;

/** An address the test-only transport says every name resolves to: on the public internet, so the address rules pass. */
const TEST_ADDRESS = "93.184.215.14";

function send(client: typeof http | typeof https, url: string, request: McpHttpRequest, pinTo?: string): Promise<McpHttpResponse> {
  return new Promise((resolve, reject) => {
    const family = pinTo?.includes(":") ? 6 : 4;
    const outgoing = client.request(
      url,
      {
        method: request.method,
        headers: { ...request.headers, ...(request.body !== undefined && { "content-length": String(Buffer.byteLength(request.body)) }) },
        timeout: IDLE_TIMEOUT_MS,
        signal: request.signal,
        ...(pinTo !== undefined && {
          lookup: (_hostname: string, options: unknown, callback: unknown) => {
            if ((options as { all?: boolean }).all) (callback as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: pinTo, family }]);
            else (callback as (e: null, a: string, f: number) => void)(null, pinTo, family);
          },
        }),
      },
      (response) => {
        const headers: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(response.headers)) headers[name] = Array.isArray(value) ? value.join(", ") : value;
        resolve({ status: response.statusCode ?? 0, headers, body: response });
      },
    );
    outgoing.on("timeout", () => outgoing.destroy(new Error("The MCP server sat idle too long.")));
    outgoing.on("error", reject);
    outgoing.end(request.body);
  });
}

export const pinnedMcpTransport: McpTransport = {
  async resolve(hostname) {
    return (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
  },
  request(request) {
    return send(https, request.url, request, request.address);
  },
};

/**
 * Test-only: every connection's requests go to a fake MCP server on this
 * machine's loopback, at `<base>/<host><path>`, and every name resolves to
 * a public address. The factory hands the gateway a base only when it runs
 * with its fake (FACTORY_FAKE_MCP=1).
 */
export function loopbackMcpTransport(base: string): McpTransport {
  return {
    async resolve() {
      return [TEST_ADDRESS];
    },
    request(request) {
      const url = new URL(request.url);
      return send(http, `${base}/${url.hostname}${url.pathname}${url.search}`, request);
    },
  };
}
