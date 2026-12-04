import type {
  ConversationMessage,
  FactoryStatus,
  OrderPhase,
  OrderView,
  Surface,
} from "@software-factory/foreman";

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

export function renderAnswerRefusal(error: string): string {
  return `Couldn't take that answer: ${escapeMrkdwn(error)}`;
}

export function renderAbandonRefusal(error: string): string {
  return `Couldn't abandon: ${escapeMrkdwn(error)}`;
}

export const ABANDON_OUTSIDE_THREAD = "To abandon an Order, mention me with `abandon` in that Order's thread.";

const SURFACE_LABELS: Record<Surface, string> = { slack: "Slack", ui: "UI" };

/** One conversation message as it reads in the Order's thread. */
export function renderMessage(message: ConversationMessage): string {
  const text = escapeMrkdwn(message.text);
  if (message.round) {
    return [
      `*Grilling round ${message.round.number}*`,
      ...(text === "" ? [] : [text]),
      ...message.round.questions.flatMap((question) => [
        `*${question.number}.* ${escapeMrkdwn(question.question)}`,
        ...(question.recommendedAnswer === undefined
          ? []
          : [`      _Recommended:_ ${escapeMrkdwn(question.recommendedAnswer)}`]),
      ]),
      "_Reply in this thread to answer, e.g. “1 yes, 2 no”._",
    ].join("\n");
  }
  switch (message.author) {
    case "PM":
      return `*PM:* ${text}`;
    case "Owner":
      return message.from ? `*Owner (via ${SURFACE_LABELS[message.from]}):* ${text}` : `*Owner:* ${text}`;
    case "Factory":
      return text;
  }
}
