import type { OrderView } from "@software-factory/foreman";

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

export function renderRefusal(error: string): string {
  return `Couldn't start that Order: ${escapeMrkdwn(error)}\nMention me with a request and \`repo:owner/name\`.`;
}
