import { loopbackHttpUrl } from "../local-model.ts";

/**
 * The Assistant gateway's base URL (ASSISTANT_GATEWAY_URL), without a
 * trailing slash. It must be plain http on this machine's loopback, so the
 * gateway's key, which stands in for the Assistant's tokens, is never sent
 * anywhere else.
 */
export function gatewayBase(gatewayUrl: string): string {
  const url = loopbackHttpUrl(gatewayUrl);
  if (url === undefined) {
    throw new Error("The Assistant reaches Google and Claude only through its Assistant gateway on this machine (http on 127.0.0.1, localhost or [::1]).");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
