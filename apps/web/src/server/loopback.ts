import { isIP } from "node:net";
import { LOOPBACK_HOSTS } from "@software-factory/foreman";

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

/** The loopback hosts Google sends a Desktop app client back to, as a URL names them: a narrower set than isLoopbackHost's. */
const DESKTOP_REDIRECT_HOSTS = new Set(LOOPBACK_HOSTS);

/** Whether Google would redirect a Desktop app client back to `origin`: plain http on 127.0.0.1, localhost or [::1]. */
export function isDesktopRedirectOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && DESKTOP_REDIRECT_HOSTS.has(url.hostname) && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}
