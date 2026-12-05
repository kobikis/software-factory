import { describe, expect, it } from "vitest";
import { fetchPublicPage, isPublicAddress, type WebTransport } from "./web-fetch.ts";

interface Served {
  readonly status: number;
  readonly location?: string;
  readonly contentType?: string;
  readonly body?: string;
}

/** A made-up internet: DNS answers and pages by URL. Records which address each request was pinned to. */
function fakeWeb(dns: Record<string, string[]>, pages: Record<string, Served>) {
  const requests: { url: string; address: string }[] = [];
  const transport: WebTransport = {
    async resolve(hostname) {
      const addresses = dns[hostname];
      if (!addresses) throw new Error(`getaddrinfo ENOTFOUND ${hostname}`);
      return addresses;
    },
    async get(url, address, maxBytes) {
      requests.push({ url, address });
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
  return { transport, requests };
}

describe("fetchPublicPage, the Assistant's only way to read a web page", () => {
  it("reads a public page, connecting to the address it checked", async () => {
    const { transport, requests } = fakeWeb(
      { "nodejs.org": ["104.20.22.46"] },
      { "https://nodejs.org/en/blog": { status: 200, contentType: "text/html", body: "<h1>Blog</h1><script>x()</script><p>News</p>" } },
    );

    const page = await fetchPublicPage("https://nodejs.org/en/blog", { transport });

    expect(page).toMatchObject({ url: "https://nodejs.org/en/blog", status: 200, contentType: "text/html" });
    expect(page.text).toContain("Blog");
    expect(page.text).toContain("News");
    expect(page.text).not.toContain("x()");
    expect(requests).toEqual([{ url: "https://nodejs.org/en/blog", address: "104.20.22.46" }]);
  });

  it("refuses a public-looking name that resolves to loopback, such as 127.0.0.1.nip.io", async () => {
    const { transport, requests } = fakeWeb({ "127.0.0.1.nip.io": ["127.0.0.1"] }, {});

    await expect(fetchPublicPage("http://127.0.0.1.nip.io:3000/api/commands", { transport })).rejects.toThrow(/not on the public web/);
    expect(requests).toEqual([]);
  });

  it("refuses a name that resolves to a private address, even if only one of its addresses is", async () => {
    const { transport, requests } = fakeWeb({ "intranet.example.com": ["93.184.216.34", "10.0.0.5"] }, {});

    await expect(fetchPublicPage("https://intranet.example.com/", { transport })).rejects.toThrow(/not on the public web/);
    expect(requests).toEqual([]);
  });

  it("checks every redirect again, and refuses one to localhost", async () => {
    const { transport, requests } = fakeWeb(
      { "evil.example.com": ["93.184.216.34"], "rebind.example.com": ["169.254.169.254"] },
      {
        "https://evil.example.com/a": { status: 302, location: "http://localhost:3000/api/events" },
        "https://evil.example.com/b": { status: 301, location: "http://rebind.example.com/latest/meta-data/" },
      },
    );

    await expect(fetchPublicPage("https://evil.example.com/a", { transport })).rejects.toThrow(/not on the public web/);
    await expect(fetchPublicPage("https://evil.example.com/b", { transport })).rejects.toThrow(/not on the public web/);
    expect(requests.map((request) => request.url)).toEqual(["https://evil.example.com/a", "https://evil.example.com/b"]);
  });

  it("follows a few redirects between public pages, then gives up", async () => {
    const { transport } = fakeWeb(
      { "a.example.com": ["93.184.216.34"] },
      {
        "https://a.example.com/1": { status: 301, location: "/2" },
        "https://a.example.com/2": { status: 200, contentType: "text/plain", body: "arrived" },
        "https://a.example.com/loop": { status: 302, location: "/loop" },
      },
    );

    expect((await fetchPublicPage("https://a.example.com/1", { transport })).text).toBe("arrived");
    await expect(fetchPublicPage("https://a.example.com/loop", { transport })).rejects.toThrow(/too many redirects/);
  });

  it("caps how much of a page it reads", async () => {
    const { transport } = fakeWeb(
      { "big.example.com": ["93.184.216.34"] },
      { "https://big.example.com/": { status: 200, contentType: "text/plain", body: "x".repeat(5000) } },
    );

    const page = await fetchPublicPage("https://big.example.com/", { transport, maxBytes: 1000 });

    expect(page.text).toHaveLength(1000);
    expect(page.truncated).toBe(true);
  });
});

describe("isPublicAddress", () => {
  it.each(["93.184.216.34", "104.20.22.46", "2606:4700::6810:1", "8.8.8.8"])("accepts %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "127.0.0.1",
    "127.5.5.5",
    "0.0.0.0",
    "10.1.2.3",
    "172.17.0.2",
    "192.168.65.254",
    "169.254.169.254",
    "100.64.0.1",
    "100.101.102.103",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fd7a:115c:a1e0::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "not an address",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});
