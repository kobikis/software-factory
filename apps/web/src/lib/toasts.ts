import type { CommandResult, ForemanCommand, InboxItem } from "@software-factory/foreman";
import { INBOX_KIND_LABELS, resolutionSummary } from "@software-factory/foreman/client";

/** A toast the shell's Sonner toaster shows. */
export interface Toast {
  readonly kind: "success" | "error" | "info";
  readonly title: string;
  readonly description?: string;
}

/** What each command does, as "<done>" on success and "Couldn't <do>" on failure. */
const COMMAND_WORDS: Readonly<Record<ForemanCommand["type"], { readonly done: string; readonly doing: string }>> = {
  StartOrder: { done: "Order started", doing: "start the Order" },
  AbandonOrder: { done: "Order abandoned", doing: "abandon the Order" },
  DeleteOrder: { done: "Order deleted", doing: "delete the Order" },
  Answer: { done: "Answer sent", doing: "send the answer" },
  AnswerQuestion: { done: "Answer sent", doing: "send the answer" },
  ResolveInboxItem: { done: "Decision sent", doing: "send the decision" },
  ResolveConflict: { done: "Conflict pass started", doing: "resolve the conflict" },
  SetOrderCap: { done: "Cap changed", doing: "change the cap" },
  UpdateSettings: { done: "Settings saved", doing: "save the Settings" },
  LinkSlackThread: { done: "Slack thread linked", doing: "link the Slack thread" },
  RebuildSandboxImage: { done: "Rebuilding the sandbox image", doing: "rebuild the sandbox image" },
  Drain: { done: "The factory restarts when idle", doing: "restart the factory" },
  CancelDrain: { done: "Restart cancelled", doing: "cancel the restart" },
  AddMcpConnection: { done: "MCP connection added", doing: "add the MCP connection" },
  EditMcpConnection: { done: "MCP connection saved", doing: "save the MCP connection" },
  RemoveMcpConnection: { done: "MCP connection removed", doing: "remove the MCP connection" },
  CheckMcpConnection: { done: "Tools listed again", doing: "check the MCP connection" },
  SetMcpToolSwitch: { done: "Tool switch set", doing: "set the tool's switch" },
  ReviewMcpTool: { done: "Tool reviewed", doing: "review the tool" },
  SetMcpConnectionRoles: { done: "Agent roles saved", doing: "save the agent roles" },
  SetMcpConnectionRepos: { done: "Target Repos saved", doing: "save the Target Repos" },
};

/** The toast for a command the UI posted, once the Foreman answered. */
export function commandToast(command: ForemanCommand, result: CommandResult): Toast {
  const words = COMMAND_WORDS[command.type];
  return result.ok ? { kind: "success", title: words.done } : { kind: "error", title: `Couldn't ${words.doing}`, description: result.error };
}

/** The toast for the Inbox's selected item once another Surface (or the factory) resolved it: "Resolved in Slack: Stopped". */
export function resolvedElsewhereToast(item: InboxItem): Toast {
  const summary = resolutionSummary(item);
  if (!summary) return { kind: "info", title: "Resolved" };
  return { kind: "info", title: summary.where === summary.outcome ? summary.where : `${summary.where}: ${summary.outcome}` };
}

/** The toast for an Inbox item that just opened. It names the kind only: the item's own words live in the Inbox. */
export function inboxToast(item: InboxItem): Toast {
  return { kind: "info", title: `New in the Inbox: ${INBOX_KIND_LABELS[item.kind]}` };
}
