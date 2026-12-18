import type { ForemanCommand } from "./commands.ts";
import type { InboxItem } from "./inbox.ts";

/** Why the Foreman refuses a command from Telegram that isn't the Assistant's. */
export const TELEGRAM_ASSISTANT_ONLY = "Telegram reaches the Assistant only. Decide the factory's Orders and Gates in the UI or Slack.";

/** The Inbox items Telegram may decide: what the Assistant proposed (actions, Order suggestions, Skills), and the owner's schedules and watches for it. */
export function isTelegramDecidable(item: InboxItem): boolean {
  return item.kind === "AssistantAction" || item.kind === "OrderSuggestion" || item.kind === "AssistantSkill" || item.kind === "Schedule" || item.kind === "Watch";
}

/**
 * Why a command from Telegram is refused, if it is (ADR-0005): Telegram is
 * an Assistant-only Surface. It asks the Assistant, decides what the
 * Assistant proposed, makes and changes the owner's schedules of
 * Assistant Tasks (each typed one waits for approval, as from Slack),
 * adds and changes the owner's to-dos, and saves an answer as a Skill (a
 * draft that waits in the Inbox); the
 * factory's Orders, Gates, caps and Settings stay in the UI and Slack.
 * Commands from anywhere else pass.
 */
export function telegramRefusal(command: ForemanCommand, inbox: (itemId: string) => InboxItem | undefined): string | undefined {
  if (typeof command !== "object" || command === null || !("from" in command) || command.from !== "telegram") return undefined;
  if (command.type === "StartAssistantTask" || command.type === "ScheduleFromChat" || command.type === "ChangeSchedule" || command.type === "DecideRememberProposal") return undefined;
  // The owner's watches (spec #262), like their schedules.
  if (command.type === "WatchFromChat" || command.type === "ChangeWatch") return undefined;
  if (command.type === "AddTodo" || command.type === "ChangeTodo") return undefined;
  if (command.type === "SaveAsSkill" || command.type === "DecideSkillOffer") return undefined;
  if (command.type === "ResolveInboxItem") {
    const item = typeof command.itemId === "string" ? inbox(command.itemId) : undefined;
    // An item already gone gets the Foreman's own answer.
    if (item === undefined || isTelegramDecidable(item)) return undefined;
  }
  return TELEGRAM_ASSISTANT_ONLY;
}
