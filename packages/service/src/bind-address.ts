import { isIP } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";

/** The machine's network interfaces, shaped like `os.networkInterfaces()`. */
export type NetworkInterfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

export type BindAddress = { readonly ok: true; readonly host: string } | { readonly ok: false; readonly reason: string };

/**
 * Chooses the one address the factory UI listens on, from the `FACTORY_BIND` setting:
 * - unset, empty or `localhost`: loopback only (`127.0.0.1`); reach it from the tailnet with `tailscale serve`;
 * - `tailscale`: this machine's Tailscale IPv4 address, so tailnet peers connect directly;
 * - an IP address: only a loopback address, or a Tailscale address present on this machine.
 *
 * Anything else (all interfaces, a LAN or public address, a hostname) is refused,
 * so the UI is never reachable from outside the machine and the tailnet.
 */
export function selectBindAddress(setting: string | undefined, interfaces: NetworkInterfaces): BindAddress {
  const value = setting?.trim() ?? "";
  if (value === "" || value === "localhost") return { ok: true, host: "127.0.0.1" };

  const local = Object.values(interfaces).flatMap((addresses) => addresses ?? []);

  if (value === "tailscale") {
    const tailscale = local.find((info) => info.family === "IPv4" && isTailscaleAddress(info.address));
    if (!tailscale) {
      return { ok: false, reason: "FACTORY_BIND=tailscale but no Tailscale address is up on this machine yet" };
    }
    return { ok: true, host: tailscale.address };
  }

  if (isLoopbackAddress(value)) return { ok: true, host: value };
  if (isTailscaleAddress(value)) {
    if (!local.some((info) => sameAddress(info.address, value))) {
      return { ok: false, reason: `FACTORY_BIND=${value} is a Tailscale address that is not on this machine` };
    }
    return { ok: true, host: value };
  }
  return {
    ok: false,
    reason: `FACTORY_BIND=${value} is not allowed: use localhost, tailscale, a loopback address or this machine's Tailscale address`,
  };
}

function isLoopbackAddress(address: string): boolean {
  if (isIP(address) === 4) return ipv4Octets(address)[0] === 127;
  if (isIP(address) === 6) return expandIpv6(address) === expandIpv6("::1");
  return false;
}

/** Tailscale hands out IPv4 addresses from 100.64.0.0/10 and IPv6 addresses from fd7a:115c:a1e0::/48. */
function isTailscaleAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [first = 0, second = 0] = ipv4Octets(address);
    return first === 100 && second >= 64 && second <= 127;
  }
  if (isIP(address) === 6) return expandIpv6(address).startsWith("fd7a:115c:a1e0:");
  return false;
}

function sameAddress(a: string, b: string): boolean {
  if (isIP(a) === 6 && isIP(b) === 6) return expandIpv6(a) === expandIpv6(b);
  return a === b;
}

function ipv4Octets(address: string): number[] {
  return address.split(".").map(Number);
}

/** Expands an IPv6 address to eight four-digit lowercase groups, so prefixes and equality compare reliably. */
function expandIpv6(address: string): string {
  const [head = "", tail] = address.toLowerCase().split("::");
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = tail === undefined || tail === "" ? [] : tail.split(":");
  const missing = tail === undefined ? 0 : 8 - headGroups.length - tailGroups.length;
  return [...headGroups, ...Array<string>(missing).fill("0"), ...tailGroups].map((group) => group.padStart(4, "0")).join(":");
}
