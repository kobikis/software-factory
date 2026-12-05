import { GATEWAY_REFUSAL_HEADER, GATEWAY_WEB_PATH } from "../gateway-protocol.ts";
import type { WebPage } from "../web-fetch.ts";
import { gatewayBase } from "./gateway-address.ts";

/** The one fetch `web_fetch` needs: a GET to the gateway with its key. */
export type WebFetchFn = (url: string, init: { readonly headers: Record<string, string> }) => Promise<Response>;

/**
 * The Assistant's `web_fetch`, through the Assistant gateway's credential-free
 * `/web` route (ADR-0004, amendment): the gateway resolves the page's name,
 * checks every address and redirect, and reads it, so every page the
 * Assistant reads leaves through that one place, and from its container
 * there is no other way out. Only a page's own fields are taken from the answer.
 */
export function gatewayWeb(get: WebFetchFn, gatewayUrl: string, key: string): (url: string) => Promise<WebPage> {
  const route = `${gatewayBase(gatewayUrl)}${GATEWAY_WEB_PATH}`;
  return async (url) => {
    let response: Response;
    try {
      response = await get(`${route}?url=${encodeURIComponent(url)}`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" } });
    } catch {
      throw new Error("The Assistant couldn't reach its Assistant gateway, which reads web pages for it.");
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      answer = undefined;
    }
    if (!response.ok || response.headers.get(GATEWAY_REFUSAL_HEADER) !== null) {
      const message = (answer as { error?: { message?: unknown } } | undefined)?.error?.message;
      throw new Error(typeof message === "string" ? message.slice(0, 500) : `The Assistant gateway couldn't read ${url} (${response.status}).`);
    }
    const { url: at, status, contentType, text, truncated } = (typeof answer === "object" && answer !== null ? answer : {}) as Record<string, unknown>;
    if (typeof at !== "string" || typeof status !== "number" || typeof text !== "string") throw new Error(`The Assistant gateway's answer for ${url} wasn't a page.`);
    return { url: at, status, ...(typeof contentType === "string" && { contentType }), text, truncated: truncated === true };
  };
}
