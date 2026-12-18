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
import { NotConnectedError } from "./not-connected.ts";
import { gatewayBase } from "./gateway-address.ts";
import type { McpFetchFn } from "./mcp-gateway.ts";

export type { CalendarEvent, CalendarRange, MailMessage, MailQuery };

/** The owner's mail as the heartbeat, the digest and a skip check read it. */
export interface MailConnector {
  /** Messages matching the query, newest first. Reading never marks them read. */
  search(query: MailQuery): Promise<readonly MailMessage[]>;
}

/** The owner's calendar as the heartbeat and the digest read it. */
export interface CalendarConnector {
  /** Events in the range, soonest first. */
  events(range: CalendarRange): Promise<readonly CalendarEvent[]>;
}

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
 * The reads over a fixed mailbox and calendar, for tests: answered as if
 * through MCP connections named `gmail` and `calendar` with their tools On,
 * with the arguments the gateway would send. Mail matches the query's
 * sender, words (with `from:` and `subject:`), unread and since the way Gmail's search would; events are
 * those starting in the range.
 */
export function inMemoryMcpReads(world: { readonly mail?: readonly MailMessage[]; readonly events?: readonly CalendarEvent[] } = {}): McpReads {
  const mail = structuredClone(world.mail ?? []);
  const events = structuredClone(world.events ?? []);
  // Gmail's `from:` and `subject:` look at the sender and the subject; any other word anywhere.
  const matchesGmailWords = (message: MailMessage, words: string | undefined) =>
    (words ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter((word) => word !== "")
      .every((word) => {
        const operator = /^(from|subject):(.+)$/.exec(word);
        if (operator) return (operator[1] === "from" ? message.from : message.subject).toLowerCase().includes(operator[2]!);
        return `${message.from} ${message.subject} ${message.snippet}`.toLowerCase().includes(word);
      });
  return {
    mail: async (query) => ({
      ok: true,
      connection: "gmail",
      tool: GMAIL_MCP_SEARCH_TOOL,
      arguments: gmailSearchArguments(query),
      items: mail
        .filter((message) => matchesGmailWords(message, query.text))
        .filter((message) => !query.from || message.from.toLowerCase().includes(query.from.toLowerCase()))
        .filter((message) => !query.unreadOnly || message.unread)
        .filter((message) => !query.since || message.receivedAt >= query.since)
        .toSorted((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .slice(0, query.limit ?? 20),
    }),
    calendar: async (range) => ({
      ok: true,
      connection: "calendar",
      tool: CALENDAR_MCP_LIST_TOOL,
      arguments: calendarListArguments(range),
      items: events.filter((event) => event.start >= range.from && event.start < range.to).toSorted((a, b) => a.start.localeCompare(b.start)),
    }),
  };
}
