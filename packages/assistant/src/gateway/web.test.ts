import { request as httpRequest, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { GATEWAY_REFUSAL_HEADER, GATEWAY_WEB_PATH } from "../gateway-protocol.ts";
import type { WebTransport } from "../web-fetch.ts";
import { startGateway, type RunningGateway } from "./gateway.ts";

const KEY = "gateway-key-web-0123456789";
const withKey = { authorization: `Bearer ${KEY}` };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface Served {
  readonly status: number;
  readonly location?: string;
  readonly contentType?: string;
  readonly body?: string;
}

/** A made-up internet behind a fake resolver: DNS answers and pages by URL, recording which address each GET was pinned to. */
function fakeWeb(dns: Record<string, string[]>, pages: Record<string, Served>, options: { hang?: boolean } = {}) {
  const gets: { url: string; address: string }[] = [];
  const transport: WebTransport = {
    async resolve(hostname) {
      const addresses = dns[hostname];
      if (!addresses) throw new Error(`getaddrinfo ENOTFOUND ${hostname}`);
      return addresses;
    },
    async get(url, address, maxBytes) {
      gets.push({ url, address });
      if (options.hang) return new Promise(() => {});
      const page = pages[url];
      if (!page) return { status: 404, body: "", truncated: false };
      const body = page.body ?? "";
      return {
        status: page.status,
        ...(page.location !== undefined && { location: page.location }),
        ...(page.contentType !== undefined && { contentType: page.contentType }),
        body: body.slice(0, maxBytes),
        truncated: body.length > maxBytes,
      };
    },
  };
  return { transport, gets };
}

async function gateway(transport: WebTransport, logs: string[] = [], extra: { webTimeoutMs?: number; webMaxBytes?: number } = {}): Promise<RunningGateway> {
  const running = await startGateway({ key: KEY }, { log: (line) => logs.push(line), web: transport, ...extra });
  closers.push(() => running.close());
  return running;
}

function send(port: number, options: { method?: string; path: string; headers?: Record<string, string> }) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers: options.headers }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

const page = (url: string) => `${GATEWAY_WEB_PATH}?url=${encodeURIComponent(url)}`;

