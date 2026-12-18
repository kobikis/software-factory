/** The Assistant page's tabs, as `?tab=` names them, with their labels. Memory is on Assistant settings. */
export const ASSISTANT_TABS = [
  { id: "chat", label: "Chat" },
  { id: "activity", label: "Activity" },
  { id: "notes", label: "Notes" },
  { id: "todos", label: "To-dos" },
] as const;

export type AssistantTab = (typeof ASSISTANT_TABS)[number]["id"];

/** The Activity tab showing one Task's lookups only: where each Task in the chat links. */
export function taskActivityHref(taskId: string): string {
  return `/assistant?tab=activity&task=${encodeURIComponent(taskId)}`;
}

/** The id of a Task's place in the chat. */
export function taskAnchor(taskId: string): string {
  return `task-${taskId}`;
}

/** A Task in the chat: where a to-do from its answer links. */
export function taskChatHref(taskId: string): string {
  return `/assistant#${taskAnchor(taskId)}`;
}

/** The tab `?tab=` names, else Chat. */
export function assistantTab(
  param: string | string[] | undefined,
): AssistantTab {
  return ASSISTANT_TABS.find((tab) => tab.id === param)?.id ?? "chat";
}
