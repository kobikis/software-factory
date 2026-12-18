import { assistantTaskStatusLine, type AssistantTaskView } from "@software-factory/foreman";
import type { PostedAt, SlackApi } from "./slack-api.ts";
import { escapeMrkdwn } from "./render.ts";

/** The least time between two edits of a Task's "working on it" message. */
export const STATUS_EDIT_MS = 10_000;

/**
 * A Task's "working on it" message, edited in place as the Task works (ticket
 * #265): "Working (1m 20s): Reading Gmail (search_threads)", at most every
 * STATUS_EDIT_MS by the Foreman's clock, then "Done in 2m 05s" or "Failed
 * after …" once it ends. The answer still comes as its own message. Kept in
 * memory only: a restart fails every Task that was working anyway.
 */
export function taskStatusMessages(slack: Pick<SlackApi, "updateMessage">, log: (message: string, error: unknown) => void) {
  const posted = new Map<string, { readonly at: PostedAt; editedAt: number }>();

  async function edit(at: PostedAt, text: string): Promise<void> {
    try {
      await slack.updateMessage({ ...at, text: escapeMrkdwn(text) });
    } catch (error) {
      // The answer still comes as its own message.
      log("Slack Surface could not update a Task's status message", error);
    }
  }

  return {
    /** The Task's "working on it" message was posted at `at`. */
    posted(task: AssistantTaskView, at: PostedAt): void {
      posted.set(task.id, { at, editedAt: Date.parse(task.startedAt) });
    },
    /** The Task did something new at `now` (the event's time): its message says so, unless it changed less than STATUS_EDIT_MS ago. */
    async progressed(task: AssistantTaskView, now: string): Promise<void> {
      const message = posted.get(task.id);
      if (message === undefined || task.status !== "Working") return;
      const ms = Date.parse(now);
      if (ms - message.editedAt < STATUS_EDIT_MS) return;
      message.editedAt = ms;
      await edit(message.at, assistantTaskStatusLine(task, now));
    },
    /** The Task ended: its message says how, and how long it took. */
    async ended(task: AssistantTaskView): Promise<void> {
      const message = posted.get(task.id);
      if (message === undefined) return;
      posted.delete(task.id);
      await edit(message.at, assistantTaskStatusLine(task, task.endedAt ?? task.startedAt));
    },
  };
}
