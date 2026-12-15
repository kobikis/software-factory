import { isIP } from "node:net";

/**
 * Whether `host` is this machine's loopback: any 127.0.0.0/8 address,
 * `localhost` or ::1 (bracketed or not, as a URL names it). The factory's
 * one answer, for every check that something stays on this machine.
 */
export function isLoopbackHost(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (bare === "localhost") return true;
  if (isIP(bare) === 4) return bare.startsWith("127.");
  if (isIP(bare) === 6) return bare === "::1" || bare === "0:0:0:0:0:0:0:1";
  return false;
}
