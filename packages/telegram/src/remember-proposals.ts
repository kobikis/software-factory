import { rememberButtons, rememberProposalLine, type AssistantTaskView, type RememberProposalView } from "@software-factory/foreman";
import type { TelegramKeyboard } from "./bot-api.ts";

/**
 * A proposed fact's button data (spec #266, #260): `remember:yes|no:<taskId>:<proposalId>`,
 * within Telegram's 64 bytes for a Task id that is a UUID.
 */
export function rememberData(remember: boolean, taskId: string, proposalId: string): string {
  return `remember:${remember ? "yes" : "no"}:${taskId}:${proposalId}`;
}

/** A press's data read back; undefined for anything else. */
export function parseRememberData(data: string | undefined): { readonly taskId: string; readonly proposalId: string; readonly remember: boolean } | undefined {
  const match = /^remember:(yes|no):([\w-]{1,40}):([rv]\d{1,2})$/.exec(data ?? "");
  return match === null ? undefined : { remember: match[1] === "yes", taskId: match[2]!, proposalId: match[3]! };
}

/** A fact the Assistant proposed, as its own message under the answer: plain text, as every Telegram message is. */
export function renderRememberProposal(proposal: RememberProposalView): string {
  return rememberProposalLine(proposal);
}

/** Its Remember and No buttons (Yes and No on a list's value change), while it waits. */
export function rememberKeyboard(task: AssistantTaskView, proposal: RememberProposalView): TelegramKeyboard {
  const labels = rememberButtons(proposal);
  return {
    inline_keyboard: [
      [
        { text: labels.yes, callback_data: rememberData(true, task.id, proposal.id) },
        { text: labels.no, callback_data: rememberData(false, task.id, proposal.id) },
      ],
    ],
  };
}
