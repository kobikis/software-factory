import { afterEach, describe, expect, it } from "vitest";
import { startGateway, type RunningGateway } from "../gateway/gateway.ts";
import { GATEWAY_CONTAINER_URL } from "../gateway-protocol.ts";
import type { WebTransport } from "../web-fetch.ts";
import { gatewayWeb, type WebFetchFn } from "./web-gateway.ts";

const KEY = "gateway-key-zone-web-0123456789";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A real gateway on loopback whose web is a fake resolver and pages. */
async function gatewayWith(dns: Record<string, string[]>, pages: Record<string, string>): Promise<RunningGateway> {
  const web: WebTransport = {
    async resolve(hostname) {
      const addresses = dns[hostname];
      if (!addresses) throw new Error(`getaddrinfo ENOTFOUND ${hostname}`);
      return addresses;
    },
    async get(url) {
      return { status: 200, contentType: "text/plain", body: pages[url] ?? "", truncated: false };
    },
  };
  const running = await startGateway({ key: KEY }, { web });
  closers.push(() => running.close());
  return running;
}

describe("web_fetch through the Assistant gateway's /web route", () => {
  it("reads a public page through the gateway, carrying only the gateway's key", async () => {
    const { port } = await gatewayWith({ "example.com": ["93.184.215.14"] }, { "https://example.com/": "Example Domain" });

    const page = await gatewayWeb(globalThis.fetch as WebFetchFn, `http://127.0.0.1:${port}`, KEY)("https://example.com/");

    expect(page).toEqual({ url: "https://example.com/", status: 200, contentType: "text/plain", text: "Example Domain", truncated: false });
  });

  it("passes on the gateway's own reason when it refuses a page", async () => {
    const { port } = await gatewayWith({ "inside.example.com": ["10.0.0.7"] }, {});

    await expect(gatewayWeb(globalThis.fetch as WebFetchFn, `http://127.0.0.1:${port}`, KEY)("https://inside.example.com/")).rejects.toThrow(
      /not on the public web/,
    );
  });

  it("asks the gateway in its container at the relay's address, and nowhere else", async () => {
    const asked: string[] = [];
    const fetch: WebFetchFn = async (url) => {
      asked.push(url);
      return new Response(JSON.stringify({ url: "https://example.com/", status: 200, text: "ok", truncated: false, extra: "dropped" }), { status: 200 });
    };

    const page = await gatewayWeb(fetch, GATEWAY_CONTAINER_URL, KEY)("https://example.com/");

    expect(asked).toEqual([`${GATEWAY_CONTAINER_URL}/web?url=${encodeURIComponent("https://example.com/")}`]);
    // Only a page's own fields are taken from the answer.
    expect(page).toEqual({ url: "https://example.com/", status: 200, text: "ok", truncated: false });
    expect(() => gatewayWeb(fetch, "http://example.com:8080", KEY)).toThrow(/Assistant gateway/);
  });

  it("says the gateway couldn't be reached when it's down", async () => {
    const fetch: WebFetchFn = async () => {
      throw new TypeError("fetch failed");
    };

    await expect(gatewayWeb(fetch, "http://127.0.0.1:9", KEY)("https://example.com/")).rejects.toThrow(/couldn't reach its Assistant gateway/);
  });
});
