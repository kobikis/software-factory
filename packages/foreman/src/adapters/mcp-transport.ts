/**
 * The network under the factory's MCP client (mcp-client.ts), restored from
 * spec #147: resolves names, and sends each request to the address the
 * client already checked, never resolving the name again. TLS still checks
 * the certificate against the URL's name. Only the client's own headers are
 * sent.
 */
import { lookup } from "node:dns/promises";
import * as https from "node:https";
import type { McpHttpRequest, McpHttpResponse, McpTransport } from "../ports/mcp-transport.ts";

/** How long one request may sit idle before it's given up. */
const IDLE_TIMEOUT_MS = 20_000;

function send(request: McpHttpRequest): Promise<McpHttpResponse> {
  return new Promise((resolve, reject) => {
    const pinTo = request.address;
    const family = pinTo.includes(":") ? 6 : 4;
    const outgoing = https.request(
      request.url,
      {
        method: request.method,
        headers: { ...request.headers, ...(request.body !== undefined && { "content-length": String(Buffer.byteLength(request.body)) }) },
        timeout: IDLE_TIMEOUT_MS,
        signal: request.signal,
        lookup: (_hostname: string, options: unknown, callback: unknown) => {
          if ((options as { all?: boolean }).all) (callback as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: pinTo, family }]);
          else (callback as (e: null, a: string, f: number) => void)(null, pinTo, family);
        },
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

/** HTTPS to the checked address, with the system's DNS. */
export const httpsMcpTransport: McpTransport = {
  async resolve(hostname) {
    return (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
  },
  request: send,
};
