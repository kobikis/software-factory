import type { AssistantTaskView } from "@software-factory/foreman";
import { conversationOf } from "@software-factory/foreman/client";

/** How long a conversation's name, its first message, may be in the list. */
const TITLE_LENGTH = 80;

/** The Tasks the chat shows: every Task, oldest first, when no conversation is open; the open one's otherwise. */
export function chatTasks(tasks: readonly AssistantTaskView[], open: string | undefined): readonly AssistantTaskView[] {
  return open === undefined ? tasks : tasks.filter((task) => conversationOf(task) === open);
}

/** A conversation's name in the list: its first message, on one line, cut short; its first file's name when it had no words. */
export function conversationTitle(first: AssistantTaskView): string {
  const line = first.text.replace(/\s+/g, " ").trim() || (first.attachments?.[0] ?? "(no words)");
  return line.length <= TITLE_LENGTH ? line : `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…`;
}

/** The Assistant page's address with conversation `open` in `?chat=`, or none. */
export function chatHref(open: string | undefined): string {
  return open === undefined ? "/assistant" : `/assistant?chat=${encodeURIComponent(open)}`;
}
