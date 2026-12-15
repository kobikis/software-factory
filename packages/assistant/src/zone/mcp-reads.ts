import {
  calendarListArguments,
  CALENDAR_MCP_LIST_TOOL,
  GATEWAY_MCP_READS_PATH,
  GATEWAY_REFUSAL_HEADER,
  gmailSearchArguments,
  GMAIL_MCP_SEARCH_TOOL,
  type CalendarEvent,
  type CalendarRange,
  type MailMessage,
  type MailQuery,
  type McpReadResult,
} from "../gateway-protocol.ts";
import { NotConnectedError, type Connectors } from "./connectors.ts";
import { gatewayBase } from "./gateway-address.ts";
import type { McpFetchFn } from "./mcp-gateway.ts";

/**
 * The model-free reads of the owner's mail and calendar (spec #225), for
 * the heartbeat's urgent news, the digest and a schedule's skip check:
 * through the owner's MCP connections to Google's Gmail and Calendar
 * servers, by the Assistant gateway (the only MCP client). Each answers the
 * connection and tool it used and the arguments it sent, with what it found
 * or why not (`McpReadResult`), so the access log can record the call.
 */
export interface McpReads {
  mail(query: MailQuery): Promise<McpReadResult<MailMessage>>;
  calendar(range: CalendarRange): Promise<McpReadResult<CalendarEvent>>;
}

/** How long the Assistant waits for the gateway's answer: the gateway gives the server 30 seconds for its listing and 30 for the call. */
const MCP_READ_WAIT_MS = 65_000;

/** Why nothing was read while the Assistant gateway isn't answering: the source counts as not connected. */
function gatewayDown(): NotConnectedError {
  return new NotConnectedError(
    "The owner's mail and calendar couldn't be read: the Assistant gateway isn't running (gateway-down).",
    "The factory starts it again with the Assistant's next Task.",
  );
}

/** Every read when the Assistant has no gateway: none is made, and the sources aren't connected. */
export const MCP_READS_GATEWAY_DOWN: McpReads = {
  mail: async () => {
    throw gatewayDown();
  },
  calendar: async () => {
    throw gatewayDown();
  },
};

/** The reads through the Assistant gateway's `/mcp-reads/…` route, carrying its key. */
export function gatewayMcpReads(post: McpFetchFn, gatewayUrl: string, key: string): McpReads {
  const base = `${gatewayBase(gatewayUrl)}${GATEWAY_MCP_READS_PATH}`;
  async function read<T>(kind: "mail" | "calendar", body: MailQuery | CalendarRange): Promise<McpReadResult<T>> {
    let response: Response;
    try {
      response = await post(`${base}/${kind}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MCP_READ_WAIT_MS),
        redirect: "manual",
      });
    } catch {
      throw gatewayDown();
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      answer = undefined;
    }
    if (!response.ok || response.headers.get(GATEWAY_REFUSAL_HEADER) !== null) {
      const message = (answer as { error?: { message?: unknown } } | undefined)?.error?.message;
      throw new Error(typeof message === "string" ? message.slice(0, 500) : `The Assistant gateway couldn't read the owner's ${kind} (${response.status}).`);
    }
    if (typeof answer !== "object" || answer === null || typeof (answer as { ok?: unknown }).ok !== "boolean") {
      throw new Error(`The Assistant gateway's answer for the owner's ${kind} wasn't one it gives.`);
    }
    return answer as McpReadResult<T>;
  }
  return {
    mail: (query) => read<MailMessage>("mail", query),
    calendar: (range) => read<CalendarEvent>("calendar", range),
  };
}

/**
 * The reads over the built-in demo connectors (ASSISTANT_CONNECTORS=demo),
 * answered as if through MCP connections named `gmail-demo` and
 * `calendar-demo` with their tools On, so the demo's heartbeat reads its
 * made-up mail and meeting the way the real one reads Google's.
 */
export function connectorMcpReads(connectors: Connectors): McpReads {
  return {
    mail: async (query) => ({
      ok: true,
      connection: "gmail-demo",
      tool: GMAIL_MCP_SEARCH_TOOL,
      arguments: gmailSearchArguments(query),
      items: await connectors.mail.search(query),
    }),
    calendar: async (range) => ({
      ok: true,
      connection: "calendar-demo",
      tool: CALENDAR_MCP_LIST_TOOL,
      arguments: calendarListArguments(range),
      items: await connectors.calendar.events(range),
    }),
  };
}
