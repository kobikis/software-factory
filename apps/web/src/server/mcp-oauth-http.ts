import type { OAuthHttp, OAuthHttpRequest, OAuthHttpResponse } from "@software-factory/foreman";
import * as https from "node:https";
import type { Env } from "./connection-changes";
import { fakeMcpOn } from "./fake-mcp-flag";
import { isLoopbackHost } from "./loopback";

/**
 * HTTPS for an MCP connection's OAuth sign-in (ADR-0017): the Foreman
 * checks each URL and its addresses, and this connects only to the address
 * it checked (TLS still checks the certificate against the URL's name),
 * follows no redirect, and reads at most 1 MB. It reaches authorization
 * servers and an MCP server's metadata, never an MCP server's tools.
 *
 * With the test-only fake MCP server (FACTORY_FAKE_MCP=1), every request
 * and the owner's browser go to it instead, on the factory's own loopback,
 * at `<ASSISTANT_MCP_TEST_BASE>/<host><path>`, as the Assistant gateway's do.
 */

/** The most of one answer read. */
const MAX_BYTES = 1_000_000;
/** How long one request may take. */
const TIMEOUT_MS = 20_000;

function pinned(request: OAuthHttpRequest): Promise<OAuthHttpResponse> {
  return new Promise((resolve, reject) => {
    const family = request.address.includes(":") ? 6 : 4;
    const outgoing = https.request(
      request.url,
      {
        method: request.method,
        headers: { ...request.headers, "user-agent": "software-factory", ...(request.body !== undefined && { "content-length": String(Buffer.byteLength(request.body)) }) },
        timeout: TIMEOUT_MS,
        lookup: (_hostname: string, options: unknown, callback: unknown) => {
          if ((options as { all?: boolean }).all) (callback as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: request.address, family }]);
          else (callback as (e: null, a: string, f: number) => void)(null, request.address, family);
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            response.destroy();
            reject(new Error("the answer was too large"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          const headers: Record<string, string | undefined> = {};
          for (const [name, value] of Object.entries(response.headers)) headers[name] = Array.isArray(value) ? value.join(", ") : value;
          resolve({ status: response.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString("utf8") });
        });
        response.on("error", reject);
      },
    );
    outgoing.on("timeout", () => outgoing.destroy(new Error("it took too long to answer")));
    outgoing.on("error", reject);
    outgoing.end(request.body);
  });
}

/** `url` on the fake MCP server's base: `<base>/<host><path>?<query>`. */
function onFake(base: string, url: string): string {
  const parsed = new URL(url);
  return `${base.replace(/\/$/, "")}/${parsed.hostname}${parsed.pathname}${parsed.search}`;
}

/** The fake MCP server's base, only with the fake on and only on this machine's loopback (plain http). */
function fakeBase(env: Env): string | undefined {
  const base = fakeMcpOn(env) ? env.ASSISTANT_MCP_TEST_BASE?.trim() : undefined;
  if (base === undefined || base === "") return undefined;
  try {
    const url = new URL(base);
    return url.protocol === "http:" && isLoopbackHost(url.hostname) ? base : undefined;
  } catch {
    return undefined;
  }
}

/** The OAuth HTTPS the Foreman signs in with: the real one, or with the fake MCP server, its stand-in on loopback. */
export function mcpOAuthHttp(env: Env = process.env): OAuthHttp {
  const base = fakeBase(env);
  if (base === undefined) return { request: pinned, browserUrl: (url) => url };
  return {
    async request(request) {
      const response = await fetch(onFake(base, request.url), {
        method: request.method,
        headers: request.headers,
        ...(request.body !== undefined && { body: request.body }),
        redirect: "manual",
      });
      const headers: Record<string, string | undefined> = {};
      response.headers.forEach((value, name) => (headers[name] = value));
      return { status: response.status, headers, body: await response.text() };
    },
    browserUrl: (url) => onFake(base, url),
  };
}
