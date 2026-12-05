/**
 * The network under the gateway's `/web` route: resolves names, and GETs a
 * URL connecting to the address web-fetch.ts already checked, never
 * resolving the name again. TLS still checks the certificate against the
 * URL's name. Nothing of the caller's request crosses: no key, no cookie, no
 * header but these fixed ones.
 */
import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import type { WebTransport } from "../web-fetch.ts";

/** How long one GET may sit idle before it's given up. */
const IDLE_TIMEOUT_MS = 20_000;

export const pinnedWebTransport: WebTransport = {
  async resolve(hostname) {
    return (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
  },
  get(url, address, maxBytes) {
    const family = address.includes(":") ? 6 : 4;
    const client = url.startsWith("https:") ? https : http;
    return new Promise((resolve, reject) => {
      const outgoing = client.request(
        url,
        {
          method: "GET",
          headers: { "user-agent": "software-factory-assistant", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" },
          timeout: IDLE_TIMEOUT_MS,
          lookup: (_hostname, options, callback) => {
            if ((options as { all?: boolean }).all)
              (callback as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]);
            else (callback as (e: null, a: string, f: number) => void)(null, address, family);
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          let truncated = false;
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            const location = response.headers.location;
            const contentType = response.headers["content-type"];
            resolve({
              status: response.statusCode ?? 0,
              ...(location !== undefined && { location }),
              ...(contentType !== undefined && { contentType }),
              body: Buffer.concat(chunks).toString("utf8"),
              truncated,
            });
          };
          response.on("data", (chunk: Buffer) => {
            if (truncated) return;
            const room = maxBytes - size;
            if (chunk.length > room) {
              chunks.push(chunk.subarray(0, room));
              size = maxBytes;
              truncated = true;
              response.destroy();
              finish();
              return;
            }
            chunks.push(chunk);
            size += chunk.length;
          });
          response.on("end", finish);
          response.on("error", (error) => (done ? undefined : reject(error)));
        },
      );
      outgoing.on("timeout", () => outgoing.destroy(new Error(`Timed out reading ${url}`)));
      outgoing.on("error", reject);
      outgoing.end();
    });
  },
};
