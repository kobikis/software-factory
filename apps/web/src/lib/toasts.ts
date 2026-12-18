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
  StartAssistantTask: { done: "Sent to the Assistant", doing: "send it to the Assistant" },
  LinkSlackThread: { done: "Slack thread linked", doing: "link the Slack thread" },
  ClearAssistantActivity: { done: "Activity log cleared", doing: "clear the activity log" },
  RebuildSandboxImage: { done: "Rebuilding the sandbox image", doing: "rebuild the sandbox image" },
  CreateSchedule: { done: "Schedule saved", doing: "save the schedule" },
  ScheduleFromChat: { done: "Schedule waits for your approval in the Inbox", doing: "schedule that" },
  ChangeSchedule: { done: "Schedule changed", doing: "change the schedule" },
  EditSchedule: { done: "Schedule saved", doing: "save the schedule" },
  DeleteTrackedSeries: { done: "Tracked value deleted", doing: "delete the tracked value" },
  WatchFromChat: { done: "Watch waits for your approval in the Inbox", doing: "make that watch" },
  ChangeWatch: { done: "Watch changed", doing: "change the watch" },
  AddTodo: { done: "To-do added", doing: "add the to-do" },
  ChangeTodo: { done: "To-do changed", doing: "change the to-do" },
  ForgetAssistantMemory: { done: "Forgotten", doing: "forget it" },
  ForgetAllAssistantMemory: { done: "The Assistant forgot everything", doing: "forget everything" },
  PauseAssistantMemory: { done: "Memory changed", doing: "change the memory switch" },
  DecideRememberProposal: { done: "Decided", doing: "decide on the fact" },
  SaveAsSkill: { done: "Drafting a Skill: it waits for your approval in the Inbox", doing: "save it as a Skill" },
  DecideSkillOffer: { done: "Decided", doing: "decide that" },
  AddMcpConnection: { done: "MCP connection added", doing: "add the MCP connection" },
  EditMcpConnection: { done: "MCP connection saved", doing: "save the MCP connection" },
  RemoveMcpConnection: { done: "MCP connection removed", doing: "remove the MCP connection" },
  SetMcpConnectionEnabled: { done: "MCP connection switched", doing: "switch the MCP connection" },
  SetMcpConnectionMayReceiveReads: { done: "MCP connection setting saved", doing: "change what the MCP connection may receive" },
  CheckMcpConnection: { done: "Tools listed again", doing: "check the MCP connection" },
  SetMcpToolSwitch: { done: "Tool switch set", doing: "set the tool's switch" },
  ReviewMcpTool: { done: "Tool reviewed", doing: "review the tool" },
  Drain: { done: "The factory restarts when idle", doing: "restart the factory" },
  CancelDrain: { done: "Restart cancelled", doing: "cancel the restart" },
};

/** The toast for a command the UI posted, once the Foreman answered. */
export function commandToast(command: ForemanCommand, result: CommandResult): Toast {
  const words =
    command.type === "PauseAssistantMemory"
      ? command.paused
        ? { done: "Memory paused: no new memories", doing: "pause memory" }
        : { done: "Memory on again", doing: "turn memory back on" }
      : command.type === "DecideRememberProposal"
        ? command.remember
          ? { done: "Remembered", doing: "remember the fact" }
          : { done: "Not remembered", doing: "decide on the fact" }
        : COMMAND_WORDS[command.type];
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
