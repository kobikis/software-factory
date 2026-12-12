import { getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 15_000;

/**
 * The Foreman's event stream as Server-Sent Events. Each connection first gets
 * a `snapshot` of the current Orders, Inbox (and its recently resolved items), Cost totals, Settings, Assistant Tasks, Assistant notices, schedules, connections, MCP connections and whether the Assistant's Google connectors are connected, then every Foreman event as it happens.
 */
export function GET(request: Request): Response {
  const foreman = getForeman();
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      // Snapshot and subscription happen in the same tick, so no event is missed.
      const snapshot = {
        orders: foreman.orders(),
        inbox: foreman.inbox(),
        resolvedInbox: foreman.resolvedInbox(),
        costs: foreman.costs(),
        settings: foreman.settings(),
        assistantTasks: foreman.assistantTasks(),
        assistantNotices: foreman.assistantNotices(),
        schedules: foreman.schedules(),
        connections: foreman.connections(),
        mcpConnections: foreman.mcpConnections(),
        // Only the Assistant's word for it: connected, demo or not connected (ADR-0004).
        assistantConnectors: foreman.assistantConnectors(),
        // The restart the owner asked for when idle, while it waits.
        drain: foreman.drain(),
      };
      send(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
      const unsubscribe = foreman.subscribe((event) => send(`data: ${JSON.stringify(event)}\n\n`));
      const heartbeat = setInterval(() => send(": heartbeat\n\n"), HEARTBEAT_MS);

      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      request.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      // no-transform stops compression from buffering the stream.
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
