import type { FactoryStatus, OrderPhase, OrderView } from "@software-factory/foreman";

/** Slack mrkdwn treats these three characters as control characters. */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Undoes the escaping Slack applies to the text of incoming messages. */
export function unescapeMrkdwn(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function renderOrderStarted(order: OrderView): string {
  return `Order started: *${escapeMrkdwn(order.request)}* on \`${escapeMrkdwn(order.targetRepo)}\`. Phase: ${order.phase}.`;
}

export function renderStatus(status: FactoryStatus): string {
  const inbox = `*Inbox:* ${status.inboxCount} ${status.inboxCount === 1 ? "item" : "items"} waiting on you`;
  if (status.openOrdersByPhase.length === 0) return `No open Orders.\n${inbox}`;
  const phases = status.openOrdersByPhase.flatMap(({ phase, orders }) => [
    `*${phaseLabel(phase)}* (${orders.length})`,
    ...orders.map((order) => `• ${escapeMrkdwn(order.request)} (\`${escapeMrkdwn(order.targetRepo)}\`)`),
  ]);
  return ["*Open Orders*", ...phases, inbox].join("\n");
}

/** "SpecGate" reads as "Spec Gate". */
function phaseLabel(phase: OrderPhase): string {
  return phase.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function renderRefusal(error: string): string {
  return `Couldn't start that Order: ${escapeMrkdwn(error)}\nMention me with a request and \`repo:owner/name\`.`;
}
