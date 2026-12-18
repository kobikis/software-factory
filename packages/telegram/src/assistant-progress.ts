import { assistantTaskStatusLine, type AssistantTaskView } from "@software-factory/foreman";

/** The least time between two edits of a Task's "working on it" message. */
export const STATUS_EDIT_MS = 10_000;

/** Where a sent message is: its chat and its id, which editMessageText needs. */
export interface SentMessage {
  readonly chatId: string | number;
  readonly messageId: number;
}

/**
 * A Task's "working on it" message, edited in place as the Task works (ticket
 * #265): "Working (1m 20s): Reading Gmail (search_threads) · 2 of 5 done", at
 * most every STATUS_EDIT_MS by the Foreman's clock, then "Done in 2m 05s" or
 * "Failed after …" once it ends. The answer still comes as its own message.
 * Kept in memory only: a restart fails every Task that was working anyway.
 */
export function taskStatusMessages(edit: (message: SentMessage, text: string) => Promise<void>) {
  const sent = new Map<string, { readonly message: SentMessage; editedAt: number }>();
  return {
    /** The Task's "working on it" message was sent as `message`. */
    sent(task: AssistantTaskView, message: SentMessage): void {
      sent.set(task.id, { message, editedAt: Date.parse(task.startedAt) });
    },
    /** The Task did something new at `now` (the event's time): its message says so, unless it changed less than STATUS_EDIT_MS ago. */
    async progressed(task: AssistantTaskView, now: string): Promise<void> {
      const status = sent.get(task.id);
      if (status === undefined || task.status !== "Working") return;
      const ms = Date.parse(now);
      if (ms - status.editedAt < STATUS_EDIT_MS) return;
      status.editedAt = ms;
      await edit(status.message, assistantTaskStatusLine(task, now));
    },
    /** The Task ended: its message says how, and how long it took. */
    async ended(task: AssistantTaskView): Promise<void> {
      const status = sent.get(task.id);
      if (status === undefined) return;
      sent.delete(task.id);
      await edit(status.message, assistantTaskStatusLine(task, task.endedAt ?? task.startedAt));
    },
  };
}