describe("the gateway's /web route, the Assistant's only way to read a web page (ADR-0004, amendment)", () => {
  it("reads a public page for the key's holder, pinned to the address it checked, and answers with the page as text", async () => {
    const { transport, gets } = fakeWeb(
      { "nodejs.org": ["104.20.22.46"] },
      { "https://nodejs.org/en/blog": { status: 200, contentType: "text/html", body: "<html><script>x()</script><p>Node 26 is out</p></html>" } },
    );
    const logs: string[] = [];
    const { port } = await gateway(transport, logs);

    const answer = await send(port, { path: page("https://nodejs.org/en/blog"), headers: withKey });

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ url: "https://nodejs.org/en/blog", status: 200, contentType: "text/html", text: "Node 26 is out", truncated: false });
    expect(gets).toEqual([{ url: "https://nodejs.org/en/blog", address: "104.20.22.46" }]);
    // The log names the host only, never the path or what came back.
    expect(logs).toEqual(["The Assistant gateway read a web page on nodejs.org"]);
  });

  it("answers only the key's holder", async () => {
    const { transport, gets } = fakeWeb({ "nodejs.org": ["104.20.22.46"] }, {});
    const { port } = await gateway(transport);

    const answer = await send(port, { path: page("https://nodejs.org/") });

    expect(answer.status).toBe(401);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("unauthorized");
    expect(gets).toEqual([]);
  });

  it("only reads: anything but a GET is refused", async () => {
    const { transport, gets } = fakeWeb({ "nodejs.org": ["104.20.22.46"] }, {});
    const { port } = await gateway(transport);

    const answer = await send(port, { method: "POST", path: page("https://nodejs.org/"), headers: withKey });

    expect(answer.status).toBe(405);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("refused-write");
    expect(gets).toEqual([]);
  });

  it.each([
    ["a file", "file:///etc/passwd"],
    ["ftp", "ftp://example.com/file"],
    ["a URL with a password", "https://user:pass@example.com/"],
    ["no URL at all", ""],
  ])("refuses %s: http and https only", async (_what, url) => {
    const { transport, gets } = fakeWeb({ "example.com": ["93.184.215.14"] }, {});
    const { port } = await gateway(transport);

    const answer = await send(port, { path: page(url), headers: withKey });

    expect(answer.status).toBe(403);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("not-public");
    expect(gets).toEqual([]);
  });

  it.each([
    ["loopback", "127.0.0.1"],
    ["a private address", "192.168.1.20"],
    ["Docker's bridge", "172.17.0.1"],
    ["link-local", "169.254.10.10"],
    ["the cloud metadata service", "169.254.169.254"],
    ["the tailnet", "100.101.102.103"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unique local", "fd7a:115c:a1e0::1"],
    ["an IPv4-mapped loopback", "::ffff:127.0.0.1"],
  ])("refuses a public-looking name that resolves to %s, after DNS", async (_what, address) => {
    const { transport, gets } = fakeWeb({ "innocent.example.com": [address] }, { "https://innocent.example.com/": { status: 200, body: "secret" } });
    const { port } = await gateway(transport);

    const answer = await send(port, { path: page("https://innocent.example.com/"), headers: withKey });

    expect(answer.status).toBe(403);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("not-public");
    expect(JSON.parse(answer.body).error.message).toMatch(/not on the public web/);
    expect(gets).toEqual([]);
  });

  it("refuses a name with any private address among its public ones", async () => {
    const { transport, gets } = fakeWeb({ "mixed.example.com": ["93.184.215.14", "10.0.0.5"] }, {});
    const { port } = await gateway(transport);

    expect((await send(port, { path: page("https://mixed.example.com/"), headers: withKey })).status).toBe(403);
    expect(gets).toEqual([]);
  });

  it("refuses a redirect to a private address, checked again after DNS", async () => {
    const { transport, gets } = fakeWeb(
      { "a.example.com": ["93.184.215.14"], "inside.example.com": ["10.1.2.3"] },
      { "https://a.example.com/go": { status: 302, location: "https://inside.example.com/admin" } },
    );
    const { port } = await gateway(transport);

    const answer = await send(port, { path: page("https://a.example.com/go"), headers: withKey });

    expect(answer.status).toBe(403);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("not-public");
    expect(gets.map(({ url }) => url)).toEqual(["https://a.example.com/go"]);
  });

  it("caps what it reads of a page", async () => {
    const { transport } = fakeWeb({ "big.example.com": ["93.184.215.14"] }, { "https://big.example.com/": { status: 200, contentType: "text/plain", body: "x".repeat(5000) } });
    const { port } = await gateway(transport, [], { webMaxBytes: 1000 });

    const answer = JSON.parse((await send(port, { path: page("https://big.example.com/"), headers: withKey })).body);

    expect(answer.text).toHaveLength(1000);
    expect(answer.truncated).toBe(true);
  });

  it("gives up on a page that takes too long", async () => {
    const { transport } = fakeWeb({ "slow.example.com": ["93.184.215.14"] }, {}, { hang: true });
    const { port } = await gateway(transport, [], { webTimeoutMs: 50 });

    const answer = await send(port, { path: page("https://slow.example.com/"), headers: withKey });

    expect(answer.status).toBe(504);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("upstream-failed");
  });

  it("says a name that doesn't resolve couldn't be reached", async () => {
    const { transport } = fakeWeb({}, {});
    const { port } = await gateway(transport);

    const answer = await send(port, { path: page("https://nowhere.example.com/"), headers: withKey });

    expect(answer.status).toBe(502);
    expect(answer.headers[GATEWAY_REFUSAL_HEADER]).toBe("upstream-failed");
  });
});
