import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { selectBindAddress } from "./bind-address.ts";

function ipv4(address: string, internal = false): NetworkInterfaceInfo {
  return { address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal, cidr: `${address}/24` };
}

function ipv6(address: string, internal = false): NetworkInterfaceInfo {
  return { address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "00:00:00:00:00:00", internal, cidr: `${address}/64`, scopeid: 0 };
}

// A Mac on Wi-Fi with Tailscale up: loopback, a LAN address and a Tailscale tunnel.
const macWithTailscale = {
  lo0: [ipv4("127.0.0.1", true), ipv6("::1", true)],
  en0: [ipv4("192.168.1.23"), ipv6("fe80::1c2b:3a4d:5e6f:7a8b")],
  utun4: [ipv4("100.101.102.103"), ipv6("fd7a:115c:a1e0::1234:5678")],
};

const macWithoutTailscale = {
  lo0: [ipv4("127.0.0.1", true), ipv6("::1", true)],
  en0: [ipv4("192.168.1.23")],
};

describe("selectBindAddress", () => {
  it("binds to loopback when nothing is configured", () => {
    expect(selectBindAddress(undefined, macWithTailscale)).toEqual({ ok: true, host: "127.0.0.1" });
    expect(selectBindAddress("", macWithTailscale)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it("binds to loopback for the localhost setting", () => {
    expect(selectBindAddress("localhost", macWithoutTailscale)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it("binds to this Mac's Tailscale IPv4 address for the tailscale setting", () => {
    expect(selectBindAddress("tailscale", macWithTailscale)).toEqual({ ok: true, host: "100.101.102.103" });
  });

  it("refuses the tailscale setting when Tailscale is not up", () => {
    const result = selectBindAddress("tailscale", macWithoutTailscale);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/no Tailscale address/i);
  });

  it("accepts an explicit loopback or Tailscale address", () => {
    expect(selectBindAddress("127.0.0.1", macWithTailscale)).toEqual({ ok: true, host: "127.0.0.1" });
    expect(selectBindAddress("::1", macWithTailscale)).toEqual({ ok: true, host: "::1" });
    expect(selectBindAddress("100.101.102.103", macWithTailscale)).toEqual({ ok: true, host: "100.101.102.103" });
    expect(selectBindAddress("fd7a:115c:a1e0::1234:5678", macWithTailscale)).toEqual({
      ok: true,
      host: "fd7a:115c:a1e0::1234:5678",
    });
  });

  it.each(["0.0.0.0", "::", "192.168.1.23", "8.8.8.8", "100.128.0.1", "my-mac.local", "fe80::1c2b:3a4d:5e6f:7a8b"])(
    "refuses %s, which is not loopback or Tailscale",
    (setting) => {
      const result = selectBindAddress(setting, macWithTailscale);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain(setting);
    },
  );

  it("refuses a Tailscale address that is not on this Mac", () => {
    const result = selectBindAddress("100.64.0.9", macWithTailscale);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/not .*this machine/i);
  });
});
