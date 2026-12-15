import { GATEWAY_CONTAINER_URL } from "../gateway-protocol.ts";
import { loopbackHttpUrl } from "../local-model.ts";

/**
 * The Assistant gateway's base URL (ASSISTANT_GATEWAY_URL), without a
 * trailing slash. It must be plain http on this machine's loopback, or, in
 * the Assistant's Docker container, exactly the relay's address on its
 * internal network (which leads nowhere but the gateway), so the gateway's
 * key, which stands in for the Assistant's tokens, is never sent anywhere else.
 */
export function gatewayBase(gatewayUrl: string): string {
  const url = loopbackHttpUrl(gatewayUrl) ?? inContainer(gatewayUrl);
  if (url === undefined) {
    throw new Error(
      `The Assistant reaches GitHub, its MCP connections and Claude only through its Assistant gateway on this machine (http on 127.0.0.1, localhost or [::1]), or from its container at ${GATEWAY_CONTAINER_URL}.`,
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** `value` as a URL when it is the relay's address in the Assistant's container, with nothing added; else undefined. */
function inContainer(value: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  return url.origin === GATEWAY_CONTAINER_URL && !url.username && !url.password ? url : undefined;
}
