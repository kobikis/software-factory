import { GATEWAY_MCP_PATH, GATEWAY_REFUSAL_HEADER, type McpCallAnswer, type McpCallContent } from "../gateway-protocol.ts";
import { NotConnectedError } from "./not-connected.ts";
import { gatewayBase } from "./gateway-address.ts";

/** The one fetch MCP calls need: a POST to the gateway's `/mcp/<name>` with its key. */
export type McpFetchFn = (
  url: string,
  init: { readonly method: "POST"; readonly headers: Record<string, string>; readonly body: string; readonly signal: AbortSignal; readonly redirect: "manual" },
) => Promise<Response>;

/** Calls one of an MCP connection's tools with its arguments: what the tool answered, text only, or an error saying why not. */
export type McpCaller = (connection: string, tool: string, args: { readonly [key: string]: unknown }) => Promise<McpCallAnswer>;

/**
 * How long the Assistant waits for the gateway's answer: the gateway gives
 * the server 30 seconds and then answers `timeout` itself, so this only
 * stops a gateway that never answers.
 */
const MCP_CALL_WAIT_MS = 35_000;

/** Why an MCP tool can't be called while the Assistant gateway isn't answering: nothing falls back to reaching the server another way. */
function gatewayDown(connection: string): NotConnectedError {
  return new NotConnectedError(
    `The MCP connection ${connection} isn't reachable: the Assistant gateway isn't running (gateway-down).`,
    "The factory starts it again with the Assistant's next Task; tell the owner rather than trying another way.",
  );
}

/** Every MCP call when the Assistant has no gateway: none is made. */
export const MCP_GATEWAY_DOWN: McpCaller = async (connection) => {
  throw gatewayDown(connection);
};

/**
 * The Assistant's calls to its MCP connections' tools (ADR-0017), through
 * its Assistant gateway's `/mcp/<name>` route: the gateway holds each
 * connection's URL and credential, checks the tool is On, pinned and
 * unchanged, and makes the call. Only the answer's text, and the type of
 * anything else, are taken from the reply.
 */
export function gatewayMcp(post: McpFetchFn, gatewayUrl: string, key: string): McpCaller {
  const base = `${gatewayBase(gatewayUrl)}${GATEWAY_MCP_PATH}`;
  return async (connection, tool, args) => {
    let response: Response;
    try {
      response = await post(`${base}/${encodeURIComponent(connection)}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ tool, arguments: args }),
        signal: AbortSignal.timeout(MCP_CALL_WAIT_MS),
        redirect: "manual",
      });
    } catch {
      throw gatewayDown(connection);
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      answer = undefined;
    }
    if (!response.ok || response.headers.get(GATEWAY_REFUSAL_HEADER) !== null) {
      const message = (answer as { error?: { message?: unknown } } | undefined)?.error?.message;
      throw new Error(typeof message === "string" ? message.slice(0, 500) : `The Assistant gateway couldn't call ${tool} on the MCP connection ${connection} (${response.status}).`);
    }
    const { isError, content } = (typeof answer === "object" && answer !== null ? answer : {}) as { isError?: unknown; content?: unknown };
    if (!Array.isArray(content)) throw new Error(`The Assistant gateway's answer for ${tool} on the MCP connection ${connection} wasn't a tool's answer.`);
    return {
      isError: isError === true,
      content: content.map((part): McpCallContent => {
        const { type, text } = (typeof part === "object" && part !== null ? part : {}) as { type?: unknown; text?: unknown };
        if (type === "text" && typeof text === "string") return { type: "text", text };
        return { type: typeof type === "string" && /^[\x21-\x7e]{1,40}$/.test(type) ? type : "unknown" };
      }),
    };
  };
}
