import { rememberButtons, rememberProposalLine, type AssistantTaskView, type RememberProposalView } from "@software-factory/foreman";
import type { SlackBlock } from "./slack-api.ts";

/** The action ids of a proposed fact's two buttons (spec #266, #260). */
export const REMEMBER_YES_ACTION = "remember_yes";
export const REMEMBER_NO_ACTION = "remember_no";

/** Slack mrkdwn treats these three characters as control characters. */
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A button's value: which Task, and which of its proposals. */
export function rememberValue(taskId: string, proposalId: string): string {
  return `${taskId}:${proposalId}`;
}

/** A button's value read back; undefined for one the Surface didn't make. */
export function parseRememberValue(value: string): { readonly taskId: string; readonly proposalId: string } | undefined {
  const match = /^([\w-]{1,100}):([rv]\d{1,2})$/.exec(value);
  return match === null ? undefined : { taskId: match[1]!, proposalId: match[2]! };
}

/**
 * A fact the Assistant proposed, as its own message under the answer: the
 * model's words as plain text (never mrkdwn), with Remember and No while it
 * waits, and what the owner decided after.
 */
export function renderRememberProposal(task: AssistantTaskView, proposal: RememberProposalView): { text: string; blocks: SlackBlock[] } {
  const line = rememberProposalLine(proposal);
  const words: SlackBlock = { type: "section", text: { type: "plain_text", text: line, emoji: false } };
  if (proposal.status !== "Waiting") return { text: escape(line), blocks: [words] };
  const value = rememberValue(task.id, proposal.id);
  const button = (action_id: string, text: string, style?: "primary") =>
    ({ type: "button", action_id, value, text: { type: "plain_text", text }, ...(style && { style }) }) as const;
  return {
    text: escape(line),
    blocks: [words, { type: "actions", block_id: `remember:${proposal.id}`, elements: [button(REMEMBER_YES_ACTION, rememberButtons(proposal).yes, "primary"), button(REMEMBER_NO_ACTION, rememberButtons(proposal).no)] }],
  };
}
