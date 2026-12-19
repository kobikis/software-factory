import type { McpRefusal } from "./mcp-protocol.ts";
import { mcpTroubleText } from "./mcp-run-access.ts";
import type { OrderView } from "./orders.ts";

/** Which Orders were told of which connections' trouble, as `<order id>\n<connection>`: in the Checkpoint. */
export type McpTroubleNoticesState = readonly string[];

/** The Order's notice of a connection in trouble: fixed words, never the server's, a credential or a call's result. */
export function mcpTroubleNotice(name: string, refusal: McpRefusal): string {
  return `A Run couldn't use an MCP connection: ${mcpTroubleText(name, refusal)} This Order's Runs carry on without it until it's fixed on Factory settings → MCP connections; this is said once for this Order.`;
}

export interface McpTroubleNoticesDeps {
  /** Adds the Factory's message to the Order's conversation. */
  readonly post: (order: OrderView, text: string) => Promise<void>;
}

/**
 * A connection in trouble mid-Run (spec #277) is told in the Order's
 * conversation once per connection, not once per call: which Orders were
 * told of which connections is in the Checkpoint, so a restart doesn't tell
 * them again. Its card says the rest (Needs attention).
 */
export function createMcpTroubleNotices(deps: McpTroubleNoticesDeps) {
  const told = new Set<string>();
  const key = (orderId: string, name: string) => `${orderId}\n${name}`;
  return {
    /** A Run of `order` found the connection `name` in trouble: the Order is told, unless it was already. */
    async troubled(order: OrderView, name: string, refusal: McpRefusal): Promise<void> {
      if (told.has(key(order.id, name))) return;
      told.add(key(order.id, name));
      await deps.post(order, mcpTroubleNotice(name, refusal));
    },
    snapshot(): McpTroubleNoticesState {
      return [...told];
    },
    /** After a restart: what was told, for the Orders still held (a deleted Order's are dropped). A checkpoint from before notices has none. */
    restore(state: McpTroubleNoticesState | undefined, orderIds: ReadonlySet<string>): void {
      told.clear();
      for (const entry of state ?? []) if (typeof entry === "string" && orderIds.has(entry.slice(0, entry.indexOf("\n")))) told.add(entry);
    },
  };
}
