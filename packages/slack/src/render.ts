import type {
  ConversationMessage,
  FactoryStatus,
  InboxDecision,
  InboxItem,
  InboxResolution,
  OrderPhase,
  OrderView,
  Surface,
} from "@software-factory/foreman";
import type { SlackBlock, SlackModal } from "./slack-api.ts";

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

/** The action ids of the buttons on an open Inbox item. */
export const APPROVE_ACTION = "inbox_approve";
export const REJECT_ACTION = "inbox_reject";
/** The callback id of the modal that asks for a rejection's comment. */
export const REJECT_MODAL = "inbox_reject";
/** The block and action id of the comment field in the reject modal. */
export const REJECT_COMMENT = "comment";

/** Slack caps a section's text at 3000 characters. */
const SECTION_LIMIT = 2900;

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function section(text: string): SlackBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
}

/** The headline every Slack message about an Inbox item starts with. */
function inboxHeadline(item: InboxItem): string {
  switch (item.kind) {
    case "SpecGate":
      return `*Inbox:* ${escapeMrkdwn(item.title)} (Ticket #${escapeMrkdwn(item.spec.ticketId)})`;
    case "Onboarding":
      return `*Inbox:* ${escapeMrkdwn(item.title)}`;
  }
}

function inboxDetail(item: InboxItem): string {
  switch (item.kind) {
    case "SpecGate":
      return escapeMrkdwn(truncate(item.spec.body, SECTION_LIMIT));
    case "Onboarding": {
      const lead = item.pullRequest
        ? `<${item.pullRequest.url}|PR #${escapeMrkdwn(item.pullRequest.number)}> adds the skills config, the sandbox image definition, the agent map and the Run Recipe. Approving merges it.`
        : "The Onboarding Run found nothing to change. Approving records the repo as onboarded.";
      return truncate(item.summary === "" ? lead : `${lead}\n\n${escapeMrkdwn(item.summary)}`, SECTION_LIMIT);
    }
  }
}

/** An open Inbox item, with Approve and Reject buttons. */
export function renderInboxItem(item: InboxItem): { text: string; blocks: SlackBlock[] } {
  const headline = inboxHeadline(item);
  return {
    text: `${headline}\nApprove it, or reject it with a comment.`,
    blocks: [
      section(headline),
      section(inboxDetail(item)),
      {
        type: "actions",
        block_id: `inbox:${item.id}`,
        elements: [
          { type: "button", action_id: APPROVE_ACTION, style: "primary", value: item.id, text: { type: "plain_text", text: "Approve" } },
          { type: "button", action_id: REJECT_ACTION, style: "danger", value: item.id, text: { type: "plain_text", text: "Reject" } },
        ],
      },
    ],
  };
}

/** A resolved Inbox item: its buttons give way to how it ended. */
export function renderResolvedInboxItem(item: InboxItem & { resolution: InboxResolution }): { text: string; blocks: SlackBlock[] } {
  const headline = inboxHeadline(item);
  const outcome = renderResolution(item.resolution);
  return { text: `${headline}\n${outcome}`, blocks: [section(headline), section(outcome)] };
}

function renderResolution({ outcome, from, comment }: InboxResolution): string {
  const via = `via ${SURFACE_LABELS[from]}`;
  switch (outcome) {
    case "Approved":
      return `*Approved* ${via}.`;
    case "Rejected":
      return `*Rejected* ${via}: ${escapeMrkdwn(comment ?? "")}`;
    case "Withdrawn":
      return "*Withdrawn:* the Order was abandoned.";
  }
}

/** Where a reject modal came from, so the Surface can answer in the same thread. */
export interface RejectContext {
  readonly itemId: string;
  readonly channel?: string;
  readonly threadTs?: string;
}

/** Asks for the comment that a rejection needs. */
export function rejectModal(context: RejectContext): SlackModal {
  return {
    type: "modal",
    callback_id: REJECT_MODAL,
    private_metadata: JSON.stringify(context),
    title: { type: "plain_text", text: "Reject" },
    submit: { type: "plain_text", text: "Reject" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      {
        type: "input",
        block_id: REJECT_COMMENT,
        label: { type: "plain_text", text: "What should change?" },
        element: { type: "plain_text_input", action_id: REJECT_COMMENT, multiline: true },
      },
    ],
  };
}

export function renderDecisionRefusal(decision: InboxDecision, error: string): string {
  return `Couldn't ${decision}: ${escapeMrkdwn(error)}`;
}
