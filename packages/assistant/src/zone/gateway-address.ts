/** This machine's loopback, as a URL names it: where the credential gateway listens. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/**
 * The credential gateway's base URL (ASSISTANT_GATEWAY_URL), without a
 * trailing slash. It must be plain http on this machine's loopback, so the
 * gateway's key, which stands in for the Assistant's tokens, is never sent
 * anywhere else.
 */
export function gatewayBase(gatewayUrl: string): string {
  let url: URL | undefined;
  try {
    url = new URL(gatewayUrl);
  } catch {
    url = undefined;
  }
  if (url === undefined || url.protocol !== "http:" || !LOOPBACK_HOSTS.includes(url.hostname) || url.username || url.password) {
    throw new Error("The Assistant reaches Google and Claude only through its credential gateway on this machine (http on 127.0.0.1, localhost or [::1]).");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
