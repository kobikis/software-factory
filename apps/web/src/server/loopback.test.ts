import { describe, expect, it } from "vitest";
import { isLoopbackHost } from "./loopback";

describe("this machine's loopback", () => {
  it.each(["127.0.0.1", "127.8.9.10", "localhost", "::1", "[::1]", "0:0:0:0:0:0:0:1"])("includes %s", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(["0.0.0.0", "10.0.0.5", "128.0.0.1", "127.0.0.1.evil.example.com", "::", "example.com", ""])("excludes %s", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});
