import {
  decisionLabels,
  isTelegramUsername,
  resolutionSummary,
  TELEGRAM_PAIRING_MINUTES,
  tokenCount,
  usd,
  type AssistantApprovalView,
  type AssistantActionItem,
  type AssistantNotice,
  type AssistantTaskView,
  type InboxDecision,
  type OrderSuggestionItem,
} from "@software-factory/foreman";
import type { TelegramKeyboard, TelegramUser } from "./bot-api.ts";

// What the factory's Telegram bot says. Plain text: the bot sends no parse
// mode, so nothing anyone wrote (the Assistant, a mail's subject) is read as
// formatting or links.

export const TELEGRAM_WORDS = {
  working: "Asked the Assistant. It's working on it.",
  /** To anyone but the owner in a private chat: neutral, naming no one. */
  ownerOnly: "This bot answers its owner only.",
  /** To any group: groups are refused outright. */
  groups: "This bot works only in a private chat with its owner.",
  notPaired:
    "This bot isn't paired with its owner yet. The owner makes a pairing code on the factory's Telegram card (Settings → Connections) and sends /pair and the code here.",
  paired: "Paired: you're this factory's owner on Telegram. Send me a message to ask the Assistant.",
  /** The same words for a wrong, expired or used code, so a guess learns nothing. */
  pairRefused: `That pairing code didn't work. Make a new one on the factory's Telegram card (Settings → Connections) and send it within ${TELEGRAM_PAIRING_MINUTES} minutes.`,
  textOnly: "I read text messages only. Send your request as text.",
  help: "Send me a message and the Assistant works on it; its answer comes here. So do its morning digest, urgent news and anything it wants your approval for. The factory's Orders and Gates stay in its UI and Slack.",
  /** A button pressed by someone other than the owner. */
  ownerOnlyButton: "Only this factory's owner can decide that.",
} as const;

/** How the owner hears that someone else wrote: their Telegram id, and their username when it is one. */
export function telegramSenderLabel(user: TelegramUser): string {
  return isTelegramUsername(user.username) ? `Telegram user ${user.id} (@${user.username})` : `Telegram user ${user.id}`;
}

export function telegramGroupLabel(chatId: number): string {
  return `Telegram group ${chatId}`;
}

export function renderAssistantRefusal(error: string): string {
  return `Couldn't ask the Assistant: ${error}`;
}

/** The Assistant's answer to a Task asked on Telegram, or why it couldn't do it. */
export function renderTaskEnded(task: AssistantTaskView): string {
  if (task.status === "Failed") return `The Assistant couldn't do that: ${task.failure ?? ""}`;
  const answer = `Assistant: ${task.result ?? ""}`;
  return task.cost ? `${answer}\n\nCost: ${usd(task.cost.estimatedUsd)} · ${tokenCount(task.cost)}` : answer;
}

/**
 * The digest or urgent news. The digest is the Assistant's summary (senders
 * and subjects of unread mail, today's events, changed files by name); the
 * bot sends it as it is and never adds mail contents.
 */
export function renderNotice(notice: AssistantNotice): string {
  return notice.kind === "Digest" ? `Assistant digest\n${notice.text}` : `Urgent, from the Assistant: ${notice.text}`;
}

export function renderApprovalSettled(approval: AssistantApprovalView): string {
  const detail = approval.detail ? ` ${approval.detail}` : "";
  return approval.status === "Done" ? `Assistant: Done: ${approval.summary}.${detail}` : `Assistant: Couldn't do it: ${approval.summary}.${detail}`;
}

type ProposalItem = AssistantActionItem | OrderSuggestionItem;

/** What the Assistant proposes, as the owner reads it above the buttons. */
export function renderProposal(item: ProposalItem): string {
  if (item.kind === "AssistantAction") {
    const { kind, target, body } = item.action;
    const lead = `The Assistant would ${kind} this (${target}). Nothing happens unless you approve.`;
    return [item.title, lead, ...(body === "" ? [] : ["", body])].join("\n");
  }
  const { request, targetRepo, reason } = item.suggestion;
  return [
    item.title,
    `Request: ${request}`,
    `Target Repo: ${targetRepo || "none named; open the Inbox to give one"}`,
    ...(reason === "" ? [] : [`Why: ${reason}`]),
    "No Order starts unless you approve. Only the request and the Target Repo reach the factory.",
  ].join("\n");
}

/** What a decided proposal reads as, buttons gone: what it was, and what came of it where. */
export function renderDecidedProposal(item: ProposalItem): string {
  const summary = resolutionSummary(item);
  return summary === undefined ? item.title : `${item.title}\n${summary.outcome}. ${summary.where}.`;
}

/** The `callback_data` of a decision button: the decision and the item's id, within Telegram's 64 bytes. */
export function decisionData(decision: InboxDecision, itemId: string): string {
  return `${decision}:${itemId}`;
}

/** A button's decision and item, if its data is one of the bot's. */
export function parseDecisionData(data: string | undefined): { decision: InboxDecision; itemId: string } | undefined {
  const match = /^(approve|reject):([\w-]{1,56})$/.exec(data ?? "");
  return match === null ? undefined : { decision: match[1] as InboxDecision, itemId: match[2]! };
}

/** The proposal's two buttons, in the words every Surface uses ("Approve" and "Reject", "Start Order" and "Dismiss"). */
export function proposalKeyboard(item: ProposalItem): TelegramKeyboard {
  const labels = decisionLabels(item);
  return {
    inline_keyboard: [
      [
        { text: labels.approve, callback_data: decisionData("approve", item.id) },
        { text: labels.reject, callback_data: decisionData("reject", item.id) },
      ],
    ],
  };
}
