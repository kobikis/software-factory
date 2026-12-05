import { describe, expect, it } from "vitest";
import { isDesktopRedirectOrigin, isLoopbackHost } from "./loopback";

describe("this machine's loopback", () => {
  it.each(["127.0.0.1", "127.8.9.10", "localhost", "::1", "[::1]", "0:0:0:0:0:0:0:1"])("includes %s", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(["0.0.0.0", "10.0.0.5", "128.0.0.1", "127.0.0.1.evil.example.com", "::", "example.com", ""])("excludes %s", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe("where Google sends a Desktop app client back", () => {
  it("is plain http on 127.0.0.1, localhost or [::1], on any port", () => {
    for (const origin of ["http://127.0.0.1:3556", "http://localhost:3000", "http://[::1]:3556"]) expect(isDesktopRedirectOrigin(origin)).toBe(true);
  });

  it("is never https, another loopback address, or another machine", () => {
    for (const origin of ["https://127.0.0.1:3556", "http://127.0.0.2:3556", "http://factory.tail1234.ts.net", "not a url"]) {
      expect(isDesktopRedirectOrigin(origin)).toBe(false);
    }
  });
});
